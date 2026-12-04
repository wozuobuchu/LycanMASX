# WebSocket 房间与对局协议

客户端连接 `/ws/game`，使用 UTF-8 JSON 文本和 WebSocket Ping/Pong。每条入站和出站消息上限为 8192 B，入站按分片重组后的完整载荷计数。`hello` 公布 `connection_id`、`max_message_bytes`、`max_chat_codepoints` 和 `max_chat_bytes`。所有房间、用户、对局、窗口、决策、私有流 ID、版本和序号字段均用 uint64 的规范十进制字符串，零写作 `"0"`。座号从 0 开始，使用 JSON 整数。

三平台均由官方 Drogon 解析握手。客户端使用标准无正文的 HTTP/1.1 升级，收到 101 后发送游戏消息。原始请求头长度、重复字段和拒绝状态码按官方解析器处理。数据分片之间可以插入 Ping/Pong，控制帧单独处理。8192 字节上限按同一数据消息的所有分片载荷之和计算。

## 从选房到准备

1. 发送 `{"op":"register","display_name":"玩家"}`。保存成功回执中的 `user_id` 与 `token`，二者用于重连。服务端只在注册回执中返回 64 个小写十六进制字符的随机凭据。可选 `admin/bot` 为布尔值，`avatar` 为 0–255 整数；管理员注册与 UID 标志见[身份协议](../../BACKEND_PROTOCOL.md)。注册请求含 token 将返回 `invalid_request`。
2. 发送 `{"op":"list_rooms"}` 获取约每秒刷新的大厅预览。`display_name` 是当前已认证玩家的注册昵称，`capacity` 为公共成员上限 16。`room_ids/member_counts/seated_counts/spectator_counts/player_counts/preset_keys/running/join_states/free_seat_masks` 各列按同一下标取值。`free_seat_masks[i]` 为 0–65535 的 JSON 整数，第 n 位为 1 表示零基游玩席 n 为空。`player_counts[i]` 以外的高位为零。`member_counts` 包含宽限期内的断线成员。内置模板用 `preset_keys` 映射中文名，自定义模板取 null。成员已满为 `full`，未满、空闲且有游玩空座为 `seatable`，其余为 `spectate_only`。选定条目后发送 `{"op":"switch_room","room_id":"0"}`。选房未命中清空旧选择并返回 `room_unavailable`。
3. 发送 `{"op":"join_room"}`，等到带 `room_id` 的成功回执后读取两份快照。新成员先观战。创建者自动入房。每个房间最多 16 名成员，离线保留资格的成员也占名额。
4. 从本人快照的 `actions` 选择动作。房内成员通过 `template_catalog` 读取 50 个角色和 32 个预设的 key、名称。按 `sit.seats` 选择座号，随后发送 `ready`。全部游玩席在线且准备后，房主收到 `start`。正常结束后准备状态清零，成员可以更换席位、模板或再次准备。

```json
{"op":"game_request","data":{"action":"set_template","deck":{"werewolf":2,"villager":2,"seer":1,"hunter":1},"rules":{"victory":"eliminate_faction","sheriff":false,"sheriff_badge_explosion":"single","reveal_eliminated_roles":true,"public_ballots":true,"first_night_attacks":true,"first_night_charm":true,"witch_self_save":"forbidden","guard_and_save":"die"}}}
{"op":"game_request","data":{"action":"sit","seat":0}}
{"op":"game_request","data":{"action":"ready"}}
{"op":"game_request","data":{"action":"start"}}
```

选中后的房间可能已经关闭或满员，`join_room` 分别返回 `room_closed` 或 `room_full`，前端重新拉取目录。运行中的房间仍可加入观战。恢复有效成员资格可进入满房。普通成员在房内调用 `list_rooms` 或 `switch_room` 返回 `already_in_room`，其原成员绑定继续有效。普通成员离房或被踢后重新从目录选房，再发起新的入房申请。

已入座的 ADMIN 开局可附 `locked_role` 锁定本人的身份。可选 `observed_version` 引用选牌时的普通快照；管理员收到 `deck_reset` 通知时丢弃更早的选择。模板重应用及结算均触发，重连补送最近一次。

