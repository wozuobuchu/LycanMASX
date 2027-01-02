# GAME 对局引擎阅读指南

规则核心使用 C++20，在所属房间的 worker 上处理对局。房间适配器接收玩家命令并发布结算结果。真人与 LLM 共用接入接口，界面、语音和模型推理由外部程序负责。

玩法见[房间与开局](RULES.md#入座准备与离场)、[模板配牌](RULES.md#配牌)、[全牌表](RULES.md#全牌表)和[全技能表](RULES.md#全技能表)。按玩家可响应顺序查阅[夜间窗口](RULES.md#夜间行动窗口按玩家响应顺序)或[白天窗口](RULES.md#白天行动窗口按玩家响应顺序)。

按问题查找：[命令校验](#从一条命令读懂对局) · [昼夜切换](#昼夜与死亡响应) · [静态技能与角色](#静态技能与角色) · [技能队列](#技能与被动的顺序) · [三个场景](#沿着三个场景跟代码) · [状态的有效期](#查状态时先看什么时候清理) · [死亡结算与判胜](#死亡结算与判胜) · [故障定位](#故障定位) · [回归验证](#回归验证)

## 从一条命令读懂对局

先在 [`Game::process_command()`](rules/actions.cpp) 打断点，看 `command.actor`、`command.window_id` 和 `command.action`。跟到 [`run_until_waiting()`](rules/flow.cpp) 后，**按 `step_` 在 `make_step_handlers()` 里找对应函数，看它返回哪一步。** 遇到 `wait_for_input` 时，直接看主循环如何决定等人还是关窗。`phase()` 是客户端看到的阶段，`step_` 是服务端正在做的工作。例如客户端仍在警上发言时，引擎可能正在处理自爆引发的黎明结算。

### 第一遍的阅读顺序

| 顺序 | 打开文件 | 看完应能回答 |
| --- | --- | --- |
| 1 | [actions.cpp](rules/actions.cpp) 的 `process_command` 和 [game.cpp](game.cpp) 的 `validate_command` | 谁在什么窗口提交？何时接受序号？ |
| 2 | [action_rules.hpp](rules/action_rules.hpp) 和 [action_rules.cpp](rules/action_rules.cpp) | `menu` 给出哪些行动？`validate` 接受哪一条？`needs_response` 还等这一席吗？ |
| 3 | [skill_options.cpp](rules/skill_options.cpp) | `skill_eligibility` 检查实例，`validate_targets` 检查选座，技能自己的 `check` 处理特例。候选生成与命令校验共用这些判断。 |
| 4 | [actions.cpp](rules/actions.cpp) 的 `apply_action` | 已确定的技能实例、选座或选票位置写到哪里？返回哪个 `FlowStep`？ |
| 5 | [flow.cpp](rules/flow.cpp) 和 [flow_step.hpp](rules/flow_step.hpp) | 当前要关窗、继续结算，还是等输入？ |
| 6 | [night.cpp](rules/night.cpp)、[skill_queue.cpp](rules/skill_queue.cpp)、[skill_effects.cpp](rules/skill_effects.cpp) | 意图何时生效？中途触发的被动和原技能谁先扣次？ |
| 7 | [resolution.cpp](rules/resolution.cpp) 和 [death_responses.cpp](rules/death_responses.cpp) | 出局后谁还要答复？批次结束回到哪里？ |
| 8 | [death_resolver.cpp](rules/death_resolver.cpp)、[death_rules.cpp](rules/death_rules.cpp) 和 [victory.cpp](rules/victory.cpp) | 哪些伤害有效？谁先出局？哪一次死亡决定胜负？ |
| 9 | [授权视图](views.cpp)、[单席编码](../GAME_SYNC/player_encoding.cpp) | 本人能看到哪些候选、已提交记录和报告？ |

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

**能操作与必须等待分开判断。** 报名后可以改选，已经表态的玩家不再阻挡关窗。发言期间其他人可能有自爆或决斗按钮，窗口只等当前发言者。暂时断线保留响应机会，永久离场才会清理资格。聊天走 [process_chat](rules/chat_rules.cpp) 和 `ActionRules::audience`，与行动共用序号，发消息不会结束发言。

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
4. [查验回调](skills/impl/inspect_alignment.cpp) 调用 [SkillContext::inspect](skills/skill_context.cpp) 按展示身份计算结果，`learn` 只向本人记录报告。队列完成扣次和后续被动，开启下一夜窗或转入夜末结算。调试时可以对照 `window()`、`night_.index` 和本人的 `knowledge`。

#### 白狼王警上自爆带人

1. 警上发言时，`use_skill` 把调用放入 `resolution_.immediate`。[带人回调](skills/impl/self_destruct_attack.cpp) 写入 `effect.explosion` 和被带走的目标，返回 `pending`。若回调返回未生效，原发言、倒计时和黎明伤害保持不变。
2. 在 [apply_follow_up_effect](rules/skill_effects.cpp) 观察 `night_.deferred_dawn`。正常黎明先提交夜间伤害、跟随和熊的被动，再发自爆公告、亮牌，依次处理白狼王和目标。需要炼金救援时，带走目标的伤害先进入待处理批次。
3. `finish_skill` 扣次，记录警选自爆次数。白狼王带人会取消这轮警选并处理警徽。需要救援则先走炼金窗口，随后由 `resolve_deaths` 处理响应、判胜并决定是否入夜。
4. 可在 [election_callback_order](../../tests/adversarial_settlement_tests.cpp) 观察熊和白猫的被动。测试还覆盖熊的回调主动终止对局，后续自爆公告和扣次均停止。

#### 骑士决斗落空后恢复发言

1. 在[决斗回调](skills/impl/duel.cpp) 观察 `wolf` 和 `effect.interrupt`。先保存决斗时的真实阵营判断，避免骑士死亡引起的身份变化反过来改变决斗结果。
2. 决斗已生效且目标是好人时，`apply_follow_up_effect` 处理骑士出局。`finish_skill` 保存 `day_.suspended_speech` 中的阶段和发言进度，把续接方向设为 `resume_speech`。回调本身未生效时不会发生这次中断。
3. 完成死亡响应且未分胜负时，`resume_speech` 从原游标开始保留仍有发言资格的席位，`open_speeches` 为首位重新计时。原发言者仍有资格就从本人继续。放逐 PK 的候选人和轮次保留在 `day_.voting`，发言结束后继续重投。

### 改规则时从哪里下手

| 需求 | 主要修改位置 | 回归时关注 |
| --- | --- | --- |
| 增加身份 | [角色表](roles/role.hpp)、[预设配牌](templates/template_catalog.hpp) | 原生与复制技能的顺序、阵营互认、展示身份和胜利分组 |
| 增加技能 | [枚举与声明](skills/skill.hpp)、[实现目录](skills/impl/) | 参见[静态技能与角色](#静态技能与角色)。新底层裁定另查[结算扩展](#扩展结算规则) |
| 改行动限制 | [行动规则](rules/action_rules.cpp)、[技能选项](rules/skill_options.cpp)、[实例可用性](rules/abilities.cpp) | 同时检查本人快照、直接提交、错误码和是否继续等待。涉及隐蔽信息的真实裁定留到结算 |
| 增加推进步骤 | 在 [FlowStep](rules/flow_step.hpp) 的 `SIZE` 前追加步骤，在 [make_step_handlers()](rules/flow.cpp) 的 `BINDINGS` 中加入对应的处理函数 | 漏绑或重复绑定会导致编译失败。验证最后一人答复、超时、无人操作与永久离场 |

## 模块与状态所有权

从一个请求追到客户端可按以下顺序阅读。

1. [动作解析](../GAME_NET/game_request.cpp)把字段转换为命令，可信身份和接收时间取自当前会话与服务端时钟。[房间适配器](../GAME_RT/game_context.cpp)按命令类型分派。大厅操作、局内行动、聊天分别进入对应入口。
2. [窗口策略](rules/window_policy.cpp)为每个阶段绑定待响应条件与关窗后继。警选表态后仍能改选，等待条件已满足。插入技不阻塞窗口，夜间强制技能的超时选取沿用技能目录。显式结束发言和超时读取同一后继。
3. [行动执行](rules/actions.cpp)给出刷新范围。窗口推进或公共变化触发全房刷新，同窗的个人提交或狼队投刀只标记指定席。刷新只决定何时发送，视图仍逐席授权。
4. [公开与个人视图](views.cpp)裁剪发言顺序、投票候选、狼队投票、救援信息和技能来源。知识历史只借用当前 worker 内的只读区间，编码后传出的是不可变字节。新增[规则事件](rule_events.hpp)时必须同时指定受众和[编码](../GAME_SYNC/event_encoding.cpp)，任一访问器遗漏类型都会在编译时失败。

每个 `RoomContext` 内嵌一个 `GameContext`，由后者持有本房间最近一局的 `shared_ptr<Game>`。`GameContext` 通过 [RoomAccess](../GAME_RT/room_access.hpp) 借用房号、房主、成员容器、随机源和原子阶段，禁止复制和移动。请求队列允许多方投递，只有所属房间的 worker 消费请求、修改对局和构造快照。适配器和投影编入 `lycanmasx_runtime`，规则核心编入 `lycanmasx_game_logic`，核心只接收可信身份、时间和强类型命令。

| 维护位置 | 负责的状态和行为 |
| --- | --- |
| [房间适配](../GAME_RT/game_context.cpp)、[游玩席](room_seats.hpp) | [大厅](../GAME_RT/lobby.cpp)维护座位、准备和模板，适配器协调开局、结算和房间阶段。 |
| [单局入口](game.hpp)、[单局状态](game_state.hpp) | 冻结的座位与定义、玩家身份和私有知识、当前阶段及终局结果。 |
| [模板配置](../GAME_NET/template_config.cpp)、[模板目录](templates/template_catalog.cpp)、[角色定义](roles/role.hpp) | 解析房间配置，组合角色与技能，推导所需窗口并校验完整定义。 |
| [静态技能目录](skills/skill_catalog.cpp)、[技能声明](skills/skill.hpp)、[实例资格](rules/abilities.cpp) | 编译期校验声明。运行时按持有者、窗口和资源选出可执行实例。 |
| [行动校验](rules/action_rules.cpp)、[行动执行](rules/actions.cpp)、[昼夜及投票流程](rules/flow.cpp)、[独立决策](rules/decisions.cpp) | 接收强类型行动，轮转发言与投票，派发协作、救援以及投票前后的答复。 |
| [夜间结算](rules/night.cpp) 和 [黎明](rules/dawn.cpp) | 锁定夜间意图，冻结防护，保留伤害直到救援结束。 |
| [DeathRules](rules/death_rules.hpp) 和 [DeathResolver](rules/death_resolver.hpp) | 前者只读裁定，后者短暂绑定当前对局，执行出局、继承、跟随和响应。跨窗状态留在 `Game`。 |
| [判胜](rules/victory.cpp) 和 [阶段衔接](rules/resolution.cpp) | 独立重放死亡前缀。`Game` 负责结束对局、打开窗口或恢复阶段。 |
| [聊天值类型](chat.hpp)、[局内发言](rules/chat_rules.cpp)、[房间投递](../GAME_RT/game_context_chat.cpp)、[公私投影](../GAME_SYNC/projection.hpp) | 核验发言、计算收件人，按受众生成公开或本人可见的事件和快照。 |

[入房事务](../GAME_NET/room_entry.cpp)只协调投递。身份代次记录在[会话租约](../GAME_NET/lease.hpp)，成员变更由房间 worker 执行。投递成功只表示进入端点邮箱。已提交命令的回执构造失败时，当前连接结束，对局保持已提交状态。重连通过原成员的私有流与实际接收水位恢复。离开再入房获得新成员资格，无法读取上一份私有流。

房间先校验会话、成员和权限，把有效权限和只读请求交给 `GameContext::process_request()`。跨房管理员命令也以目标房间持有的 `RoomAccess` 为准。每次 tick 先维护成员，再消费本批请求，最后推进时限并发布结算。适配器用 `publish_game_phase()` 以 CAS 同步 `idle` 和 `running`，并发关闭优先。回收时先以 `room_closed` 终止对局，再移除成员。线程机只负责房间调度及回收。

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
| [`death_batch_`](rules/death_batch.hpp) | `DeathResolver::begin` 开始，`finish_death_batch` 或终局清理 | 待公开的伤害、跟随、死亡技能、交徽和遗言可能跨过多个窗口 |

### 故障定位

在所属 worker 上调用 `game->last_failure()`，或在调试器里查看 `failure_`。普通非法行动不会写入故障。内部异常保留终止前的局号、窗口、`Phase`、`FlowStep`、相关座位和技能。先读 `kind` 区分分配失败、状态异常、回调异常、配置异常和推进异常，再用 `location.file_name()` 与 `location.line()` 定位检查点或异常捕获边界。

诊断值保存在对局内存中，随对局释放。协议继续使用原有错误码和终局原因。服务不为此写文件、打印异常或打开 Drogon 日志。

### 配置、身份与私有知识

- `TemplateKey` 以模板 ID 和人数定位[预设](templates/template_catalog.hpp)。`GameDefinition` 只持有本局的阵营和 `GameTemplate`，后者包含牌组、人数和房规。[配置编解码](../GAME_NET/template_config.cpp) 只处理数据，[房间适配器](../GAME_RT/lobby.cpp) 负责应用。自定义牌组与锁定身份都沿用固定角色定义。[房间配置协议](../../BACKEND_PROTOCOL.md#configuration)
- [窗口推导](templates/template_catalog.cpp) 从原生技能开始，沿复制、继承与 `grants` 遍历可能获得的技能，再合并 `extra_windows`，按 `NIGHT_ORDER` 排列。推导只决定本局可能需要的夜窗，开窗时仍要核验具体实例。
- `PlayerState` 分别保存原始牌、当前身份、展示身份、实际阵营、屠边分组和个人胜方。狼队互认、继承刀权、警徽和崇拜关系分别记录。生死有存活、待公布出局、延期出局、已出局四态，连接可用性单独记录。
- `Knowledge` 按时间保留原选目标、强制随机补选、查验、技能取得和触发、接刀及继承报告。女巫按药剂窗保存刀口，炼金魔女按 `sees_team_knife` 每夜首次可见时保存团队刀口，均含空刀。联合查验只记录两席以及其中是否有狼。同步层在 owner worker 上分别构造同一版本的公私载荷，按原受众追加有界日志并支持按游标恢复。[同步与重连协议](../../BACKEND_PROTOCOL.md#events)
- [`remember_decision`](rules/actions.cpp) 按答复席当时可见的选项记录独立决策。成功发动的技能已有 `skill_choice`，警徽处置已有 `badge_changed`。协作答复按邀请分别保存在本人历史，提议者只获得整体裁定。仅 [`advance_time`](game.cpp) 到达截止时间时对未答复席记录 `timeout`，失去资格触发的自动关窗不写答复。梦语决策和行动报告共用窗口号，答复中不带实际梦游者。

## 静态技能与角色

找一个技能时，先在 [skill.hpp](skills/skill.hpp) 搜索 `Skill<SkillId::dream>`，再跳到 [impl/dream.cpp](skills/impl/dream.cpp)。声明决定摄梦在哪个窗口出现、选几个人、超时怎么办。实现根据上次**实际目标**判断连续摄梦，登记梦游保护和跟随。想知道谁能摄梦，回到 [role.hpp](roles/role.hpp) 查配技。

### 从声明到开局

```mermaid
flowchart LR
    ID[SkillId 有效区间] --> S[每个 ID 的 Skill 特化]
    S --> C[编译期按 ID 生成只读数组]
    S --> I[CMake 检查同名实现并加入目标]
    C --> A[skill_definition]
    R[角色固定配技] --> B[role_definition]
    T[预设或自定义牌组] --> W[推导夜窗]
    A --> W
    B --> W
    W --> G[发牌并创建 SkillState]
    G --> M[ActionRules 或被动触发]
    M --> Q[dispatch_skill]
    I --> H[该技能的 apply]
    Q --> H
```

- [skill_catalog.cpp](skills/skill_catalog.cpp) 用 `index_sequence` 展开从 1 到 `SIZE - 1` 的特化，数组下标为 ID 减一。`invalid` 和 `SIZE` 不占目录条目。缺声明、重复标识、无效目标数、触发时点与窗口不匹配等问题在构建时暴露。
- [skills.cmake](../../cmake/skills.cmake) 读取单行 `struct Skill<SkillId::名称>`，只把对应的 `impl/名称.cpp` 加入目标。漏文件、重复声明、目录里多出的实现均会使配置失败。实现缺少回调定义会导致链接失败。
- 正式程序链接 [catalog.cpp](catalog.cpp) 的只读查询。需要改变配技或模拟异常的测试单独链接 [TestCatalog](../../tests/test_catalog.cpp)，每个作用域结束时恢复上层定义。跨 worker 的长历史测试使用[单独的只读定义](../../tests/long_history_template.cpp)。

### 枚举和协议名称怎么查

- 已有枚举值时，直接调用 `skill_definition(id)`、`role_definition(id)` 或 `make_definition({id, 人数})`。目录按 ID 排列，技能、角色、预设从 1 开始，网络操作从 0 开始。
- 收到字符串时，`skill_by_key`、`role_by_key` 和 `template_by_key` 通过 [EnumKeyIndex](../GAME_DEF/enum_key_index.hpp) 反查。构造函数用 `consteval` 对单独的索引排序并检查空键和重名。运行时二分定位后还要精确匹配，未知名称返回空值。目录本身的编号、显示顺序和发牌顺序保持原样。
- 房主提交完整配置时没有预设 ID。[预设匹配](../GAME_NET/template_config.cpp) 先以各角色的张数查找同牌组候选，再比较完整房规。相同配置取原目录中最靠前的一项。
- [EnumSet 和 EnumOrder](enum_tables.hpp) 分别回答某个值是否存在、在规则顺序里排第几。`SkillDefinition::windows` 在编译期确定。[RuleIndex](rules/rule_definition.hpp) 在开局验证通过后按本局配置建立一次，保留不同的夜窗、倒计时和死因顺序。未列入顺序的死因并列排在最后，后续仍按原有规则破同序。
- `Game::player(seat)` 按固定座号直接访问玩家。开局校验座号从 0 起连续，离场只改可用状态。房间成员列表允许交换删除，不能用它的下标代替局内座号。同一技能可能有多份来源不同的实例，选择实例仍需核对持有者和实例编号。

### 规则、实例与调用

[SkillDefinition](skills/skill_types.hpp) 描述所有同类技能共享的规则。默认是夜间主动、每窗一次、整局不限次、生效扣一次。特殊资格放在 `ready`，原选座限制放在 `check`。二者都是只读查询，候选探测可能只传入一个座位。调换、反射后的目标只在执行时使用，不能用隐藏结果筛掉候选项。

| 运行时类型 | 所有者和有效期 |
| --- | --- |
| `SkillState` | 每名玩家持有自己的实例，重牌也各有独立资源。内部 `instance_id` 用于排序，对外的 `wire_id` 按持有席分配，在局内唯一且不复用。实例记录来源、余额、选座与实际目标历史、抑制和到期状态。 |
| `SkillInvocation`、`PendingSkill` | 夜间按座位和实例收集意图，同一席可有多个。调用携带原窗口、夜数、目标、协助者等值以及技能弱引用。队列按阶段排空。执行前复核实例归属、资源、触发及适用窗口，同夜待结算的意图保留原窗口身份。排序依据见[技能与死亡结算](RULES.md#技能与死亡结算)。 |
| `PendingDecision`、`Collaboration` | 决策 ID 与可答复者绑定，时限取当前窗口。单人技能响应期间由 `window_.choice_skill` 持有实例，多人协作按邀请分别记录答复。 |
| `Protection`、`Link`、`Servant` | 保存已成立的保护、梦游／魅惑／命运关系和夜仆到期夜。`Link` 强持有来源技能，即使临时借用结束也可完成已建立的效果。死亡技能队列持有弱引用，出队时复核资格。 |

`SkillCharge` 表示生效扣次、按目标扣次或延后扣次。借用实例通过弱引用将余额与有效目标历史写回来源实例，玩家自己的选座和报告分别存储。C++ 命令仅给技能类型且匹配多个实例时返回 `ambiguous_skill`。各技能的使用条件见[全技能表](RULES.md#全技能表)。

[SkillContext](skills/skill_context.hpp) 只在回调内有效。使用 `protect_targets(Defense::guard)`、`bind(LinkKind::charm)` 或 `inspect(Inspection::alignment)` 可以复用已有裁定。夜间效果和被动通常返回 `applied` 或 `ineffective`。需要出局预防的即时行动填写 `effect` 并返回 `pending`。主循环随后处理公开目标、实际受害者和中断方向，回调内禁止再次推进或排空队列。

### 新增主动技能

以下示例复用现有窗口和结算能力。给 `SkillId` 末尾的 `SIZE` 前追加 `watch,`。在同一头文件中写特化，表示每局可查验一次其他席位的阵营。

```cpp
template <>
struct Skill<SkillId::watch> {
    static SkillResult apply(SkillContext& context);
    static constexpr SkillDefinition definition{
        .key = "watch",
        .night_step = NightStep::seer,
        .priority = 500,
        .targets = ONE_OTHER,
        .max_uses_per_game = std::uint16_t{1},
        .mapping = TargetMapping::reflectable,
        .apply = &apply,
    };
};
```

在 `skills/impl/watch.cpp` 实现回调。

```cpp
#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::watch>::apply(SkillContext& context) {
        return context.inspect(Inspection::alignment);
    }
}
```

### 新增被动技能

在 `SkillId::SIZE` 前追加 `riposte,`，在同一头文件声明一次性的受查验或中毒反击。触发者会提供实际施术者，玩家无需下命令。

```cpp
template <>
struct Skill<SkillId::riposte> {
    static SkillResult apply(SkillContext& context);
    static constexpr SkillDefinition definition{
        .key = "riposte",
        .trigger = SkillTrigger::investigated_or_poisoned,
        .windows = INVESTIGATION_OR_POISON_WINDOWS,
        .priority = 500,
        .targets = ONE_OTHER,
        .max_uses_per_game = std::uint16_t{1},
        .apply = &apply,
    };
};
```

在 `skills/impl/riposte.cpp` 提交一份可被保护抵挡的反击伤害。

```cpp
#include "../skill_context.hpp"

namespace game_logic {
    SkillResult Skill<SkillId::riposte>::apply(SkillContext& context) {
        const auto& hit = context.action;
        context.game.add_damage(hit.actor, hit.targets.seats[0], DeathCause::retaliation, hit.skill_id);
        return SkillResult::applied;
    }
}
```

夜初、黎明、放逐报告、普通自爆和查验或中毒由 `invoke_passive` 按 `trigger` 查找实例。出局预防额外声明 `prevents` 与 `precedence`，只读预判与正式结算共用资格。**需要玩家确认的死亡技能属于主动响应**，用 `DEATH_SKILL_WINDOW` 配合 `DeathResponse::gun` 或 `any`，见 [shoot.cpp](skills/impl/shoot.cpp) 和 [patrol.cpp](skills/impl/patrol.cpp)。

### 新增角色

在 `RoleId::SIZE` 前追加 `watcher,`，在 `ROLE_CATALOG` 末尾按同样顺序追加下面的条目。示例角色拥有前两个技能，模仿者只能复制查验。

```cpp
RoleDefinition{
    .id = RoleId::watcher,
    .key = "watcher",
    .initial_faction = GOOD_FACTION,
    .victory_group = VictoryGroup::deity,
    .initial_skills = {SkillId::watch, SkillId::riposte},
    .copy_override = SkillList{SkillId::watch},
},
```

在[每种语言的词典](../../../src_frontend/src/i18n/locales/)中给 `watcher` 填写名称、简介和参考玩法，给 `watch`、`riposte` 填写名称和效果。为新角色添加[同名徽记](../../../src_frontend/assets/table/cards.svg)和[角色配色](../../../src_frontend/src/ui/guide/palette.ts)。阵营、原生技能、复制列表、触发方式、时点、次数和优先级由正式规则目录导出。联机的 `template_catalog` 仍只提供可用角色和预设的 key。

省略 `copy_override` 时按原生顺序复制并排除团队刀。显式空表表示无技能可复制。原生或复制增强分别用 `enhanced_native` 和 `enhanced_copy` 表达。要让角色进入预设，再修改对应的 `deck`，保持总人数与牌序。新增阶段、协议字段或死因还要扩展相应的底层规则。

### 更新图鉴和协议表

1. 先构建后端 Release。[导出程序](../../tools/export_catalog.cpp)读取正式目录，生成 `src_backend/build/release/cmake/game-catalog.json`。它单独链接游戏核心，服务端运行时无需读取文件。角色、技能和预设的 `enumId` 分别取自 `RoleId`、`SkillId` 和 `TemplateId`。导出器核对每个键的反查结果和条目总数。该编号仅用于离线目录，联机协议继续使用字符串键。
2. 在 `src_frontend/` 中运行 `node --run catalog:update`，同时刷新[公开目录](../../../docs/game-catalog.json)、[协议词典](../../BACKEND_PROTOCOL.md#catalog)和[规则表](RULES.md#全牌表)。只改中文文案时可以用 `node --run catalog:docs`，直接读取已发布的目录。两条命令都只替换文档里带 `catalog:` 标记的区域。需要手写的交互裁定放在标记之外。
3. 构建前端 Release，分别运行两端测试。给[交互测试](../../tests/custom_template_tests.cpp)增加一次实际生效的场景，覆盖资格、可见范围和特殊结算。角色组合和预设整局测试会自动发现新条目。若复制技能有特例，也要补充复制预期。

提交时一并带上更新的公开目录和文档。详见[前端图鉴维护](../../../src_frontend/DEVELOPMENT.md#右侧工具栏与图鉴)。

### 阶段续接与死亡批次

`PhaseState` 保存外部阶段、当日、当夜和单调窗口号。`WindowState` 保存起点和截止时间。worker 用命令的可信接收时刻校验原窗口，用实际处理时刻确定下一可操作窗口的起点。每次受理、到期或离场后统一检查剩余机会。[窗口时限与超时](RULES.md#窗口时限与超时)

[白天独立决策](rules/day_decisions.cpp)只接收 `ActionRules` 已校验的答复。诱导由原技能扣次，决策只关联受邀席，公开事件中没有发起者字段。追击复用首击持有的技能实例，在死亡技能和判胜之后、交徽和遗言之前开窗。收剑、误中好人或失去技能时关闭追击。普通自爆获救在累计吞徽次数前就改为恢复发言。

[夜间收尾](rules/night.cpp)在协作答复后用已记录的行动席逐一开梦语窗口。梦游保护和处决保留实例编号，实际目标只映射一次。首夜转化在冻结伤害前由[技能归属逻辑](rules/ownership.cpp)落实。阵营变化本身可能触发终局，此时在黎明响应结束后按完整存活名单判胜，不生成虚构的出局记录。团队投刀资格与临时封刀的区分见[能力检查](rules/abilities.cpp)。

`SpeechState` 保存发言顺序和游标。`VoteState` 保存候选、资格、票重和轮次，警选另记曾报名者。`day_.completed_vote` 在投票结算期间持有本轮有效票型。`Continuation` 记录当前死亡批次完成后应开始白天、恢复被打断的发言、进入放逐投票或入夜。各分支中的实际响应顺序见[白天行动窗口](RULES.md#白天行动窗口按玩家响应顺序)。

## 死亡结算与判胜

从 [Game::resolve_deaths](rules/resolution.cpp) 读起。这里每行只决定一件事，例如还有没有死亡技能要问、现在能不能判胜。追查一条具体死讯时，先在 [DeathResolver::confirm](rules/death_resolver.cpp) 看席位和伤害，再到 [DeathBatch::order_deaths](rules/death_responses.cpp) 看它在全局排第几。两处的顺序可能不同。

```mermaid
flowchart TD
    N[夜间技能与到期伤害] --> F[冻结夜末防护并排除无效伤害]
    F --> P[保留独立来源，必要时等待警选或炼金救援]
    P --> D[秘密之身 → 逐击替死 → 同席归并]
    D --> S[submit 检查预防与延期]
    A[白天技能或放逐] --> S
    L[永久离场] --> Q[只读预判更早的致命伤]
    Q --> S
    S -->|伤害成立| C[confirm 每席登记一次，处理继承并展开关系]
    C --> T{还有跟随吗}
    T -->|有| U[队首取一份，夜间复核保护和替死]
    U --> S
    T -->|无| W{是否仍待救援}
    W -->|是| P
    W -->|否| G[处理日终到期，按死亡序号安排响应]
    G --> H{有可用死亡技能吗}
    H -->|有| I[主循环等待使用或放弃]
    I -->|产生伤害| S
    I -->|放弃| H
    H -->|无| V{judge_victory}
    V -->|决胜| E[Game 结局]
    V -->|继续| B[交徽 → 遗言 → 按 Continuation 恢复推进]
```

图中只画了产生实际出局的主线。挡下、免死或延期后继续处理下一份伤害。放逐先保留票型给河豚反击，之后才排空跟随。骑士决斗失败且黎明待救时先结清白天跟随、恢复发言，夜伤留到炼金窗口结束。交徽或遗言中有人永久离场会立即复判，未决胜就保留无关玩家的原窗口和截止时间。

### 一批死亡要记住什么

| 生命周期 | 入口与数据 | 约束 |
| --- | --- | --- |
| 整局 | [Game](game.cpp) 的 `victory_rules_` 与 `next_death_` | `initial_groups` 记录开局实际存在的分组。`next_death_` 分配伤害排序键，允许有空位。 |
| 夜末到黎明 | [freeze_night、prepare_dawn、commit_dawn](rules/dawn.cpp) | 归还借用技能前冻结保护和替死实例。警选预判不扣次。救援只撤销团队刀，正式提交才消耗秘密之身和替死。熊的邻座使用独立的夜末存活记录。 |
| 整个批次 | [DeathBatch](rules/death_batch.hpp) | `begin` 只拍一次判胜快照。`pending` 存未决伤害，`deferred` 存须等更早结论的出局或继承。`death_announced` 可先撤销公开行动资格，最终确认不会重复公告。 |
| 一次计算 | [DeathRules](rules/death_rules.cpp) 的 `DawnPlan`、`DeathPreview` | 保护、转移和预防均只读。离场预判在临时数据上记录已耗实例与延期，既不调用回调，也不发消息。正式执行按被动实际生效结果处理。 |
| 实际出局到批次结束 | [DeathResolver](rules/death_resolver.cpp)、[出局效果](rules/death_effects.cpp) | `records[seat]` 只登记一次。白天出局已确定但死因未决时，先触发命运绑定，靠实例的 `effect_spent` 防止重复跟随。死因确定后才标记 `expanded` 并处理其余关系。`follows` 先进先出。每跳替死消耗一个实例，跟随次数受已成立关系数约束。违反进度约束会留下 `GameFailure`。 |
| 等待各个响应窗口 | [death_responses.cpp](rules/death_responses.cpp) | `confirmed` 有新增死者时才按伤害键稳定排序并分配连续序号。响应通过 `death_of` 读取批次中的最终死因和昼夜。`scheduled` 防止连锁重排旧实例。`finished_elimination` 同时检查待安排、排队中和当前窗口的责任。批次完成或终止后清空。 |

[DeathSource](rules/death_types.hpp) 中的 `reserved_order` 回答“哪一击最先有效”，`cause` 回答“最终算哪一种死因”。替死保留原键，跟随取得新键。`DeathRecord::order` 只数实际死亡，跨批次连续。查判胜请用它，查玩家什么时候知道某人出局则看 `announce` 和事件游标。离场清理与阶段恢复分别见 [departures.cpp](rules/departures.cpp) 和 [resolution.cpp](rules/resolution.cpp)。

离场时先在原名单上预判该席的死亡顺序，再移除指向该席的未决伤害，最后确认离场并检查继承。例如炼金魔女已受秘密之身保护，她离场后，原本会被抵挡的毒伤不能阻止少女在下个窗口使用继承的救援。少女本人若还有更早的未决伤害，仍须等黎明。见 [protected_idol_departure](../../tests/death_rule_tests.cpp)。

### 判胜只重放已确认的死亡

[judge_victory](rules/victory.cpp) 接收 [VictoryRules、VictorySnapshot 和死亡记录](rules/victory.hpp)，复制最多 16 席的数据后顺序重放。可以直接构造输入运行[判胜单测](../../tests/victory_tests.cpp)，无需创建房间或技能实例。

```mermaid
flowchart LR
    A{还有死亡记录吗} -->|有| B[移除一席并处理存活少女的继承]
    B --> C[重数分组]
    C --> D{普通胜利成立吗}
    D -->|否| A
    D -->|是| E[检查咒狐截胜]
    E --> F[按此时的阵营和崇拜链计算个人胜负]
    A -->|无| G[继续对局]
```

正式继承与推演共用 `inherited_allegiance`。只有[正式继承](rules/ownership.cpp)会授予技能、记录所学身份和更新互认。推演遇到首个决胜前缀就返回 `VictoryResult`，后面实际发生的出局和公告仍然保留。批次未决胜才会继续推进到回合上限检查。

### 三条结算链

1. **猎人同时中刀、中毒和魅惑跟随**。首夜团队刀命中猎人，两名女巫分别毒猎人和已魅惑猎人的狼美人。`merge_direct` 保留第一刀的位置，主死因改为毒杀。狼美人出局后，`expand_links` 追加魅惑。`merge_follow` 禁止普通开枪，保留毒杀和首夜直接死亡遗言。若撤去猎人的毒，跟随会把刀杀改成魅惑，遗言也消失。两种情况都只发一份猎人死讯。
2. **觉醒狼美人替死与炼金救援**。甲、乙两名觉醒狼美人分别指定乙、丙替死，丙又与丁绑定。团队刀命中甲，另有戊中毒。蛇救甲时，`rescue` 删除团队刀，甲乙都不花替死次数，丙丁平安。放弃救援时，`redirect` 依次消耗甲乙的实例，丙承接第一刀，戊随后毒发，丁排在直接伤害后跟随。若丙被普通守护挡刀，两次转移仍已发生，丙存活且不会牵连丁。
3. **继承改变屠边，咒狐截胜**。最后一神中毒，仍存活的觉醒孤独少女崇拜该神，场上另有一民、一狼和咒狐。`apply_death` 先让少女继承神职分组，再由 `ordinary_winner` 重数，所以狼方尚未屠边。下一条记录是最后一狼出局，好人达到普通胜利条件。`intercept` 在这一刻查到咒狐仍存活，咒狐获胜。即使同批后面的记录里咒狐也出局，胜方不再改变。

### 扩展结算规则

| 要加的规则 | 从这里改 | 优先验证 |
| --- | --- | --- |
| 新死因 | [DeathCause](game_basics.hpp)、[CAUSES](rules/death_rules.cpp) 和[模板顺序](templates/template_catalog.cpp) | 表逐项对应 `DeathCause::SIZE`。夜间用 `Game::add_damage`，白天用 `DeathResolver::submit`，需要等黎明的伤害用 `reserve`。 |
| 保护、免死、延期或替死 | [DeathRules::protection、dawn_plan、prevention_for](rules/death_rules.cpp) 与 [submit](rules/death_resolver.cpp) | 对比提前离场和真实结算，检查未生效、耗次与中止。 |
| 跟随 | [expand_links](rules/death_effects.cpp)、[merge_follow](rules/death_rules.cpp) | 一条关系只产生一次后续伤害，测试环形绑定和重复命中。 |
| 死亡技能 | [DeathRules::offers](rules/death_rules.cpp)、[响应队列](rules/death_responses.cpp) 与[技能效果](rules/skill_effects.cpp) | 在[技能声明](skills/skill.hpp)中填写 `windows`、`response` 和优先级，复用已选实例。回调返回 `SkillResult`，不递归执行死亡结算。 |
| 阵营或胜利条件 | [分组与继承](rules/victory.hpp)、[普通胜利、截胜和个人结果](rules/victory.cpp) | 更新开局分组来源，构造空缺分组、继承和同批全灭的前缀测试。 |

## C++ 接入

1. 用 `make_definition()` 构造预设，或提供完整的可信 `GameDefinition`。`validate_definition()` 检查游玩人数是否为 4–16 人，并校验角色、阵营、配牌和阶段依赖，包括模仿、赠予、增幅或转爪可能用到的能力。用 `Game::create()` 传入冻结座位、局号、服务端随机种子和单调时间。创建失败返回空指针和具体错误码，房间保留最近一局。
2. 在所属 worker 上调用 `process_command()` 处理强类型命令，调用 `advance_time()` 处理到期窗口。房间通过 `set_availability()` 更新连接可用性，通过 `remove_members()` 批量处理永久离场，通过 `abort()` 终止对局。运行中的回调或分配失败按 `resource_failure` 终止。
3. 局内文本经 `Game::process_chat()` 校验，`ChatResult` 返回错误或临时的 `ChatMessage` 值，其中包含文本、频道和固定容量的收件人 ID 数组。房间适配器核验成员资格，按发送时的受众投递，输出前再核验连接代次。[规则视图](views.hpp)决定要展示的内容，[投影](../GAME_SYNC/projection.hpp)负责编码。网络层只传递已裁剪的值。

决斗或自爆已受理但未生效时，序号已使用，原窗口仍有效。协作回调主动终止对局后，保留终局原因，停止处理后续提议和窗口。客户端应以[私有快照中的行动](../../BACKEND_PROTOCOL.md#actions)为准。

## 回归验证

[构建 Release](../../../docs/README.zh-Hans.md#build) 后，在 `src_backend/` 下运行 `ctest --preset release -L pending_rule` 可单独检查[待定裁定的现行表现](../../tests/adversarial_settlement_tests.cpp)。其他测试分组见[后端开发指南](../../DEVELOPMENT.md#测试)。

### 对照固定种子对局

在 `src_backend/` 下用同一工具链、同一组参数分别运行改动前后的测试程序。下面的示例在每个可操作窗口和最后一次采样时记录命令历史、截止时间、公私快照与新增事件。使用不同文件名保留两次结果，再用 `Get-FileHash` 比较。记录含所有席位的私有信息，只用于本地测试。

```powershell
./build/release/bin/random_match_tests.exe actions --seed 7890 --cases 16 --trace build/actions.jsonl
./build/release/bin/random_match_tests.exe disruptions --seed 7890 --cases 192 --windows 1200
```

可选分组为 `templates`、`actions` 和 `disruptions`。`victory` 与 `draw` 分别统计正常决胜和达到 16 轮上限的平局。默认每局采样至多 160 个可操作窗口，`capped` 表示达到采样上限。需要核对终局时调高 `--windows`，对局本身仍按原有 16 轮上限裁定。
