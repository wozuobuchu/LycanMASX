# 游戏逻辑模块

已实现全部 27 个内置模板（4 个基础、23 个常见扩展／觉醒／活动模板）的观战、入座、准备、开局、昼夜循环、结算和再次开局。规则核心使用 C++20，在现有房间 worker 上运行，不创建额外线程，不区分人类和 LLM 玩家。

## 可玩模板

| 静态 key | variant | 配牌 | 警长 | 出局亮牌 | 狼人胜利条件 |
| --- | --- | --- | --- | --- | --- |
| `six_player_open` | 6 | 2 狼人、2 平民、预言家、猎人 | 无 | 是 | 好人全部死亡 |
| `standard`（默认） | 12 | 4 狼人、4 平民、预言家、女巫、猎人、白痴 | 有 | 否 | 神职或平民全部死亡 |
| `wolf_king_guard` | 12 | 3 狼人、狼王、4 平民、预言家、女巫、猎人、守卫 | 有 | 否 | 神职或平民全部死亡 |
| `white_wolf_king_guard` | 12 | 3 狼人、白狼王、4 平民、预言家、女巫、猎人、守卫 | 有 | 否 | 神职或平民全部死亡 |

好人均以全部狼人死亡获胜。6 人场采用计划确认的无警长、明牌、屠城配置；12 人配牌沿用设计大纲中的 WPL 配置。23 个扩展模板的完整配牌、角色机制、模仿映射、优先级和来源见 [RULES.md](RULES.md)，均为 12 人预设。自定义模板支持 6–16 人和重复角色，完整提交格式见[房间配置](../GAME_SYNC/PROTOCOL.md#房间配置)。

## 房间与身份

新成员默认观战，总容量仍为 16，观战无独立配额。空闲时可入座、换座、退座、准备或取消准备，座号从 0 开始。换座和退座清除本人准备；模板切换清除所有准备。12→6 保留 0–5 号、其余转为观战；6→12 保留旧座、新座为空。

房主（包括观战房主）或管理员开局，要求所有游玩席已准备且连接有效。局中只允许观战加入，禁止入座、补位和接管。管理员不能冒充参与者行动。房间成员 vector 的顺序不表示座位，`RoomSeatState::playing_seats` 是座位依据；每局复制并冻结映射。

断线宽限内保留身份，未行动按超时处理。有效重连恢复原席位；永久离房、移除或会话失效取消未结算行动，以离场死因出局，不开枪、不留遗言，持有的警徽销毁。同一 tick 扫描发现的失效玩家按座号处理。离房再入只能观战，旧局仍保留原参与者记录。所有参与者成员资格失效则 `no_participants` 终止。结算或强制终止后保留现存成员席位、清除准备；最近结果保留至下一次成功开局。

## 共用基础规则

- 夜间由开局冻结配置产生窗口序列，每段最长 60 秒。控制／授予在子窗末生效，夜间伤害统一结算。无人能行动的步骤直接结算。复制和授予的潜在窗口也预先纳入。6 人仅狼人、预言家两段。
- 有刀权的狼人各投一票，可以弃权或选择队友。普通狼刀窗口内，存活且双向互认的狼人能看到彼此已提交的目标或明确弃权。关窗时，唯一最高票直接成为刀口，无需过半。最高票并列时只在并列者中等概率选一席。零张有效票通常空刀。炼金迷雾生效时，零票从有效雾区中选一席，雾区没有有效目标则空刀。狼美人、觉醒狼美人和恶夜骑士使用团队刀或个人额外刀时都不能选自己，其他有刀权的角色可以自刀。
- 女巫持解药时获得当夜私有刀口（包括空刀），自救资格由房规决定，每晚最多一瓶，两瓶各限一次。守卫可自守或空守，不能连续守同一目标。同守同救按房规结算，普通守护与解药无法抵消毒药。预言家的原生查验可选择尚未查验过的其他存活玩家，结果写入私有知识。
- 首夜死亡暂存，12 人先竞选警长，再公布死亡和处理连锁；待公布死者能竞选，不能发动白天主动技能。报名后按座位循环发言、可退水，报名截止时曾参选者没有警下票权。一人直接当选；无人、全弃票或一次 PK 后仍平票则无警长。
- 警长选择方向且最后发言；无警长随机起点和方向。仅当前发言者能结束发言。放逐票权普通 2 单位、警长 3 单位；允许弃票，平票者 PK，其他合资格者重投一次，再平票或全弃票则无人放逐。
- 白痴首次被放逐自动翻牌免死，仍可发言，失去票权、不能再次成为放逐候选，警徽销毁；其他死因正常出局。
- 猎人和狼王复用开枪，狼刀、放逐、枪击、白狼王带人和巡猎都可触发开枪。夜间出局的觉醒猎人巡猎时会封住目标的死亡技能。毒杀、离场和自身自爆均无开枪机会。每实例至多一次，允许放弃，可形成死亡连锁。
- 自爆限警上、普通白天、PK 发言阶段，不可插入投票、遗言、死亡选择。普通自爆结束当日且有 60 秒遗言；狼王自爆不开枪。白狼王可选择带人，两者无遗言，自身先死、目标后死，再处理目标死亡技能。第一次普通警上自爆将选举推迟至次日报名；第二次销毁警徽；白狼王带人直接销毁未产生的警徽。
- 首夜直接死于夜间伤害或随摄梦人出局的玩家有遗言。白天放逐、枪击、决斗、巡猎和河豚反击的死者也有遗言。魅惑和命运绑定造成的跟随出局无遗言。后续夜间死者无遗言。当前死亡批次已决定胜负时直接结束对局。普通死亡的警长可移交给合资格存活者，否则销毁；超时销毁。
- 6 人实际出局更新公开亮牌标记，12 人普通出局不亮牌，技能要求翻牌时更新标记。同步层将规则触发的亮牌作为公开 `card_revealed` 事件发布。

完成当前效果批次及全部死亡技能连锁之后，才判胜。夜间先算保护与救援，狼刀在毒药前登记；刀毒重叠按毒杀登记，不开枪。每名实际出局玩家只登记一次死亡序号，免死不登记。从批次前人数逐条应用有序死亡记录，最先满足胜利条件的一方获胜，后续死亡不改判。因此最后白狼王带走最后一神时好人先胜；6 人最后好人猎人先被刀、再打死最后狼人时狼人先胜。首夜待公布效果保留原先的结算次序，不让竞选期间的离场越过已结算夜间死亡。

| 窗口 | 6 人场 | 12 人场 |
| --- | --- | --- |
| 每段夜间 | 60 秒 | 60 秒 |
| 投票、死亡技能选择 | 45 秒 | 45 秒 |
| 普通发言、PK、遗言 | 150 秒 | 150 秒 |
| 警长普通发言 | 不适用 | 180 秒 |
| 报名、警徽移交、方向选择 | 不适用 | 45 秒 |
| 普通自爆遗言 | 60 秒 | 60 秒 |

所有模板统一使用 12 人标准场的固定时限，集中配置在 `templates/template_catalog.cpp`；不再按人数区分时长，也没有额外的思考时间参数。人类和 LLM 使用同一套时限；六人明牌预设关闭警长，自定义六人局由房规决定。

时限为最长等待时间。无有效机会直接跳过，操作、明确跳过或答复收齐立即进入下一窗口。警长报名按各席最新表态结算，收齐前可改。临时断线保留未完成的机会至原截止时间，永久离场重新计算。摄梦与少女首夜选择超时随机补全，被封锁时不补；其他技能超时放弃，投票弃权、发言结束、警徽销毁，方向默认顺时针。

## 请求用法

使用既有 `game_request` 包装，JSON 整体不超过 8192 字节。身份、权限和接收时间由会话／房间适配器提供，不接受客户端指定 actor。

```json
{"op":"game_request","data":{"action":"set_template","deck":{"werewolf":2,"villager":2,"seer":1,"hunter":1},"rules":{"victory":"eliminate_faction","sheriff":false,"reveal_eliminated_roles":true,"public_ballots":true,"first_night_attacks":true,"first_night_charm":true,"witch_self_save":"forbidden","guard_and_save":"die"}}}
{"op":"game_request","data":{"action":"sit","seat":0}}
{"op":"game_request","data":{"action":"ready"}}
{"op":"game_request","data":{"action":"start"}}
```

准备期可执行 `set_template`、`sit`、`spectate`、`ready`、`unready`、`start`。除表中附加字段外不接受未知字段。

房内成员在准备期和对局中都可调用 `template_catalog` 和 `get_template`。这两项查询只传动作及可选的预设字段（仅 `get_template` 支持 `preset`）。

玩家的局内行动命令必须携带 `game_id`、`window_id`、`sequence`，使用不带符号或多余前导零的十进制 **字符串** 表示 uint64。序号在本局内对每名玩家严格递增（首条可为 0），只有成功命令更新序号。座号使用 JSON 整数。收到时刻必须在当前窗口的 `[开始, 截止)` 内；即使已入队，已关闭窗口也不会回滚。

```json
{"op":"game_request","data":{"action":"use_skill","game_id":"0","window_id":"1","sequence":"0","skill_instance_id":"17","targets":[2]}}
{"op":"game_request","data":{"action":"vote","game_id":"0","window_id":"8","sequence":"1","target":null}}
```

成功回执附带当前局号与窗口号，动作描述、快照、分页、重连和事件日志见[前端协议](../GAME_SYNC/PROTOCOL.md)。

| 局内 action | 附加字段 | 含义 |
| --- | --- | --- |
| `use_skill` | `skill_instance_id`、`targets`，可选 `selected_skill`、`helpers`、`direction` | 提交主动技能；普通自爆空数组，商人提供 selected_skill，协作毒药提供 helpers |
| `vote` | `target` 座号或 null | 投票／弃票 |
| `end_speech` | 无 | 结束本人当前发言或遗言 |
| `pass` | 无 | 放弃本窗口剩余的可选夜间行动，已提交的技能照常结算 |
| `sheriff_candidacy` | `standing` 布尔值 | 参选／退水 |
| `decision` | `decision_id` 十进制字符串、`choice`、`targets` | 警徽、开枪、协作、救援、重投、河豚、方向 clockwise/counterclockwise，技能或协作 accept/reject；协作不带 targets 内容 |

维护内置技能时，从[技能规则定义](skills/builtin_skill_rules.hpp)进入对应的具名效果。技能静态 key 及被动／主动窗口见 [完整技能表](RULES.md#注册技能优先级)。被动回调只由服务端触发。`skill_instance_id` 在一局内唯一并随本人快照恢复；`source` 说明原生、受赠、复制或借用的来源，仅用于展示。

```json
{"op":"game_request","data":{"action":"use_skill","game_id":"0","window_id":"3","sequence":"1","skill_instance_id":"17","targets":[4],"selected_skill":"inspect_alignment"}}
{"op":"game_request","data":{"action":"use_skill","game_id":"0","window_id":"8","sequence":"2","skill_instance_id":"17","targets":[7]}}
{"op":"game_request","data":{"action":"use_skill","game_id":"0","window_id":"9","sequence":"3","skill_instance_id":"17","targets":[7],"helpers":[2,5]}}
{"op":"game_request","data":{"action":"decision","game_id":"0","window_id":"10","sequence":"1","decision_id":"0","choice":"accept","targets":[]}}
```

这些示例均小于 8192 字节，但只有对应实际资源、来源及窗口才合法。每个实例与机会分别收集；同源药剂仍限制每晚一种，强化以一个目标数组表示最多两个不同目标。协作毒药的 helpers 数量取决于已批准次数，协助者只在随后独立窗口内答复。

回执沿用 `ok/error`，失败返回实际原因，例如 `not_ready`、`seat_occupied`、`spectator_forbidden`、`wrong_game`、`stale_window`、`deadline_passed`、`invalid_target`、`duplicate_action`、`skill_unavailable`、`resource_exhausted`。验证失败不消耗技能；回调异常／失败使本局以 `resource_failure` 终止，当前请求返回 `resource_error`。管理终止沿用已有 `force_abort`，不新增游戏内越权入口。

受理决斗或自爆后，若技能回调返回 `error=none, state_changed=false`，本次请求序号已使用，技能次数保留，当前发言者、窗口和截止时间照常有效。协作毒药结算期间，若反伤回调主动终止对局，服务端保留终局原因，立即停止处理后续提议，也不再开启黎明或警长报名窗口。

## 文本发言

旁观入口与局内入口分开，均使用 `game_request`，由服务端选择收件人和频道。无需提交角色、阵营或收件人，提供这些字段会被拒绝。

| 入口 | 允许发送 | 接收范围 |
| --- | --- | --- |
| `spectator_chat`，空闲期 | 全部当前在线房间成员，包含已入座者 | 全部当前在线成员 |
| `spectator_chat`，游戏中 | 在线观战者及已完成本人出局流程的在线参赛者 | 观战者及已完成本人出局流程的参赛者 |
| `game_chat`，白天／遗言 | 警上、普通发言、PK、遗言窗口的当前发言者 | 全部当前在线成员，包含观战者 |
| `game_chat`，协作讨论 | 同组至少两名存活协助者，命令带该邀请的 `decision_id` | 该组存活协助者的私有流 |
| `game_chat`，夜间 | 夜间行动或协作响应窗口中，至少还有一名互认存活队友的存活狼人 | 与发送者双向互认的存活且在线狼人，包含发送者 |

单向知道狼队身份不等于互认；好人、未互认的隐藏狼和观战者均不能进入夜间阵营区。噩梦首夜恐惧阶段尚未建立互认时，也不能发阵营消息。协作期内，同一决策的受邀者可发送带 decision_id 的 game_chat 私聊。有效重连可按游标补发断线期间属于原资格的聊天。已出局的游玩席不自动转成观战者；仍有遗言时可以在自己的遗言窗口发言。本人所有死亡技能、警徽移交和遗言处理完毕后，可在观战区收发消息。首次开放时收到本局仍保留的最近 64 条，历史截断按私有流的 `truncated` 提示。离房重入后只能使用观战入口，不能恢复局内或阵营发言。

```json
{"op":"game_request","data":{"action":"spectator_chat","text":"大家好"}}
{"op":"game_request","data":{"action":"game_chat","game_id":"0","window_id":"1","sequence":"3","text":"讨论本夜目标"}}
{"op":"game_request","data":{"action":"game_chat","game_id":"0","window_id":"23","sequence":"9","decision_id":"5","text":"这次要同意吗？"}}
```

`spectator_chat` 仅接收 action、text，不携带局号、窗口或序号。`game_chat` 使用当前局号、窗口与可信服务端接收时间，并与技能、投票、结束发言等操作**共用每名玩家的递增 sequence**；校验失败的消息不消耗序号。白天非发言者及投票、报名、死亡技能、警徽、方向、炼金救援等决策窗口不接受局内聊天。发送文本不会结束发言、延长期限或提交／放弃技能；结束轮次仍需单独发送 `end_speech`。

文本必须为合法 UTF-8，不能只包含 ASCII 空白；允许换行和制表符，拒绝其他 ASCII 控制字符。每条解码后的消息最多 500 个 Unicode 码点和 2048 B UTF-8，超限返回 `message_too_large`。

成功回执沿用 `ok/error`。局内聊天在结算后的公私事件批次中携带如下正文，另有该流的 seq。

```json
{"event":"chat","channel":"faction","room_id":"7","sender":"100","seat":0,"game_id":"0","window_id":"1","text":"讨论本夜目标"}
```

频道为 `spectator`、`game`、`faction`。局内消息带 seat、game_id、window_id；进行中的旁观消息只附加 game_id，空闲旁观消息不带对局字段。64 位标识均为十进制字符串，不发送角色或收件人清单。局内消息通过校验后按发送时的受众排队，成功回执表示服务端已接受该消息。若编码或日志追加失败，房间从第一条待写事件继续重试，已接受的命令序号保持有效。闲时聊天实时发送。

## C++ 接入

`SkillCatalog::initialize()` 在 worker 启动前一次性构造、校验并冻结 map，失败阻止运行时启动。角色见 `roles/role_definition.hpp`，技能注册表和完整回调契约见 `skills/skill_registry.hpp`；实例预算和冷却不存入共享定义。

`make_definition()` 构造 27 个内置模板；`validate_definition()` 校验人数、角色／阵营、回调、参数形状、阶段依赖及复制映射。可信 C++ 配置可表达重复角色和已支持规则覆盖，服务端和客户端提交的牌组共用开局校验。`Game::create()` 接收冻结座位、服务端局号、随机 seed 和单调时间；`process_command()` 接收强类型命令；`advance_time()` 推进时限；`set_availability()`、`remove_members()`、`abort()` 处理生命周期。

`Game::process_chat()` 校验局内发言并返回临时文本与收件人值副本，不依赖网络。`GameContext::process_spectator_chat()` 和 `process_game_chat()` 核验当前成员资格。`process_request()` 将局内消息交给事件日志，空闲房间则直接向在线成员发送。

`GameContext` 管理准备期、JSON 解析和上述入口，并通过绑定房间自动用 CAS 发布 idle/running，保持并发关闭优先；阶段同步实现不放在 `GAME_RT`。房间 tick 只负责维护成员、转发本批请求和委派时间推进，回收先 room_closed 终止再移除成员。所有游戏状态只由所属 worker 读写，无新增游戏业务锁。

公开及本人状态由 GAME_SYNC 在房间所属 worker 上构造，网络只读取不可变载荷。

## 验证与未实现范围

```powershell
./src_backend/scripts/build-release.ps1
./src_backend/scripts/test-release.ps1
```

默认套件在规则层逐个启动并推进全部 27 个内置模板，WebSocket 整局覆盖标准场、六人明牌场、动物梦境和云端探查。构建后在 `src_backend/` 下运行 `ctest --preset release-full` 可通过真实客户端验证全部 27 个模板。配置、回调故障与序号回绕在进程内验证。