可信 ADMIN 可以在 A 房选定 B 房，`kick_member/close_room/force_abort` 和 `template_catalog/get_template/set_template/start` 使用 B。聊天、局内动作、快照、同步、离房使用 A。入队时固定目标。创建和重连直接绑定房间句柄。

## 连接与恢复消息样例

每行是一条完整的 JSON 消息。`C` 为客户端，`S` 为服务端。顶层可选 `request_id` 采用规范 uint64 十进制字符串（`"0"` 至 `"18446744073709551615"`）。即时校验与异步执行业务的回执都回显可解析的编号，未知操作也保留合法编号。编号本身非法时返回 `invalid_request` 并省略编号。未传编号的回执和主动事件均省略该字段。客户端可以用编号关联多个在途的同名操作。局内防重使用 `sequence`。

**首次入房。** 示例房间有六个游玩席，座号 1、3 已有人，`53` 表示空座为 0、2、4、5。收到入房成功回执后，应用同版本的公私快照。

```text
S {"event":"hello","connection_id":"1","max_message_bytes":8192,"max_chat_codepoints":500,"max_chat_bytes":2048}
C {"op":"register","display_name":"Alice","request_id":"1"}
S {"op":"register","ok":true,"request_id":"1","user_id":"72057594037927937","token":"a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718","room_pending":false}
C {"op":"list_rooms","request_id":"2"}
S {"op":"list_rooms","ok":true,"request_id":"2","display_name":"Alice","capacity":16,"room_ids":["0"],"member_counts":[3],"seated_counts":[2],"spectator_counts":[1],"player_counts":[6],"preset_keys":["six_player_open"],"running":[false],"join_states":["seatable"],"free_seat_masks":[53]}
C {"op":"switch_room","room_id":"0","request_id":"3"}
S {"op":"switch_room","ok":true,"request_id":"3","room_id":"0"}
C {"op":"join_room","request_id":"4"}
S {"op":"join_room","ok":true,"request_id":"4","user_id":"72057594037927937","room_id":"0"}
```

**刷新后恢复。** 新连接使用保存的完整用户 ID 和原 token。收到 `authenticated` 且 `room_pending:true` 后等待最终回执，绑定期间的冲突请求返回 `busy`。成功后读取两份新快照，按需用已保存的水位同步日志。

```text
S {"event":"hello","connection_id":"2","max_message_bytes":8192,"max_chat_codepoints":500,"max_chat_bytes":2048}
C {"op":"reconnect","user_id":"72057594037927937","token":"a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718","request_id":"5"}
S {"event":"authenticated","user_id":"72057594037927937","room_pending":true}
S {"op":"reconnect","ok":true,"request_id":"5","user_id":"72057594037927937","room_id":"0"}
```

**另一标签页接管。** 两条连接独立收帧。旧标签页收到 `replaced` 后停止自动重连，提示用户当前身份已在另一标签页打开。

```text
S → 新 {"event":"hello","connection_id":"3","max_message_bytes":8192,"max_chat_codepoints":500,"max_chat_bytes":2048}
新 → S {"op":"reconnect","user_id":"72057594037927937","token":"a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718","request_id":"6"}
S → 旧 {"event":"replaced"}
S → 新 {"event":"authenticated","user_id":"72057594037927937","room_pending":true}
S → 新 {"op":"reconnect","ok":true,"request_id":"6","user_id":"72057594037927937","room_id":"0"}
```

**恢复时房间已关闭。** 此例房间在认证后、最终绑定前关闭。保留身份并返回大厅。若认证时原成员资格已经清理，直接收到成功的 `reconnect` 回执，带 `room_pending:false`、`user_id` 和传入的编号，随后同样进入大厅。

