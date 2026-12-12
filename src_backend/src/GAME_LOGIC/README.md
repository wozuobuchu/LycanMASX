# 游戏逻辑模块

规则核心使用 C++20，在所属房间的 worker 上处理对局。房间适配器接收玩家命令并发布结算结果。真人与 LLM 共用接入接口，界面、语音和模型推理由外部程序负责。

玩法见[房间与开局](RULES.md#入座准备与离场)、[模板配牌](RULES.md#配牌)、[全牌表](RULES.md#全牌表)和[全技能表](RULES.md#全技能表)。按玩家可响应顺序查阅[夜间窗口](RULES.md#夜间行动窗口按玩家响应顺序)或[白天窗口](RULES.md#白天行动窗口按玩家响应顺序)。

## 从一条命令读懂对局

先在 [`Game::process_command()`](game.cpp) 打断点，看 `command.actor`、`command.window_id` 和 `command.action`。跟到 [`run_until_waiting()`](rules/flow.cpp) 后，单步观察 `step_`。**每执行一个阶段，只需看它返回的下一步，再回到同一个 `switch`。** `phase()` 是客户端看到的阶段，`step_` 是服务端正在做的工作。例如客户端仍在警上发言时，引擎可能正在处理自爆引发的黎明结算。

### 第一遍的阅读顺序

| 顺序 | 打开文件 | 看完应能回答 |
| --- | --- | --- |
| 1 | [game.cpp](game.cpp) 的 `validate_command` 和 `process_command` | 谁在什么窗口提交？何时接受序号？ |
| 2 | [action_rules.hpp](rules/action_rules.hpp) 和 [action_rules.cpp](rules/action_rules.cpp) | `menu` 给出哪些行动？`validate` 接受哪一条？`needs_response` 还等这一席吗？ |
| 3 | [skill_options.cpp](rules/skill_options.cpp) | `skill_eligibility` 检查实例，`validate_targets` 检查选座，`skill_restrictions` 处理技能特例。候选生成与命令校验共用这些判断。 |
| 4 | [actions.cpp](rules/actions.cpp) 的 `apply_action` | 已确定的技能实例、选座或选票位置写到哪里？返回哪个 `FlowStep`？ |
| 5 | [flow.cpp](rules/flow.cpp) 和 [flow_step.hpp](rules/flow_step.hpp) | 当前要关窗、继续结算，还是等输入？先只读当前命中的分支。 |
| 6 | [night.cpp](rules/night.cpp)、[skill_queue.cpp](rules/skill_queue.cpp)、[skill_effects.cpp](rules/skill_effects.cpp) | 意图何时生效？中途触发的被动和原技能谁先扣次？ |
| 7 | [resolution.cpp](rules/resolution.cpp) 和 [decisions.cpp](rules/decisions.cpp) | 出局后谁还要答复？批次结束回到哪里？ |
| 8 | [projection.cpp](../GAME_SYNC/projection.cpp) | 本人能看到哪些候选、已提交记录和报告？ |

```mermaid
flowchart TD
    A[房间 worker 收到玩家命令] --> B[validate_command 核验身份、局号、窗口、时间与序号]
    B -->|通过| C[ActionRules.validate 只读解析]
    B -->|拒绝| E[返回错误，保留序号和资源]
    C -->|拒绝| E
    C -->|ValidatedAction| D[apply_action 写入行动并返回下一步]
    D --> S[记录已接受序号]
    S --> F{run_until_waiting}
    I[开局] -->|begin_night| F
    T[到期] -->|close_window| F
    L[永久离场批次] -->|departure| F
    F -->|阶段或技能| G[处理一步]
    G -->|返回 FlowStep| F
    F -->|wait_for_input| H{还有人需要响应吗}
    H -->|否| J[丢弃待发布的开窗事件，转 close_window]
    J --> F
    H -->|是| K[发布待开窗口并返回房间]
    F -->|终局| O[保留终局结果]
    K --> P[同步层编码公私快照和事件]
    O --> P
    M[ActionRules.menu] -.提供本人可见行动.-> P
```

每次调用 `run_until_waiting()` 最多执行 128 个步骤，自动切窗也累计步数。第 128 步可以正常等待输入或结束对局。若还需执行第 129 步，引擎记录 `FailureKind::progression` 并终止该局。同一个房间 tick 内的多次调用分别计数。

`open_window()` 立即分配窗口号、起点和截止时间，暂存开窗事件及其插入位置。没有人能操作时，窗口号仍然消耗，客户端不会收到该窗口的开窗通知。需要等待时，主循环把开窗事件插回本窗效果之前。迟到的 worker 使用实际处理时间开启下一窗，原命令是否超时仍取决于接收时间。

**能操作与必须等待分开判断。** 报名后可以改选，已经表态的玩家不再阻挡关窗。发言期间其他人可能有自爆或决斗按钮，窗口只等当前发言者。暂时断线保留响应机会，永久离场才会清理资格。聊天走 [process_chat](chat.cpp) 和 `ActionRules::audience`，与行动共用序号，发消息不会结束发言。

### 昼夜与死亡响应

下图的箭头表示下一项工作。同一条路径可能跨过多次玩家输入。遇到需要响应的窗口，主循环会先返回房间。

```mermaid
flowchart TD
    N[begin_night 新夜] --> W[依次关闭夜窗并结算技能]
    W -->|有协作| C[协作答复或超时]
    W -->|无协作| R[resolve_night 汇总伤害]
    C --> R
    R -->|仍需选警长| S[报名与改选]
    S -->|多名候选| H[警上发言与退水]
    H -->|仍有多人| V[警选投票]
    S -->|至多一人| E[finish_election]
    H -->|至多一人| E
    V -->|首轮平票| P[警选 PK 发言与重投]
    V -->|其他结果| E
    P --> E
    E --> D{黎明是否延后}
    R -->|无需警选| D
    D -->|否| A[提交黎明]
    D -->|是| B[警长选方向或随机决定，白天发言]
    A --> X[处理跟随及到期效果]
    B -->|延后黎明| Y[炼金救援后提交黎明]
    Y --> X
    B -->|普通白天| Q[放逐投票]
    Q -->|王子重启| U[王子发言]
    U --> Q
    Q -->|首轮平票| K[放逐 PK 发言与重投]
    K --> Z[放逐结果与投票后技能]
    Q -->|其他结果| Z
    Z --> X
    X --> F{还有死亡技能吗}
    F -->|有| G[死亡技能响应]
    G --> X
    F -->|无| J{判胜}
    J -->|有胜方| O[终局]
    J -->|继续| L[依次处理交徽、遗言]
    L --> M{Continuation}
    M -->|day| B
    M -->|exile| Q
    M -->|resume_speech| B
    M -->|night| N
    N -->|已满 16 轮且未分胜负| O
```

`Continuation` 记录死亡批次结束后的去向。普通黎明回到白天，炼金救援后的黎明通常转放逐投票，日间出局后通常入夜。决斗落空时恢复暂停的发言，可能是放逐 PK。延后黎明期间，公开的发言可以先恢复，未公开的夜间伤害继续保留。

### 技能与被动的顺序

夜间行动和被动进入优先队列，优先级高的先执行，同优先级按座号、实例序号升序执行。白天插入的单次行动和独立决策从空队列开始，`resolution_.immediate` 保存原调用、实例、费用和执行结果。两条路径共用 `dispatch_skill` 和 `charge_skill`。

```mermaid
sequenceDiagram
    participant M as 主循环
    participant Q as 技能调度
    participant H as 技能回调
    participant D as 死亡处理
    M->>Q: resolve_skill 调用 dispatch_skill
    Q->>H: 执行当前实例
    H-->>Q: 返回 SkillResult，退出回调
    Q-->>M: 保存结果与待扣次数
    alt 需要后续效果
        M->>D: apply_follow_up_effect 逐个处理目标
        opt 存在出局预防
            D->>Q: 入队并结算被动
            Q->>H: 调用预防技能
            H-->>Q: 返回生效或未生效
            Q-->>D: 生效后记录被动消耗
        end
        D-->>M: 确认实际出局或继续存活
    end
    M->>Q: finish_skill 按结果扣次并处理其余被动
    Q-->>M: 返回下一阶段或继续等待
```

`SkillResult::ineffective` 保留已受理的命令序号，技能不扣次。`applied` 按技能定义记账，协作毒的药量留到 `finish_collaborations` 按答复与退款规则处理。`failed` 或异常进入故障处理。回调主动终止对局后，剩余效果停止。回调可以把被动加入队列，排空队列由回调外的代码负责。

### 沿着三个场景跟代码

#### 预言家查验后自动切窗

1. 在 `ActionRules::validate` 查看 `UseSkill`。按本人持有的 `wire_id` 找到实例，再检查查验窗口、剩余次数、自选限制和选座历史。
2. `apply_action → use_skill` 记录本人提交的原选座，把意图写进 `night_.intents`。如果还有人可操作，窗口和截止时间保持原值。
3. 最后一人完成后，`wait_for_input → close_window → close_night_step`。当前窗口的意图进入队列，`dispatch_skill` 才执行交换和反射。原选座保存在 `selected_targets`，真实目标在 `targets`。
4. [inspect](skills/effects_information.cpp) 按展示身份计算结果，`learn` 只向本人记录报告。队列完成扣次和后续被动，开启下一夜窗或转入夜末结算。调试时可以对照 `window()`、`night_.index` 和本人的 `knowledge`。

#### 白狼王警上自爆带人

1. 警上发言时，`use_skill` 把调用放入 `resolution_.immediate`。`resolve_skill` 获得 `carry_on_explosion`。若回调返回未生效，原发言、倒计时和黎明伤害保持不变。
2. 在 [apply_follow_up_effect](rules/skill_effects.cpp) 观察 `night_.deferred_dawn`。正常黎明先提交夜间伤害、跟随和熊的被动，再发自爆公告、亮牌，依次处理白狼王和目标。需要炼金救援时，带走目标的伤害先进入待处理批次。
3. `finish_skill` 扣次，记录警选自爆次数。白狼王带人会取消这轮警选并处理警徽。需要救援则先走炼金窗口，随后由 `resolve_deaths` 处理响应、判胜并决定是否入夜。
4. 可在 [election_callback_order](../../tests/adversarial_settlement_tests.cpp) 观察熊和白猫的被动。测试还覆盖熊的回调主动终止对局，后续自爆公告和扣次均停止。

#### 骑士决斗落空后恢复发言

1. 在 `resolve_skill` 观察 `dueled_wolf`。先保存决斗时的真实阵营判断，避免骑士死亡引起的身份变化反过来改变决斗结果。
2. 决斗已生效且目标是好人时，`apply_follow_up_effect` 处理骑士出局。`finish_skill` 保存 `day_.suspended_phase` 和 `day_.suspended_speech`，把续接方向设为 `resume_speech`。回调本身未生效时不会发生这次中断。
3. 完成死亡响应且未分胜负时，`resume_speech` 从原游标开始保留仍有发言资格的席位，`open_speeches` 为首位重新计时。原发言者仍有资格就从本人继续。放逐 PK 的候选人和轮次保留在 `day_.voting`，发言结束后继续重投。

### 改规则时从哪里下手

| 需求 | 主要修改位置 | 回归时关注 |
| --- | --- | --- |
| 增加身份 | [role_ids.hpp](role_ids.hpp)、[角色定义](roles/role_definition.cpp)、[模板目录](templates/template_catalog.cpp) | 发牌、阵营互认、展示身份和胜利分组 |
| 增加技能 | [skill_ids.hpp](skill_ids.hpp)、[内置规则表](skills/builtin_skill_rules.hpp)、[回调声明](skills/builtin_skill_effects.hpp) 和对应效果文件 | 窗口推导、触发时点、优先级、资源和重复实例。涉及死亡或黎明时，返回具名 `SkillResult` 并在 `apply_follow_up_effect` 接续 |
| 改行动限制 | [行动规则](rules/action_rules.cpp)、[技能选项](rules/skill_options.cpp)、[实例可用性](rules/abilities.cpp) | 同时检查本人快照、直接提交、错误码和是否继续等待。涉及隐蔽信息的真实裁定留到结算 |
| 增加推进步骤 | [FlowStep](rules/flow_step.hpp)、[主循环](rules/flow.cpp) | 处理函数返回下一步，分别验证最后一人答复、超时、无人操作与永久离场 |

## 模块与状态所有权

每个 `RoomContext` 内嵌一个 `GameContext`，由后者持有本房间最近一局的 `shared_ptr<Game>`。`GameContext` 保存对所属房间的非拥有引用，禁止复制和移动。请求队列允许多方投递，只有所属房间的 worker 消费请求、修改对局和构造快照。适配器和投影编入 `lycanmasx_runtime`，规则核心编入 `lycanmasx_game_logic`，核心只接收可信身份、时间和强类型命令。

| 维护位置 | 负责的状态和行为 |
| --- | --- |
| [房间适配](game_context.cpp)、[游玩席](room_seats.hpp) | 成员及准备状态、模板选择、权限与 JSON 转换、局号和生命周期。 |
| [单局入口](game.hpp)、[单局状态](game_state.hpp) | 冻结的座位与定义、玩家身份和私有知识、当前阶段及终局结果。 |
| [模板配置](templates/template_config.cpp)、[模板目录](templates/template_catalog.cpp)、[角色定义](roles/role_definition.cpp) | 解析房间配置，组合角色与技能，推导所需窗口并校验完整定义。 |
| [技能注册与回调](skills/skill_registry.hpp)、[技能规则](skills/builtin_skill_rules.hpp)、[技能资格](rules/abilities.cpp) | 注册及冻结效果入口，按持有者、窗口和资源选出可执行实例。 |
| [行动校验](rules/action_rules.cpp)、[行动执行](rules/actions.cpp)、[昼夜及投票流程](rules/flow.cpp)、[独立决策](rules/decisions.cpp) | 接收强类型行动，轮转发言与投票，派发协作、救援以及投票前后的答复。 |
| [夜间结算](rules/night.cpp)、[死亡效果](rules/death_effects.cpp)、[批次结算](rules/resolution.cpp) | 锁定夜间意图和伤害，处理跟随、延期、出局响应与胜负。 |
| [聊天值类型](chat.hpp)、[局内发言](chat.cpp)、[房间投递](game_context_chat.cpp)、[公私投影](../GAME_SYNC/projection.hpp) | 核验发言、计算收件人，按受众生成公开或本人可见的事件和快照。 |

房间先校验会话、成员和权限，把正在执行的目标房间 ID、有效权限和只读请求交给 `GameContext::process_request()`。跨房管理员命令也使用目标房间的 ID。每次 tick 先维护成员，再消费本批请求，最后推进时限并发布结算。适配器用 `publish_game_phase()` 以 CAS 同步 `idle` 和 `running`，并发关闭优先。回收时先以 `room_closed` 终止对局，再移除成员。线程机只负责房间调度及回收。

`RoomMemberSeat::seat_id` 为空表示观战。`RoomSeatState::playing_seats` 按座号映射玩家 ID，开局复制为 `Game::seats_`。成员列表在离房时可交换删除，局内始终使用冻结映射。同一 tick 发现的成员失效按座号送入规则核心。[入座与离场规则](RULES.md#入座准备与离场)

### 查状态时先看什么时候清理

[turn_state.hpp](rules/turn_state.hpp) 集中定义各阶段的数据。[game.hpp](game.hpp) 持有这些对象，其他模块只在所属 worker 上同步使用它们。

| 数据 | 谁负责更新和重置 | 容易混淆的寿命 |
| --- | --- | --- |
| `state_` 与对局计数器 | `create` 发牌，一局一份 | 玩家离场仍保留身份、技能历史和已知信息。窗口号、技能与决策编号在局内单调分配 |
| `persistent_` | 各技能按规则到期 | 已交换过的席位跨夜保留。长期绑定持有来源技能，归还借用技能不会撤销已经成立的效果 |
| `night_` | `begin_night` 整体重置，`prepare_night` 应用到期和开夜效果 | 交换映射只在当夜使用。提交意图保留原窗口号，夜末才清空。炼金可能把黎明伤害推迟到白天 |
| `window_` | `open_window` 整体重置 | 本窗的放弃记录、决策、单人响应者和截止时间随切窗失效，未结算夜间意图不受影响 |
| `election_` | `begin_election` 开始一次报名，`finish_election` 结束警选 | 当前候选、曾报名者与已答复者用途不同。中断后的自爆次数跨夜保留 |
| `day_` | 新夜开始时准备下一次白天的数据 | 当夜乌鸦加票要延续到白天。发言游标、PK 轮次与投票结果可跨独立决策窗口 |
| [`resolution_`](rules/resolution_state.hpp) | 按结算顺序出队，`finish_skill` 取回并清空待续行动 | 被动执行期间仍持有原主动技能的费用。死亡批次另存续接方向 |
| [`death_batch_`](rules/death_batch.hpp) | `begin_batch` 开始，`resolve_deaths` 处理完响应后清理 | 待公开的伤害、跟随、死亡技能、交徽和遗言可能跨过多个窗口 |

### 故障定位

在所属 worker 上调用 `game->last_failure()`，或在调试器里查看 `failure_`。普通非法行动不会写入故障。内部异常保留终止前的局号、窗口、`Phase`、`FlowStep`、相关座位和技能。先读 `kind` 区分分配失败、状态异常、回调异常、配置异常和推进异常，再用 `location.file_name()` 与 `location.line()` 定位检查点或异常捕获边界。

诊断值保存在对局内存中，随对局释放。协议继续使用原有错误码和终局原因。服务不为此写文件、打印异常或打开 Drogon 日志。

### 配置、身份与私有知识

- `TemplateKey` 以模板 ID 和人数定位预设。`GameDefinition` 包含角色、阵营、技能注册表及 `GameTemplate`。后者以 `RoleCount` 表达重复牌，以 `SkillOverride` 表达角色技能参数，以 `RuleDefinition` 保存时限、平票、亮牌、胜利和模板特例。房间接受完整牌组和已支持的房规，推导夜窗和咒狐胜利条件，整份校验通过才替换原配置。开局复制可信调用方自建的注册表和覆盖参数，内置注册表可只读共享。客户端可提交的配置字段见[房间配置协议](../GAME_SYNC/PROTOCOL.md#房间配置)。
- `RoleDefinition` 组合初始阵营、屠边分组与原生技能，同一技能可供多种身份复用。模板、角色和技能的静态 key 与显示名引用程序期有效的不可变文本。新增身份或技能时，在对应枚举的 `SIZE` 之前追加，保留已有项的顺序。[角色标识](role_ids.hpp) · [技能标识](skill_ids.hpp)
- `PlayerState` 分别保存原始牌、当前身份、展示身份、实际阵营、屠边分组和个人胜方。狼队互认、继承刀权、警徽和崇拜关系分别记录。生死有存活、待公布出局、延期出局、已出局四态，连接可用性单独记录。
- `Knowledge` 按时间保留玩家提交的技能与原选目标、查验或身份报告、有权获知的药剂窗刀口（含空刀）和协作毒药整体裁定。联合查验只记录两席以及其中是否有狼。协作邀请记录目标与协助者，各人的具体答复留在决策状态中。同步层在 owner worker 上分别构造同一版本的公私载荷，按原受众追加有界日志并支持按游标恢复。[同步与重连协议](../GAME_SYNC/PROTOCOL.md)

### 技能实例与结算队列

模板和对局共用[内置技能规则定义](skills/builtin_skill_rules.hpp)。`SkillCatalog::initialize()` 在所有 AOP 作用域外、启动 worker 前构建并校验技能表。函数局部静态标志缓存初始化结果，失败阻止启动。`SkillDefinition` 记录触发条件、窗口、优先级、只读参数和回调。`SkillParameters` 描述目标形状、次数、起始夜、冷却和重复目标限制。回调按值接收对局、只读调用及参数的共享指针，覆盖整个调用期。具名效果按[攻击与保护](skills/effects_attack.cpp)、[查验与控制](skills/effects_information.cpp)、[持续与授予](skills/effects_persistent.cpp)、[白天行动](skills/effects_day.cpp)维护。

| 运行时类型 | 所有者和有效期 |
| --- | --- |
| `SkillState` | 每名玩家持有自己的实例，重牌也各有独立资源。内部 `instance_id` 用于排序，对外的 `wire_id` 按持有席分配，在局内唯一且不复用。实例记录来源、余额、选座与实际目标历史、抑制和到期状态。 |
| `SkillInvocation`、`PendingSkill` | 夜间按座位和实例收集意图，同一席可有多个。调用携带原窗口、夜数、目标、协助者等值以及技能弱引用。队列按阶段排空。执行前复核实例归属、资源、触发及适用窗口，同夜待结算的意图保留原窗口身份。排序依据见[技能与死亡结算](RULES.md#技能与死亡结算)。 |
| `PendingDecision`、`Collaboration` | 决策 ID 与可答复者绑定，时限取当前窗口。单人技能响应期间由 `window_.choice_skill` 持有实例，多人协作按邀请分别记录答复。 |
| `Protection`、`Link`、`Servant` | 保存已成立的保护、梦游／魅惑／命运关系和夜仆到期夜。`Link` 强持有来源技能，即使临时借用结束也可完成已建立的效果。死亡技能队列持有弱引用，出队时复核资格。 |

`SkillCharge` 表示生效扣次、按目标扣次或延后扣次。借用实例通过弱引用将余额与有效目标历史写回来源实例，玩家自己的选座和报告分别存储。C++ 命令仅给技能类型且匹配多个实例时返回 `ambiguous_skill`。各技能的使用条件见[全技能表](RULES.md#全技能表)。

### 阶段续接与死亡批次

`PhaseState` 保存外部阶段、当日、当夜和单调窗口号。`WindowState` 保存起点和截止时间。worker 用命令的可信接收时刻校验原窗口，用实际处理时刻确定下一可操作窗口的起点。每次受理、到期或离场后统一检查剩余机会。[窗口时限与超时](RULES.md#窗口时限与超时)

`SpeechState` 保存发言顺序和游标。`VoteState` 保存候选、资格、票重和轮次，警选另记曾报名者。`day_.completed_vote` 在投票结算期间持有本轮有效票型。`Continuation` 记录当前死亡批次完成后应开始白天、恢复被打断的发言、进入放逐投票或入夜。各分支中的实际响应顺序见[白天行动窗口](RULES.md#白天行动窗口按玩家响应顺序)。

`DeathSource` 分别保留同一席的伤害来源、原死因、穿透属性、昼夜和预留序号。`DeathBatch` 保存批次开始时各席的存活、阵营与屠边分组、待处理伤害、跟随、死亡技能、警徽和遗言队列。实际出局每席只生成一条 `DeathRecord`。`initial_counts_` 区分开局就缺席的屠边类别。`GameOutcome` 保存结束原因、胜方、个人获胜名单和决定胜负的死亡序号。批次处理后释放，供重连使用的事件由同步层保留。[死亡批次定义](rules/death_batch.hpp) · [技能与死亡结算](RULES.md#技能与死亡结算)

## C++ 接入

1. 用 `make_definition()` 构造预设，或提供完整的可信 `GameDefinition`。`validate_definition()` 检查游玩人数是否为 4–16 人，并校验角色／阵营、技能回调、参数及阶段依赖，包括模仿、赠予、增幅或转爪可能用到的能力。用 `Game::create()` 传入冻结座位、局号、服务端随机种子和单调时间。创建失败返回空指针和具体错误码，房间保留最近一局。
2. 在所属 worker 上调用 `process_command()` 处理强类型命令，调用 `advance_time()` 处理到期窗口。房间通过 `set_availability()` 更新连接可用性，通过 `remove_members()` 批量处理永久离场，通过 `abort()` 终止对局。运行中的回调或分配失败按 `resource_failure` 终止。
3. 局内文本经 `Game::process_chat()` 校验，`ChatResult` 返回错误或临时的 `ChatMessage` 值，其中包含文本、频道和固定容量的收件人 ID 数组。房间适配器核验成员资格，按发送时的受众投递，输出前再核验连接代次。公开快照与个人快照由 `game_sync::Projection` 分别构造，网络层只传递已裁剪的值。

## 请求用法

使用既有 `game_request` 包装，JSON 整体不超过 8192 字节。身份、权限和接收时间由会话／房间适配器提供，不接受客户端指定 actor。

```json
{"op":"game_request","data":{"action":"set_template","deck":{"werewolf":1,"villager":1,"seer":1,"hunter":1},"rules":{"victory":"eliminate_faction","sheriff":false,"sheriff_badge_explosion":"single","reveal_eliminated_roles":true,"public_ballots":true,"first_night_attacks":true,"first_night_charm":true,"witch_self_save":"forbidden","guard_and_save":"die"}}}
{"op":"game_request","data":{"action":"sit","seat":0}}
{"op":"game_request","data":{"action":"ready"}}
{"op":"game_request","data":{"action":"start"}}
```

上例为四人自定义板，四个游玩席均已入座、在线并准备后，房主即可发送 `start`。准备期可执行 `set_template`、`sit`、`spectate`、`ready`、`unready`、`start`。字段按动作校验，未知字段会被拒绝。[房间配置协议](../GAME_SYNC/PROTOCOL.md#房间配置) · [开局条件](RULES.md#入座准备与离场)

房内成员在准备期和对局中都可调用 `template_catalog` 和 `get_template`。这两项查询只传动作及可选的预设字段（仅 `get_template` 支持 `preset`）。

玩家的局内行动命令必须携带 `game_id`、`window_id`、`sequence`，使用不带符号或多余前导零的十进制 **字符串** 表示 uint64。序号在本局内对每名玩家严格递增（首条可为 0），只有成功命令更新序号。`PlayerId`、`GameId`、`WindowId`、`DecisionId` 在核心中均为 `uint64_t`。`SeatId` 是零基 `uint8_t`，线上使用 JSON 整数，`MAX_PLAYERS` 为 16。收到时刻必须在当前窗口的 `[开始, 截止)` 内；即使已入队，已关闭窗口也不会回滚。

```json
{"op":"game_request","data":{"action":"use_skill","game_id":"0","window_id":"1","sequence":"0","skill_instance_id":"17","targets":[2]}}
{"op":"game_request","data":{"action":"vote","game_id":"0","window_id":"8","sequence":"1","target":null}}
```

成功回执附带当前局号与窗口号。技能触发的翻牌通过公开 `card_revealed` 事件发布。动作描述、快照、分页和重连见[同步协议](../GAME_SYNC/PROTOCOL.md)。

| 局内 action | 附加字段 | 含义 |
| --- | --- | --- |
| `use_skill` | `skill_instance_id`、`targets`，可选 `selected_skill`、`helpers`、`direction` | 按本人快照的 `actions` 提交实例、目标与可选参数 |
| `vote` | `target` 座号或 null | 投票／弃票 |
| `end_speech` | 无 | 结束本人当前发言或遗言 |
| `pass` | 无 | 放弃本窗口剩余的可选夜间行动 |
| `sheriff_candidacy` | `standing` 布尔值 | 参选／退水 |
| `decision` | `decision_id` 十进制字符串、`choice`、`targets` | 按决策列出的 `choices` 和目标数答复。方向用 `clockwise`／`counterclockwise`，拒绝用 `reject` 和空目标数组 |

`skill_instance_id` 随本人快照恢复。`source` 说明实例来源，仅用于展示。下例分别提交授予技能、单目标技能、协作邀请和独立答复。

```json
{"op":"game_request","data":{"action":"use_skill","game_id":"0","window_id":"3","sequence":"1","skill_instance_id":"17","targets":[4],"selected_skill":"inspect_alignment"}}
{"op":"game_request","data":{"action":"use_skill","game_id":"0","window_id":"8","sequence":"2","skill_instance_id":"17","targets":[7]}}
{"op":"game_request","data":{"action":"use_skill","game_id":"0","window_id":"9","sequence":"3","skill_instance_id":"17","targets":[7],"helpers":[2,5]}}
{"op":"game_request","data":{"action":"decision","game_id":"0","window_id":"10","sequence":"1","decision_id":"0","choice":"accept","targets":[]}}
```

客户端从当前 `actions` 读取候选座位、目标数、协助者人数及 `decision_id`。多目标放在同一个 `targets` 数组中。[提交当前动作](../GAME_SYNC/PROTOCOL.md#提交当前动作)

回执沿用 `ok/error`，失败返回实际原因，例如 `not_ready`、`seat_occupied`、`spectator_forbidden`、`wrong_game`、`stale_window`、`deadline_passed`、`invalid_target`、`duplicate_action`、`skill_unavailable`、`resource_exhausted`。验证失败不消耗技能；回调异常／失败使本局以 `resource_failure` 终止，当前请求返回 `resource_error`。管理终止沿用已有 `force_abort`，不新增游戏内越权入口。

决斗或自爆回调返回 `error=none, state_changed=false` 时，已受理的请求占用序号，原窗口仍有效。协作结算中若回调主动终止对局，服务端保留终局原因并停止派发后续提议和窗口。

## 文本发言

`spectator_chat` 和 `game_chat` 均通过 `game_request` 提交，频道和收件人由服务端决定。接入时按本人快照开放的入口发送。[发言资格与可见范围](RULES.md#发言资格与可见范围)

```json
{"op":"game_request","data":{"action":"spectator_chat","text":"大家好"}}
{"op":"game_request","data":{"action":"game_chat","game_id":"0","window_id":"1","sequence":"3","text":"讨论本夜目标"}}
{"op":"game_request","data":{"action":"game_chat","game_id":"0","window_id":"23","sequence":"9","decision_id":"5","text":"这次要同意吗？"}}
```

`spectator_chat` 仅接收 action、text，不携带局号、窗口或序号。`game_chat` 使用当前局号、窗口与可信服务端接收时间，并与技能、投票、结束发言等操作**共用每名玩家的递增 sequence**。校验失败的消息不消耗序号。文本和结束发言是两条独立命令，结束轮次用 `end_speech`。协作私聊须带对应邀请的 `decision_id`。

文本必须为合法 UTF-8，不能只包含 ASCII 空白；允许换行和制表符，拒绝其他 ASCII 控制字符。每条解码后的消息最多 500 个 Unicode 码点和 2048 B UTF-8，超限返回 `message_too_large`。

成功回执沿用 `ok/error`。局内聊天在结算后的公私事件批次中携带如下正文，另有该流的 seq。

```json
{"event":"chat","channel":"faction","room_id":"7","sender":"100","seat":0,"game_id":"0","window_id":"1","text":"讨论本夜目标"}
```

频道为 `spectator`、`game`、`faction`、`collaboration`。局内消息带 seat、game_id、window_id；进行中的旁观消息只附加 game_id，空闲旁观消息不带对局字段。64 位标识均为十进制字符串，不发送角色或收件人清单。局内消息通过校验后按发送时的受众排队，成功回执表示服务端已接受该消息。若编码或日志追加失败，房间从第一条待写事件继续重试，已接受的命令序号保持有效。闲时聊天实时发送。

有效重连按游标补发属于原受众的消息。出局者首次获得旁观区权限时，可收到本局仍保留的最近 64 条旁观消息。历史截断见私有流的 `truncated` 字段。[事件、分页与恢复](../GAME_SYNC/PROTOCOL.md#事件分页与恢复)

## 构建与测试

在仓库根目录分别执行 Release 构建和测试。

```powershell
./src_backend/scripts/build-release.ps1
./src_backend/scripts/test-release.ps1
```

默认套件在规则层逐个启动并推进全部 32 个内置模板，WebSocket 整局覆盖标准场、六人明牌场、动物梦境和云端探查。构建后在 `src_backend/` 下运行 `ctest --preset release-full` 可通过真实客户端验证全部 32 个模板。配置、回调故障与序号回绕在进程内验证。

网络验收通过回环 WebSocket 注册、入座、读取各自快照并提交命令，覆盖胜利、再次开局和个人胜利目标。测试进程可推进游戏时钟，发牌仍使用所属 worker 的随机源。

默认 CTest 套件会运行白猫到期与放逐猎人开枪、决斗打断发言后的计时、觉醒猎人无狼可巡等复现用例。在 `src_backend/` 下运行 `ctest --preset release -L pending_rule` 可单独验证待定裁定的现行表现。[结算回归测试](../../tests/adversarial_settlement_tests.cpp)

### 对照固定种子对局

在 `src_backend/` 下用同一工具链、同一组参数分别运行改动前后的测试程序。下面的示例在每个可操作窗口和最后一次采样时记录命令历史、截止时间、公私快照与新增事件。使用不同文件名保留两次结果，再用 `Get-FileHash` 比较。记录含所有席位的私有信息，只用于本地测试。

```powershell
./build/release/bin/random_match_tests.exe actions --seed 7890 --cases 16 --trace build/actions.jsonl
./build/release/bin/random_match_tests.exe disruptions --seed 7890 --cases 192 --windows 1200
```

可选分组为 `templates`、`actions` 和 `disruptions`。默认每局采样至多 160 个可操作窗口，`capped` 表示达到采样上限。需要核对终局时调高 `--windows`，对局本身仍按原有 16 轮上限裁定。
