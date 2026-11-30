# 游戏逻辑模块

规则核心使用 C++20，在所属房间的 worker 上处理对局。房间适配器接收玩家命令并发布结算结果。真人与 LLM 共用接入接口，界面、语音和模型推理由外部程序负责。

玩法见[房间与开局](RULES.md#入座准备与离场)、[模板配牌](RULES.md#配牌)、[全牌表](RULES.md#全牌表)和[全技能表](RULES.md#全技能表)。按玩家可响应顺序查阅[夜间窗口](RULES.md#夜间行动窗口按玩家响应顺序)或[白天窗口](RULES.md#白天行动窗口按玩家响应顺序)。

## 模块与状态所有权

每个 `RoomContext` 内嵌一个 `GameContext`，由后者持有本房间最近一局的 `shared_ptr<Game>`。`GameContext` 保存对所属房间的非拥有引用，禁止复制和移动。请求队列允许多方投递，只有所属房间的 worker 消费请求、修改对局和构造快照。适配器和投影编入 `lycanmasx_runtime`，规则核心编入 `lycanmasx_game_logic`，核心只接收可信身份、时间和强类型命令。

| 维护位置 | 负责的状态和行为 |
| --- | --- |
| [房间适配](game_context.cpp)、[游玩席](room_seats.hpp) | 成员及准备状态、模板选择、权限与 JSON 转换、局号和生命周期。 |
| [单局入口](game.hpp)、[单局状态](game_state.hpp) | 冻结的座位与定义、玩家身份和私有知识、当前阶段及终局结果。 |
| [模板配置](templates/template_config.cpp)、[模板目录](templates/template_catalog.cpp)、[角色定义](roles/role_definition.cpp) | 解析房间配置，组合角色与技能，推导所需窗口并校验完整定义。 |
| [技能注册与回调](skills/skill_registry.hpp)、[技能规则](skills/builtin_skill_rules.hpp)、[技能资格](rules/abilities.cpp) | 注册及冻结效果入口，按持有者、窗口和资源选出可执行实例。 |
| [行动校验](rules/actions.cpp)、[昼夜及投票流程](rules/flow.cpp)、[独立决策](rules/decisions.cpp) | 接收强类型行动，轮转发言与投票，派发协作、救援以及投票前后的答复。 |
| [夜间结算](rules/night.cpp)、[死亡效果](rules/death_effects.cpp)、[批次结算](rules/resolution.cpp) | 锁定夜间意图和伤害，处理跟随、延期、出局响应与胜负。 |
| [聊天值类型](chat.hpp)、[局内发言](chat.cpp)、[房间投递](game_context_chat.cpp)、[公私投影](../GAME_SYNC/projection.hpp) | 核验发言、计算收件人，按受众生成公开或本人可见的事件和快照。 |

房间先校验会话、成员和权限，把正在执行的目标房间 ID、有效权限和只读请求交给 `GameContext::process_request()`。跨房管理员命令也使用目标房间的 ID。每次 tick 先维护成员，再消费本批请求，最后推进时限并发布结算。适配器用 `publish_game_phase()` 以 CAS 同步 `idle` 和 `running`，并发关闭优先。回收时先以 `room_closed` 终止对局，再移除成员。线程机只负责房间调度及回收。

`RoomMemberSeat::seat_id` 为空表示观战。`RoomSeatState::playing_seats` 按座号映射玩家 ID，开局复制为 `Game::seats_`。成员列表在离房时可交换删除，局内始终使用冻结映射。同一 tick 发现的成员失效按座号送入规则核心。[入座与离场规则](RULES.md#入座准备与离场)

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
| `PendingDecision`、`Collaboration` | 决策 ID 与可答复者绑定，时限取当前窗口。单人技能响应期间由 `choice_skill_` 持有实例，多人协作按邀请分别记录答复。 |
| `Protection`、`Link`、`Servant` | 保存已成立的保护、梦游／魅惑／命运关系和夜仆到期夜。`Link` 强持有来源技能，即使临时借用结束也可完成已建立的效果。死亡技能队列持有弱引用，出队时复核资格。 |

`SkillCharge` 表示生效扣次、按目标扣次或延后扣次。借用实例通过弱引用将余额与有效目标历史写回来源实例，玩家自己的选座和报告分别存储。C++ 命令仅给技能类型且匹配多个实例时返回 `ambiguous_skill`。各技能的使用条件见[全技能表](RULES.md#全技能表)。

### 阶段续接与死亡批次

`PhaseState` 保存当日、当夜、单调窗口号和截止时间。worker 用命令的可信接收时刻校验原窗口，用实际处理时刻确定下一可操作窗口的起点。每次受理、到期或离场后统一检查剩余机会。[窗口时限与超时](RULES.md#窗口时限与超时)

`SpeechState` 保存发言顺序和游标。`VoteState` 保存候选、资格、票重和轮次，警选另记曾报名者。`completed_vote_` 在投票结算期间持有本轮有效票型。`Continuation` 记录当前死亡批次完成后应开始白天、恢复被打断的发言、进入放逐投票或入夜。各分支中的实际响应顺序见[白天行动窗口](RULES.md#白天行动窗口按玩家响应顺序)。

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