```text
S {"event":"hello","connection_id":"4","max_message_bytes":8192,"max_chat_codepoints":500,"max_chat_bytes":2048}
C {"op":"reconnect","user_id":"72057594037927937","token":"a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718","request_id":"7"}
S {"event":"authenticated","user_id":"72057594037927937","room_pending":true}
S {"op":"reconnect","ok":false,"request_id":"7","error":"room_closed"}
C {"op":"list_rooms","request_id":"8"}
S {"op":"list_rooms","ok":true,"request_id":"8","display_name":"Alice","capacity":16,"room_ids":[],"member_counts":[],"seated_counts":[],"spectator_counts":[],"player_counts":[],"preset_keys":[],"running":[],"join_states":[],"free_seat_masks":[]}
```

### 房间配置

房内成员在准备期和对局中均可通过 `game_request.data` 查询角色目录、预设及当前配置。

| action | 附加字段 | 成功结果 |
| --- | --- | --- |
| `template_catalog` | 无 | `catalog.roles[]`、`catalog.presets[]`，每项有 `key` 和 `name` |
| `get_template` | 可选 `preset` 字符串 | `configuration`。指定 key 读取预设，省略读取房间当前配置 |
| `set_template` | 完整 `deck`、`rules` | `configuration`，可复制到另一间房。准备期房主或管理员可写 |

`deck` 是从角色 key 到正整数张数的对象。总数为 4–16，至少一张好人牌和一张狼人牌。上面的六人例子给出了全部必填房规。`victory` 为 `eliminate_faction`（屠城）或 `eliminate_group`（屠边）；`witch_self_save` 为 `forbidden`、`first_night_only` 或 `allowed`；`guard_and_save` 为 `die` 或 `survive`。`sheriff_badge_explosion` 为 `single`（固定单爆）或 `double`（固定双爆）。六人明牌场、10人觉醒孤独少女、咒狐乌鸦、10人骑士白狼王和10人奇迹商人默认固定单爆，其余 27 个预设默认固定双爆。房主可在发牌前修改，编辑配牌张数时保留所选值。其余五项为布尔值。`first_night_attacks` 和 `first_night_charm` 分别控制首夜是否允许普通团队狼刀和魅惑。狼鸦之爪的个人额外刀按自身解封条件判定。出局亮牌、票型和警长分别由 `reveal_eliminated_roles`、`public_ballots`、`sheriff` 控制。

前端取回预设后在本地编辑并整份提交。非法配置回执带 `error:"invalid_template"`、`field` 和 `reason`，例如狼人张数为零会返回 `deck.werewolf` / `invalid_count`，牌组总数越界会返回 `deck` / `expected_4_to_16_players`。完整错误回执的 UTF-8 JSON 超过 8192 字节时，`field` 使用 `$` 表示 `game_request.data` 根对象，`reason` 保留原值。失败和等价提交均保留准备状态。有效变更清除全员准备，超出新人数的席位置为观战。公开房间快照的 `configuration` 随重连恢复，座位与底牌的对应关系只按对局揭示规则公布。

## 应用快照和计时

成员加入、恢复和窗口变化时，服务端在房间结算后调度推送。也可以发送 `{"op":"room_snapshot"}`。请求成功回执的 `after_version` 是请求处理时已经发布的版本，取后续较新的快照。版本和水位按房间和局号分组。每次完整更新包含同一 `version` 的 `room_snapshot` 和 `private_snapshot`，收齐后一起替换本地状态。延迟到达的旧版本应丢弃。普通狼刀窗口的投刀和明确放弃会更新本人及存活互认狼队友的私有快照。其他夜间技能、个人选票及协作答复仅更新提交者。最后一票切窗、公开候选变化、成员变化及终局向全房更新。不同成员收到的版本可以跳号。

普通狼刀窗口中，存活的狼人有至少一名存活且双向互认的队友时，`private_snapshot.current_game.wolf_attack_votes` 列出这些队友本窗已提交的选择，例如 `[{"seat":2,"target":5},{"seat":7,"target":null}]`。座号从 0 开始，`target` 是提交者选择的原始座号，`null` 表示明确放弃。尚未行动的队友没有记录，所有队友都未行动时返回空数组。本人选择见 `submitted`。临时断线保留选择，同窗重连可恢复。投票者永久离房后移除其记录，失去最后一名存活互认队友或切窗后省略该字段。

| 载荷 | 客户端使用的字段 |
| --- | --- |
| 两份快照共有 | `room_id/game_id/version/public_seq/remaining_ms`。信封 `game_id` 指向可同步的对局日志，首次发牌前为 null。有日志时附最近的 `window_id`。无计时窗口时 `remaining_ms` 为 null。 |
| `room_snapshot` | `room_state` 取 `idle/running`。`members[]` 给出当前 `user_id/name/seat/online/ready` 和可选的 `avatar`，观战席为 null。`configuration` 是房间当前配置。`host_id/free_seats` 和预览字段描述当前房间。 |
| `room_snapshot.current_game` | 仅进行中有值。含 `game_id/window_id/phase/day/night/night_step/speaker/sheriff/badge_discarded/candidates/bear_roared` 等局面字段，以及发牌时的 `configuration`。`participants[]` 固定 `seat/user_id/display_name` 和可选的 `avatar`，`alive` 使用已公布的生死状态，已亮牌者附 `role`。 |
| `room_snapshot.last_result` | 首次开局前和进行中为 null。终局即转 idle，`current_game` 为 null。`last_result` 保存终局局面、冻结的名单、配置及 `outcome`，直到下一次成功发牌。换座、成员离房、改板和开局失败时仍可展示。 |
| `private_snapshot` | 顶层 `user_id/seat/actions/chat/room_operations` 描述当前成员和可执行操作。`private_stream_id/private_seq` 用于同步。仍持原资格的参与者从 `current_game` 或终局后的 `last_result` 读取本局座号、局号、`last_sequence`、角色、阵营、技能、知识等。未参加该局的成员两者均为 null。原参赛者在结算后转为观战，仍可读取本人的上局结果。 |
| `calibration` | 版本、局号、窗口、公私水位、`private_stream_id` 及剩余毫秒。用本地单调时钟显示倒计时，约每秒校正一次。只在收到同版本的一对完整快照后推进界面状态版本。 |
| `last_result.outcome` | 正常胜利含 `reason:"victory"`、`winning_factions/winning_players` 和 `cards[]` 的 `seat/user_id/role`。第 16 回合结束仍无胜方时 `round_limit_draw` 附相同底牌和两个空的胜者列表。管理员中止用 `administrator_abort`，其他终止原因见 `reason`。个人胜利按 `winning_players` 判断，正常胜利的私有 `last_result` 另有 `winning_faction`。 |

**准备与管理。** 空闲时公开 `start_requirements` 包含 `satisfied` 和三个零基座号数组 `empty_seats/offline_seats/unready_seats`。同一游玩席可以同时离线、未准备。观战席不计入。`private_snapshot.room_operations[]` 使用 `op` 给出可执行的顶层请求，包括 `leave_room/close_room/kick_member/force_abort`。空闲时房主和管理员可踢人或关房，对局中这两项操作仅向管理员开放。`kick_member.target_ids` 列出可移出的成员，客户端选一个用户 ID 作为顶层 `target_id` 提交。`start` 和 `set_template` 仍从 `actions` 取得并使用 `game_request` 提交。

**发言和投票。** `current_game.speech` 在发言期给出本段 `order`、零基 `index`、`current` 和 `next`。最后一席的 `next` 为 null，遗言使用单席顺序。之后发生退水、离场或技能打断时，以新快照为准。`current_game.vote` 在投票窗口和 PK 发言期间给出 `kind`（`sheriff/exile`）、`round`（普通轮 0、PK 轮 1）及 `candidates`。其他窗口相应面板为 null。本人投票资格和可选项见私有 `actions`。

无操作机会时跳过窗口，最后一个有效操作或明确跳过即结算。协作没有邀请时跳过，各组有效答复收齐即结算。发言由 end_speech 或超时结束。报名未收齐前可重新提交 standing，submitted 记录本席最新表态。临时断线保留机会至原时限，重连使用最新快照。持有可用法老之蛇者在团队锁刀后获得私有 team_attack_target（实际刀口或空刀 null），救援候选另见 rescue_targets。

私有快照的 `submitted[].targets` 保留本窗原选座号。技能的 `previous_targets` 记录上次结算时的原选座号，包括因隐藏条件落空的选择。`used_targets` 记录具有逐目标限次的技能生效时的原选座号。查验报告用原选 `target`、`paired_target` 标识结果，效果按换位或反射后的实际目标结算。

本人的逐座限次、同夜不同座和目标冷却使用原选座号，候选列表与命令校验采用相同规则。直接提交已禁选的座位返回 `invalid_target`。协作毒的实际受邀者明确答复后，原选协助座号从该技能的 `helpers` 候选中移除。协作邀请中的施毒座位记入 `previous_targets`，全员同意并施毒后才计入该座的限次或冷却。借牌历史归属待定，当前再次借到同一原技能会接续借用者自己的记录。

狼巫查验、侍女吞噬、狼王授爪和受赠额外刀按本人可见条件列出候选。合法提交消耗 `sequence` 和本窗行动机会。`ok:true` 表示服务端已接受该行动。关窗时判断实际阵营或与其他玩家秘密选座的冲突。因隐藏条件落空时保留有限资源。

警长报名截止后，一名有效候选人直接当选，零人弃徽。普通轮和 PK 的发言、投票期间，永久离场触发同一裁定。宽限期内的断线保留候选资格。公开裁定使用 `vote_result` 和 `badge_changed`。

`knowledge[]` 按顺序保留本人提交的技能与原选目标、匿名受赠记录、查验结果、药剂窗刀口和协作毒药裁定。每条带 `window_id/day/night`。不同报告的字段见[后端协议](../../BACKEND_PROTOCOL.md)。私有技能以本局唯一的十进制字符串 `skill_instance_id` 区分，`skill/source/remaining` 用于展示，同名技能可有多个来源，无次数上限时 remaining 为 null。阵营 1、2、3 分别为好人、狼人、咒狐。

## 提交当前动作

房间内动作统一用 `{"op":"game_request","data":{...}}`。局内动作从最近应用的快照复制 `game_id/window_id`，添加 `sequence`。本人 `current_game.submitted` 列出当前窗口已提交的本人目标、放弃、投票或协作答复。进入 PK 发言时清空旧投票的本人提交显示，重投窗口以本轮提交为准。本人本局首次命令可用 `"0"`，此后必须大于 `current_game.last_sequence`。每次成功更新序号，验证错误可修正后复用。并行发送同类操作时用顶层 `request_id` 关联回执，省略编号时可逐条等待。返回 `stale_window`、`wrong_game` 或 `deadline_passed` 时重新读取快照。技能提交成功表示服务端已接收，夜间技能依规则顺序结算。

| actions 项 | 客户端提交的参数 |
| --- | --- |
| `sit` | `seat`，零基游玩座位。 |
| `spectate/ready/unready/start/end_speech/pass` | 只需动作及相应信封。pass 放弃夜间窗口中剩余的可选行动，已提交技能继续结算。仅在仍有可选行动且必选行动均已完成时提供。本人 actions 与 submitted 中的 pass 均有 `scope="remaining"`，请求只发送动作及信封。 |
| `sheriff_candidacy` | 从 standing 的布尔选项取一个。 |
| `vote` | target 取 candidates 中座号或 null。 |
| `use_skill` | 复制动作的 `skill_instance_id`，提交 targets 数组。按 min_targets/max_targets 选取 candidates 中的不同座号。商人从 selected_skills 选择 selected_skill，协作毒药从 helpers 选择 helper_count 个协助者，放入 helpers。候选席遵守本人知识范围，隐藏阵营等条件在提交时由规则校验。 |
| `decision` | 复制 decision_id，选择 choices 中的 choice 并提交 targets 数组。reject 一律用 []。接受开枪、警徽指定或炼金救援按 min_targets/max_targets 选座。炼金窗的 rescue_targets 与当前决策 candidates 相同，已救或离场的目标会移除。夜间女巫药剂窗的同名字段记录开窗时获知的刀口。巡猎和发言方向使用 clockwise 或 counterclockwise。协作答复、重投、河豚反击用 accept/reject 和 []。协作毒药的施术者或目标永久离场时，对应邀请从 actions 移除，同窗提交该旧 ID 返回 wrong_phase。 |
| `game_chat` | 协作讨论附动作中给出的 decision_id 和 text，其他聊天只附 text。服务端按邀请或发言资格路由。 |
| `spectator_chat` | action 与 text。空闲时全房实时收发，局中观战成员可收发。出局玩家完成本人死亡技能、警徽移交和遗言后也可收发，快照会提供同一动作。 |

```json
{"op":"game_request","data":{"action":"decision","game_id":"0","window_id":"8","sequence":"3","decision_id":"1","choice":"accept","targets":[2]}}
{"op":"game_request","data":{"action":"end_speech","game_id":"0","window_id":"9","sequence":"4"}}
```

`chat` 中的键有 `spectator/game/faction/collaboration`，值 `read` 表示可读，`write` 表示可读写，缺失表示当前无权限。每条 text 经 JSON 解码后最多 **500 个 Unicode 码点且不超过 2048 B UTF-8**。允许换行、回车和制表符，内容须含非空白字符。一次发言可以连续发送多条。超限整条拒绝，不写日志或占用 sequence。成功、失败和重连均沿用原发言截止时间，主动结束用 end_speech，超时由服务端结束，规则中断仍可提前切窗。

## 事件、分页与恢复

公开事件流和本人私有事件流各自使用可回绕的 uint64 序号。把 `seq` 按十进制大整数处理，下一条为 `(seq + 1) mod 2^64`。命令 sequence 独立于日志。每局在房间 worker 上按发生顺序保留最近 1024 个原始事件，同一条私聊只存一份正文。下一局成功发牌时重置。每次取得新成员资格都创建新的 `private_stream_id`，同一房间内唯一。宽限期重连和连接替换沿用原 ID。首次发牌前没有对局日志，直接读取快照。有局号后首次同步使用快照中的私有流 ID，恢复本地历史时提交与所存私有水位配对的 ID。

```json
{"op":"sync_events","data":{"game_id":"0","public_seq":"25","private_stream_id":"7","private_seq":"4"}}
```

日常推送的 `event_batch` 以及主动补发的 `sync_batch` 带 `stream`（public/private）、`events[]`、`water` 和 `truncated`。私有批次附 `private_stream_id`。每个事件有该流自己的 seq。空闲房间的成员变更向在线成员直接推送，上一局日志保留至下一次开局。局内成员变更、窗口开启、规则触发的公开翻牌、公开死亡、有效票型和终局进入公开日志，初始底牌、本人技能选择和私有报告、狼聊、协作讨论和观战聊天进入有权成员的私有日志。出局玩家首次获得观战区收发权限时，私有流按原时间顺序补入本局仍保留的最近 64 条观战消息并赋予新的私有 seq。历史缺失由 truncated 标明，离线期间同样适用。公开发言进入公开日志。逐席票型包含票重。pending 为未提交，cast 为已投，abstained 表示主动弃权或因投票人、所投目标永久离场而失效。闲时聊天使用独立实时 chat 消息。

| 事件名 | 可见范围及日志字段 |
| --- | --- |
| `member_joined`、`member_left`、`member_kicked`、`host_changed` | 全房可见。user_id 是变更成员或新房主，room_id 标识房间。 |
| `window_opened` | window_id、phase、day、night、speaker。speaker 仅在发言窗口有座号。 |
| `death`、`card_revealed` | death 仅含已公开死亡的 seat。公开翻牌事件另含 role。 |
| `ballots` | window_id、kind（sheriff 或 exile）、round、votes。各票含 seat、target、submission、weight，weight 是计票权重单位。 |
| `public_skill_used` | `window_id/skill/actor/targets`。`duel/self_destruct_attack/shoot/awakened_shoot` 附公开指定的目标席；`self_destruct/patrol/restart_vote/retaliate_against_voters/exile_immunity/awakened_exile_immunity` 的 targets 为空。白猫公开翻牌发动缓死时播报 `delay_elimination`，targets 也为空。例如骑士决斗公开发动席和被挑战席，骑士主动亮牌；关闭出局翻牌时，决斗本身只公开被挑战席的座号。客户端依 `card_revealed` 更新底牌，依 `death` 更新出局状态。 |
| `vote_result` | `window_id/kind/round/result/seats`。`elected/exile_selected` 含被选中一席，`pk` 含 PK 席位，`no_sheriff/no_exile` 为空数组。放逐对象仍可触发免死。暗票只公布裁定。王子作废原投票时只播报发动重投；直接当选也有裁定。 |
| `badge_changed` | `window_id/previous/holder/reason`。席位可为 null。原因包括 `elected/transferred/discarded/timeout/departure/lost_vote_right/unclaimed/election_cancelled`。初次选举确定弃徽时，新旧持有人均可为 null。 |
| `game_ended` | 与公开 `last_result.outcome` 相同。 |
| `card_dealt`、`knowledge` | 仅本人可读。前者含 role，后者使用本人快照 knowledge 条目的字段。 |
| `chat` | channel、sender、text、room_id，按上下文附 seat、game_id、window_id。协作聊天还附 decision_id。协作、狼聊与观战聊天使用各自成员的私有流。 |

重连发送 `{"op":"reconnect","user_id":"...","token":"..."}`。等原房间恢复绑定，使用已保存的局号及两条流的最后水位请求同步。每流最多 64 条。两条游标分别验证，任一流截断时查看该流的 truncated。局号不匹配、游标超出日志水位、超过 64 条或有记录被覆盖时，返回仍可见的最近一窗及截断标志。同局但 `private_stream_id` 不匹配时，仅将私有流标记为截断，并从当前资格可见的最近记录恢复。请求缺少四个字段中的任意一个、含多余字段，或局号、流 ID 及游标不符合无符号 64 位十进制字符串格式时返回 `invalid_request`。每个成员的当前连接代次可排队 8 个同步请求，队满返回 `busy`。前一组送完后按接收顺序处理下一个游标，依次发送同版本的公开补发、私有补发、公开快照及私有快照。离房或连接被替换会取消旧代次尚未发送的结果。公开事件按 `room_id/game_id/stream/seq` 去重，私有事件的键另加 `private_stream_id`。去重后只补日志与聊天，用快照恢复牌面和可操作项。流重置也会置 truncated，即使新流全部记录均已返回。客户端先判断流是否切换，再决定是否提示历史缺失。

#### 协作窗口重连示例

假设第 `10` 窗内，同一玩家收到邀请 `4` 和 `5`，在断线前已拒绝邀请 `4`。重连同步后，如果快照仍是第 `10` 窗，`submitted` 会列出邀请 `4` 的拒绝记录，`actions` 中只剩邀请 `5` 的待答决策。玩家按该窗剩余时间发送：

```json
{"op":"game_request","data":{"action":"decision","game_id":"0","window_id":"10","sequence":"7","decision_id":"5","choice":"accept","targets":[]}}
```

若这份答复补齐了所有邀请，服务端立即推送下一可操作窗口或终局。若重连时窗口已切换，客户端直接显示新快照中的操作。

#### 分页补发

超过单帧限额的逻辑消息拆为 `event:"page"`，含 `kind/room_id/game_id/version/index/last/fragment`；流消息另有 stream，私有批次和私有快照的每一页还附 `private_stream_id`。对同一组从 index 0 顺序收集已解码的 fragment 字符串，收到 last 后拼接并解析一次 JSON。解析出的原始消息包含同一次取样的版本和水位。切换局号、连接代次、私有流或应用更新的完整快照时，丢弃尚未完成的旧组。服务端在取样时固定版本、两条水位、受众和知识列表末尾。每个连接按顺序推进一组，回执与后续版本在组边界发送。应用层待发预算为每连接 512 KiB，与 64 条邮箱容量及 TCP 高水位独立生效。长组共用一帧推进空间，可跨轮完成。持续积压超限只断开对应连接，可重新认证并走上述恢复流程。

放逐首轮或 PK 的公开 `crow_votes_added` 事件只包含该轮加票目标与普通票张数，例如 `{"event":"crow_votes_added","window_id":"26","round":0,"target":3,"extra_votes":2}`。普通玩家投票和警长票权沿用 `ballots`。
