# LycanMASX 后端通信协议

这里约定客户端与服务端交换的消息。玩法裁定见[游戏规则](src/GAME_LOGIC/RULES.md)，服务端处理流程见[引擎阅读指南](src/GAME_LOGIC/ENGINE.md)。浏览器通过 `/ws/game` 接入游戏。线上的字段名、命令和枚举使用英文，表内中文可直接作为界面文案。握手中没有协议版本字段。

| 开发任务 | 查阅位置 |
| --- | --- |
| 建立连接、注册、处理刷新和异地登录 | [接入与身份](#connect) |
| 大厅、建房、选房、退房和管理 | [顶层命令与权限](#operations)、[大厅目录](#directory) |
| 选板、入座、准备和开局 | [房内动作](#actions)、[牌组与房规](#configuration) |
| 渲染座位、倒计时、技能、投票、聊天和结算 | [快照字段](#snapshots)、[阶段与交互](#phases) |
| 收推送、还原分页、重连补历史 | [事件与恢复](#events) |
| 表单校验、错误提示、角色和技能文案 | [错误字典](#errors)、[游戏词典](#catalog) |

<a id="connect"></a>

## 接入与身份

本地联调可从 `src_backend/` 运行已编译的 `./build/release/bin/LycanMASX`（Windows 用 `./build/release/bin/LycanMASX.exe`）。浏览器用 `new WebSocket("ws://127.0.0.1:28471/ws/game")` 连接。路径精确匹配，省略查询参数、子协议和请求正文。使用 HTTPS 的网页应连接部署方提供的 `wss://…/ws/game` 入口。浏览器负责 HTTP 升级和 WebSocket 控制帧。前端应用在 `message` 事件中读 UTF-8 JSON 文本，每次 `send` 发送一个对象序列化后的字符串。

| 线上的表示 | 范围与前端用法 |
| --- | --- |
| `ID`（下文类型简写） | JSON **字符串**，范围 `"0"` 至 `"18446744073709551615"`。只允许 ASCII 十进制数字。除零外无前导零。用户、连接、房间、对局、窗口、决策、技能实例、私有流、请求编号、版本和水位均遵守此格式。存储和发包保留字符串，运算用 `BigInt`，转回字符串再序列化。房间和对局编号 `"0"` 均有效。 |
| `Seat` | JSON 整数，协议范围 0–15，当前棋盘范围 0 至 `player_count - 1`。可给用户显示“1 号位”，发送时仍用 0。检查可空座位要用 `seat !== null`。 |
| 数组、布尔值、空值 | 发送 JSON 数组、`true/false`、`null` 原值。表中“可选”表示可以省略。只有明确列出 `null` 的字段接受空值。展示字段与提交字段见各命令表，多送未列出的请求字段会导致校验失败。 |
| 大小 | 双向每条 WebSocket 数据消息最多 **8192 字节**，以 UTF-8 编码后的完整 JSON 计算，包括 JSON 引号和转义。WebSocket 分片仍按重组后的大小计算。超限入站可能直接关闭连接。服务端对较大的快照和事件批次使用应用层分页。 |

**请求与回执。** 所有请求含 `op`，都可带顶层 `request_id: ID`。成功回执含 `{"op":"…","ok":true}`，失败含 `{"ok":false,"error":"…"}`。可识别的操作会回显 `op`，合法编号在成功和失败回执中都会回显。未知操作可只有 `ok/error/request_id`。非法编号、无法解析的 JSON 等可能没有可关联的编号。主动推送按 `event` 分派。用每条连接自己的编号表匹配在途请求。`request_id` 只关联回执，重复编号没有去重效果。输出丢失时，已提交的操作仍可能生效。

**首次进入。** 下面依次是服务端的欢迎消息、客户端发出的注册请求和成功回执。后续示例中的 ID 应替换为当前连接实际收到的值。

```json
{"event":"hello","connection_id":"1","max_message_bytes":8192,"max_chat_codepoints":500,"max_chat_bytes":2048}
```

```json
{"op":"register","display_name":"小林","request_id":"1"}
```

```json
{"op":"register","ok":true,"request_id":"1","user_id":"72057594037927938","token":"a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718","room_pending":false}
```

成功后保存同一回执中的完整 `user_id` 和 `token`。服务端为每次注册生成 32 个随机字节，编码成 64 个小写十六进制字符，仅在注册成功时返回。重连样例中的两项凭据都应替换为本人的值。显示名为 **1–16 个解码后的 UTF-8 字节**，允许重复，保留空格和原 Unicode 编码。注册可附 `admin`、`bot`（布尔值，默认 false）和 `avatar`（0–255 的 JSON 整数）。省略头像时由客户端按 UID 选取。服务端签发的 UID 第 56、57、58 位分别表示临时身份、Bot、管理员；权限由会话服务授予。成员快照、冻结参赛名单和各频道聊天消息携带注册时选定的 `avatar`，前端公开头像编号为 0–29，省略时按 UID 从全部普通头像中选取。240–246 依次分配给 GPT、Claude、DeepSeek、Gemini、Qwen、Mistral 和小米 MiMo，勾选「注册为 Bot」后可选用模型头像，取消勾选会保留已选编号。客户端按注册字段 `avatar` 显示头像，Bot 身份由 UID 标志表示。未分配编号显示猫头鹰。

申请管理员要求 TCP 对端为 IPv4/IPv6 回环（含映射地址），可通过 `ssh -L` 转发到游戏服务的回环地址。有 Origin 时须为本机 HTTP(S) 前端，端口可以不同。带 `Forwarded`、`X-Forwarded-*`、`X-Forwarded`、`X-Real-IP` 或 `Via` 标记会被拒绝。同机反向代理须始终设置转发标记。注册成功后，其他设备可用现有凭据重连。

**连接状态。** 握手后默认 30 秒内完成认证。服务端每 10 秒发送 Ping，浏览器自动回应。原生客户端应按控制帧原载荷回复 Pong。无有效响应达 30 秒标记心跳超时，状态约每 256 毫秒检查一次。首次发现断线或超时起有 60 秒恢复宽限。期间保留身份、成员资格、座位、准备标志与房主。离线的游玩席会阻止开局，局内计时照常推进。断开 WebSocket 表示暂离，主动 `logout` 会立即撤销身份。服务重启也会使内存中的身份与房间失效。

| 新连接上看到的消息 | 前端接下来做什么 |
| --- | --- |
| 没有保存的身份，收到 `hello` | 发送 `register`。成功回执含 `user_id, token, room_pending:false`，进入大厅。 |
| 有保存的身份，收到 `hello` | 发送 `{"op":"reconnect","user_id":"72057594037927938","token":"a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718","request_id":"2"}`。不要在此连接先注册。 |
| `authenticated`，含 `user_id, room_pending:true` | 身份有效，仍在恢复房间。等待原 `reconnect` 最终回执。期间冲突操作可能返回 `busy`。 |
| `reconnect` 成功，含 `room_id, user_id` | 恢复房间。接收同版本双快照，用旧游标按需补历史。成功且只有 `user_id, room_pending:false` 则进大厅。 |
| 已收到 `authenticated`，最终回执 `room_closed` | 保留身份，清除房间绑定并拉取大厅目录。 |
| `invalid_credentials` | 该 ID 和 token 无法恢复。让用户重新登记，清掉旧身份对应的房间、私有快照和历史游标。 |
| 旧连接收到 `replaced` | 另一连接接管同一身份。停止此标签页的自动重连，提示“账号已在另一连接打开”。 |
| `session_expired` 或成功 `logout` | 丢弃凭据和成员状态。服务端将关闭连接。普通断网可能没有终止事件，可先尝试重连。 |

<details>
<summary>另一个标签页接管身份时，原房间恰好关闭</summary>

新连接使用原凭据。下面省略 `hello` 与新连接发出的 `reconnect` 请求，只列出服务端通知和回执。

```text
旧连接  {"event":"replaced"}
新连接  {"event":"authenticated","user_id":"72057594037927938","room_pending":true}
新连接  {"op":"reconnect","ok":false,"request_id":"2","error":"room_closed"}
```

旧连接停止重连。新连接可以直接发 `list_rooms`。如果认证前原成员资格就已清理，新连接会直接收到带 `room_pending:false` 的成功回执。

</details>

<a id="operations"></a>

## 顶层命令与权限

NONE 表示未认证。USER 为已认证身份。HOST 为当前房间房主。ADMIN 为服务端预先授予权限的可信身份。座位、是否参赛、当前行动资格与管理权限分别判断。观战房主可以开局，管理员也只能以本人身份进行游戏。成员应读取本人快照的 `room_operations` 和 `actions` 决定显示哪些按钮。

表中只列 `op/request_id` 之外的顶层参数。成功结果列省略共用回执字段。“普通回执”表示成功仅需检查 `ok`。

| `op` | 界面文字 | 谁可以用、何时用 | 参数 | 成功结果与下一步 |
| --- | --- | --- | --- | --- |
| `register` | 注册身份 | 未认证连接 | `display_name` 字符串，1–16 B，可选 `admin/bot/avatar` | `user_id, token, room_pending:false`。保存凭据。 |
| `reconnect` | 恢复身份 | 未认证的新连接 | `user_id: ID, token: string` | 见[连接状态](#connect)。恢复旧房间和返回大厅是两种正常结果。 |
| `logout` | 注销身份 | USER 及以上，含房内 | 无 | 普通回执后关闭连接。成员和凭据失效。 |
| `list_rooms` | 刷新房间列表 | 大厅 USER，或 ADMIN | 无 | 返回按下标对齐的目录列，见下一节。 |
| `switch_room` | 选定房间 | 大厅 USER，或 ADMIN | `room_id: ID` | 返回 `room_id`。仅选择目标。进入目录查找后未命中返回 `room_unavailable` 并清除旧选择。前置校验失败时保留旧选择。 |
| `create_room` | 创建并进入房间 | 已认证且当前没有成员资格 | 无 | 成功返回 `room_id, user_id` 并自动入房。创建时不需要再发 `join_room`。 |
| `join_room` | 进入选定房间 | 已认证且已选定目标。已有同房有效绑定可恢复 | 无 | 返回 `room_id, user_id`，随后接收双快照。新成员先观战。 |
| `leave_room` | 离开当前房间 | 当前房间成员，含 ADMIN | 无 | 普通回执。本人也会收到 `member_left`。保留身份，可重新选房。 |
| `room_snapshot` | 刷新牌面 | 当前成员 | 无 | 返回 `after_version: ID`，等待同房内版本更新的一对快照。 |
| `sync_events` | 补取事件 | 当前成员 | `data` 含 `game_id, public_seq, private_stream_id, private_seq`，四项均为 ID | 返回 `after_version`。随后依序发送两批日志和两份快照。 |
| `game_request` | 提交房内动作 | 当前成员，或下述选定目标的 ADMIN | `data: object`，必填 `action` | 成功带 `room_id`。房间已有对局记录时同时带当时的 `game_id, window_id`。查询与改板另有结果。 |
| `kick_member` | 移出成员 | 空闲时 HOST 或 ADMIN，局中仅 ADMIN | `target_id: ID` | 普通回执。目标收到 `member_kicked`，自踢按 `member_left` 处理。局中移出游玩席按永久离场结算。 |
| `force_abort` | 中止本局 | ADMIN | 无 | 普通回执。运行中的房间转空闲，清除准备，保留成员、席位和中止结果。在空闲房调用幂等成功。 |
| `close_room` | 关闭房间 | 空闲时 HOST 或 ADMIN，局中仅 ADMIN | 无 | 普通回执表示已请求关闭，成员随后收到 `room_closed` 并返回大厅。 |

普通房主在局中发送 `kick_member` 或 `close_room` 会收到 `room_running`。对局结束回到空闲房间后，房主恢复这两项权限。

旧客户端应将 `force_kick` 改为 `kick_member`，继续使用原有的 `target_id`。服务端对旧操作名返回 `invalid_request`。

管理员在大厅点击「关房」，同一连接依次发送一次 `switch_room` 和 `close_room`。目录照常刷新，丢回执或重连时均不重发。

**管理目标。** 普通成员在房内请求目录或选房会收到 `already_in_room`。ADMIN 可同时是 A 房成员并选定 B 房。`kick_member/force_abort/close_room` 及 `game_request` 的 `template_catalog/get_template/set_template/start` 作用于选定的 B 房。游戏行动、聊天、双快照、补发、离房使用绑定的 A 房。成功入房或恢复时 ADMIN 的选定目标会指向绑定房。踢人可以指向房间内任何成员，包括本人。提交 `target_id` 要用用户 ID。成员变动后由服务端重新选主，以新快照的 `host_id` 为准。

<a id="directory"></a>

## 大厅目录

一次选房的请求顺序是 `list_rooms → switch_room → join_room`，每步等待成功回执。目录约每秒刷新。当前默认最多 64 间房，每间总容量 16 人，观战者及保留资格的离线成员都占一个名额。房间在选定后仍可能满员或关闭，这时重新拉目录。同房的有效成员恢复可以进入满房。最后一名成员离开后房间会关闭。一直无人成功加入的空房默认 120 秒后回收。

| `list_rooms` 字段 | 类型与含义 |
| --- | --- |
| `display_name` | 字符串，当前已认证玩家的注册昵称。空目录也返回。 |
| `capacity` | 整数，单房总人数上限。房间数据按等长数组返回，空目录各列均为 `[]`。 |
| `room_ids[i]` | ID，列表行的稳定标识。刷新后按 ID 重新匹配。 |
| `member_counts[i], seated_counts[i], spectator_counts[i]` | 整数，成员、已入座、观战人数。观战人数等于成员数减已入座数。 |
| `player_counts[i], free_seat_masks[i]` | 整数，模板游玩席总数、16 位空席掩码。第 n 位为 1 表示座位 n 为空。例：6 席的掩码 53 表示 0、2、4、5 可用。 |
| `preset_keys[i]` | 内置板返回预设 key，前端按[本地预设词典](../src_frontend/src/data/catalog-text.ts)显示中文名。自定义板返回 `null`，显示“自定义板”。 |
| `running[i], join_states[i]` | 是否运行。`full` 已满，`seatable` 空闲且有游玩空席，`spectate_only` 可观战。运行中加入只能观战。 |

例如，以下是另一名已认证用户在大厅选择首个房间时的完整收发顺序，每两行依次为请求和回执。收到最后一行才进入房间并等待快照。

```jsonl
{"op":"list_rooms","request_id":"1"}
{"op":"list_rooms","ok":true,"request_id":"1","display_name":"玩家","capacity":16,"room_ids":["0"],"member_counts":[1],"seated_counts":[0],"spectator_counts":[1],"player_counts":[6],"preset_keys":["six_player_open"],"running":[false],"join_states":["seatable"],"free_seat_masks":[63]}
{"op":"switch_room","room_id":"0","request_id":"2"}
{"op":"switch_room","ok":true,"request_id":"2","room_id":"0"}
{"op":"join_room","request_id":"3"}
{"op":"join_room","ok":true,"request_id":"3","user_id":"72057594037927939","room_id":"0"}
```

### 从大厅走到第一次操作

同一客户端按下列顺序等回执。加入已有房间的顺序是 `list_rooms → switch_room → join_room`。下面各行都是独立的 JSON 消息。

```jsonl
{"op":"create_room","request_id":"3"}
{"op":"game_request","request_id":"4","data":{"action":"get_template","preset":"six_player_open"}}
```

1. 房主把返回的 `configuration.deck/rules` 放入 `set_template`（完整样例在“牌组与房规”）。房主与其他玩家均先是观战者。其他玩家各用自己的连接及身份选房、入房。
2. 六个玩家各从本人 `sit.seats` 中选择一个可用座号，等待入座成功再准备。以下为 0 号玩家的两次请求。

```jsonl
{"op":"game_request","request_id":"5","data":{"action":"sit","seat":0}}
{"op":"game_request","request_id":"6","data":{"action":"ready"}}
```

3. 房主看到 `start_requirements.satisfied:true` 且本人 `actions` 含 `start` 后，发送 `{"op":"game_request","request_id":"7","data":{"action":"start"}}`。收齐新局快照，分别显示公开棋盘和本人的底牌。六人场首个狼刀窗中，猎人可以看到倒计时，actions 可能为空。狼人用自己的 `use_skill` 描述取实例和候选提交。之后重复“应用双快照 → 显示私有 actions → 只发送选定参数”直至 idle 和 last_result 出现。
4. 要在同一房间再开一局，重新准备。仅退出房间用 `leave_room`。注销身份用 `logout`。

管理员点牌只在自己的标签页中选择。锁牌开局示例：

```json
{"op":"game_request","data":{"action":"start","locked_role":"seer","observed_version":"42"}}
```

服务端从请求会话确定发起人，牌组缺少该身份返回 `role_not_in_deck`，未入座返回 `spectator_forbidden`，普通房主或成员尝试锁牌返回 `forbidden`。提供的快照版本早于最近一次应用配牌或结算时返回 `stale_configuration`。这些失败保留座位和准备状态。每次成功应用配牌（包括相同配置）以及对局结算后，服务端向房内管理员发送 `{"event":"deck_reset","room_id":"0","version":"43"}`，重连时补送最近一次。这里的 `version` 是对应的房间快照序号。锁定的是早于该序号的牌时应清除选择。

<a id="actions"></a>

## 房内动作

每个动作发成 `{"op":"game_request","request_id":"…","data":{…}}`。下表描述的是 `data`。所有行都必填 `action`。标为 **局内** 的行还必填三个 ID 串 `game_id, window_id, sequence`。取当前已配对快照的局号和窗口号。本局本人首条序号可以为 `"0"`，此后必须严格大于本人 `current_game.last_sequence`。聊天也占用同一序列。输入校验失败后，修正请求可以复用该序号。服务端以接收时刻和仍有效的窗口裁定，时间区间为左闭右开。

| `action` | 中文按钮或用途 | 权限与时机 | 除通用字段外应提交什么 |
| --- | --- | --- | --- |
| `template_catalog` | 角色及预设目录 | 成员，或管理目标的 ADMIN，任何房间阶段 | 无。回执的 `catalog.roles` 和 `catalog.presets` 分别为角色 key 和预设 key 的字符串数组。[配牌示例](#configuration) |
| `get_template` | 查看房规／载入预设 | 同上 | 可选 `preset: string`。省略读当前配置，指定 key 读内置预设。回执含 `configuration`。 |
| `set_template` | 应用整份房规 | 空闲时 HOST 或 ADMIN | 必填 `deck, rules`，见下节。成功回显 `configuration`。 |
| `sit` | 入座／换座 | 空闲时成员 | `seat: Seat` 从动作的 `seats[]` 里选。选自己当前座位幂等。换座清本人准备。 |
| `spectate` | 退座观战 | 空闲时成员 | 无。释放座位并清本人准备，无需离房。 |
| `ready` | 准备 | 空闲、在线、已入座成员 | 无。准备标志设为 true。 |
| `unready` | 取消准备 | 空闲、在线、已入座成员 | 无。 |
| `start` | 开始发牌 | 空闲时 HOST 或 ADMIN。所有游玩席均有人、在线且已准备 | 默认随机发牌，房主可在观战席操作。目标房间内已入座的 ADMIN 可传 `locked_role`（身份 key），为本人保留一张该身份牌。可附点牌时已有的快照 `observed_version`（ID 串）检查期间是否重新应用配牌或结算。 |
| `spectator_chat` | 房间聊天／观战聊天 | 空闲时在线成员。局中在线观战者及已完成本人出局流程的在线参赛者 | `text: string`。消息受众见下文。 |
| `use_skill` | 使用技能 **局内** | 私有 `actions` 中获准的参赛者 | 必填 `skill_instance_id: ID, targets: Seat[]`。依动作可附 `selected_skill: string, helpers: Seat[]`。解析器也接受 `direction` 的两个方向值。当前巡猎从 `decision.choice` 提交。 |
| `pass` | 放弃本窗剩余行动 **局内** | 夜间有可选机会且当前必选行动已完成者 | 无。展示用 `scope:"remaining"` 留在本地。已经提交的技能继续结算。 |
| `vote` | 投票／弃权 **局内** | 当前有票权且尚未提交者 | 必填 `target: Seat 或 null`，从动作 `candidates` 选。显式 `null` 是弃权，省略 target 会失败。 |
| `sheriff_candidacy` | 上警／退水 **局内** | 有资格者。报名窗或允许退水的警上／警长 PK 发言窗 | 必填 `standing: boolean`，从动作给的值中选。true 参选，false 退出。 |
| `end_speech` | 结束本人发言／遗言 **局内** | 当前发言席 | 无。立即交回发言权。 |
| `decision` | 响应裁定 **局内** | 收到本人待答决策者 | 必填 `decision_id: ID, choice: string, targets: Seat[]`。同窗可能有多项，逐个按 ID 提交。见下表。 |
| `game_chat` | 发言／私聊 **局内** | 当前发言者、具备狼聊资格者、同组协助者 | 协作私聊发送 `text, decision_id`，其他聊天发送 `text`。频道由服务端选定。发文字不结束发言，不延长时限。 |

### 把动作描述转换为请求

`private_snapshot.actions` 位于快照**顶层**。它列出本人可执行的房内操作及可选值。`template_catalog/get_template` 是成员可直接发起的查询。管理员的跨房管理还须注意当前选定目标。顶层管理按钮另取 `room_operations`。

| 按钮描述中的字段 | 构造请求 |
| --- | --- |
| `use_skill.skill, source, skill_instance_id` | 用 key 显示技能名，用来源区分同名实例。实例 ID 在本局唯一，重连后稳定，只能使用本人持有的实例。提交 `skill_instance_id`，不发 `skill/source`。 |
| `min_targets, max_targets, candidates` | 在候选座号中选取满足数量范围的不同座位。零目标技能也发 `targets:[]`。仅提交选中的目标。 |
| `selected_skills` | 商人赠技能：从 `inspect_alignment/poison/protect` 中按返回列表选一项，提交单数 `selected_skill`。 |
| `helper_count, helpers` | 协作毒药从候选中选足指定数量的不同座号，发 `helpers`。实际收到邀请的人在独立窗口答复。明确同意或拒绝后，提议者原选的协助座号从后续候选中移除。 |
| `decision.choices, decision_id` | 提交选中的单个 `choice`。有 `reject` 时，拒绝统一发 `"choice":"reject","targets":[]`。接受开枪、移交警徽或炼金救援，按给定数量及候选选座。决策描述有时也带 `skill/source/skill_instance_id` 供展示，答复仍用 `decision_id`。 |
| 方向或无目标决策 | 警长发言顺序、巡猎方向从 `clockwise`（顺时针）、`counterclockwise`（逆时针）选择，发空 targets。协作、王子重投或河豚反击从 `accept/reject`（同意／放弃）选，发空 targets。以本项 `choices` 为准。 |
| 协作邀请中的 `target, helpers` | 向本人显示本次被选目标及协助者。回复只提交决策 ID、选择和空目标数组。施术者或实际目标永久离场时，该邀请从 `actions` 移除。同一窗口内提交旧 ID 返回 `wrong_phase`，其他邀请仍可答复。 |
| `game_chat.channel`、`pass.scope`、`sit.seats`、`kick_member.target_ids` | 这些是展示或备选数据。分别提交 `text`（协作讨论附动作所给的 `decision_id`）、无附加参数、单个 `seat`、顶层单个 `target_id`。 |

**一次实际的狼刀提交。** 以下三行依次为另一次六人对局中狼人本人 `actions[]` 的一项、该玩家选择座位 1 后发出的完整请求、服务端回执。第一行是从快照取出的对象。发送时只复制实例 ID，再加上玩家选择和局内信封。

```jsonl
{"action":"use_skill","candidates":[0,1,2,3,4,5],"max_targets":1,"min_targets":1,"skill":"wolf_attack","skill_instance_id":"1","source":{"origin":"role"}}
{"op":"game_request","request_id":"9","data":{"action":"use_skill","game_id":"0","window_id":"1","sequence":"0","skill_instance_id":"1","targets":[1]}}
{"game_id":"0","ok":true,"op":"game_request","request_id":"9","room_id":"0","window_id":"1"}
```

以下每行各是一条独立的请求样例，使用时从**当次**快照取值。技能候选只使用本人可见信息，换位、反射、吞噬等隐藏条件可能在关窗后改变效果。成功回执表示动作已受理。

```jsonl
{"op":"game_request","request_id":"11","data":{"action":"use_skill","game_id":"0","window_id":"1","sequence":"0","skill_instance_id":"17","targets":[2]}}
{"op":"game_request","request_id":"12","data":{"action":"use_skill","game_id":"0","window_id":"4","sequence":"1","skill_instance_id":"28","targets":[4],"selected_skill":"protect"}}
{"op":"game_request","request_id":"13","data":{"action":"use_skill","game_id":"0","window_id":"9","sequence":"2","skill_instance_id":"30","targets":[7],"helpers":[2,5]}}
{"op":"game_request","request_id":"14","data":{"action":"decision","game_id":"0","window_id":"10","sequence":"3","decision_id":"0","choice":"accept","targets":[]}}
{"op":"game_request","request_id":"15","data":{"action":"vote","game_id":"0","window_id":"21","sequence":"4","target":null}}
```

**顺序与重试。** 推荐串行提交本人局内动作，或统一分配递增序号并跟踪在途请求。回执里的 `window_id` 可能已经是动作触发的**下一窗口**。点击后若断线，先恢复双快照，检查 `last_sequence/submitted/actions` 再决定下一步。`game_chat` 使用这套序号。重复投票、重复使用实例、发送过期序号均可能得到 `duplicate_action`。

### 聊天框

| 快照的 `chat` 键 | 中文 | 发送动作与可见范围 |
| --- | --- | --- |
| `spectator` | 房间聊天／观战区 | `spectator_chat`。空闲时实时发给全房在线成员。局中，观战席与已完成本人出局流程的参赛席在线时可发言。消息写入这些成员各自的私有日志，供实时接收或重连补读。 |
| `game` | 公开发言 | 在局成员可读，当前普通、警上、PK 或遗言发言者可写。发 `game_chat`，进入公开日志，观战者也能看到。 |
| `collaboration` | 协作讨论 | 仅同一有效邀请的协助者可收发。每条私有记录带该组的 `decision_id`。 |
| `faction` | 狼队聊天 | 夜间行动或协作阶段，有其他存活且双向互认队友的存活狼人可写。发 `game_chat`，只有发送者和符合条件的队友得到私有记录。 |

值 `read` 表示只读，`write` 表示可读写，缺少该键表示该视图未授予此频道权限。局中死亡不使游玩席自动转为观战。每条文本最多 **500 个 Unicode 码点、2048 个 UTF-8 字节**。按解码后文本计算。JS 可分别用 `[...text].length` 和 `new TextEncoder().encode(text).length`。允许制表、回车、换行，拒绝其他 ASCII 控制字符、DEL、空串及纯 ASCII 空白。整条 JSON 还需满足 8192 B 上限。验证失败不入日志、不占行动序号。

**出局后在观战区发言。** 本人正式出局，且死亡技能、交徽和遗言都已处理完毕（包括超时或跳过）后，私有快照给出 `chat.spectator:"write"`，并在 `actions` 中列出 `spectator_chat`。前端此时可启用观战聊天输入框。仍存活（包括免死或缓死）、首夜死讯待公布或尚有本人出局操作时，参赛席无法接收观战消息，发送会返回 `forbidden`。

首次开放时，私有流会按原时间顺序补入本局仍保留的最近 64 条观战消息，然后接收新消息。补入的记录使用新的本人私有 `seq`。前端按原私有游标消费 `event_batch` 或请求 `sync_events`，截断时用 `truncated:true` 提示缺失，即使这批事件为空。成员断线期间完成出局流程，也会获得观战区收发权限。重连后可沿用原游标补读，并发送新消息。离房重进只有新成员资格，下一局重新判定资格。

**结算切换时的边界。** `spectator_chat` 只接受 `action/text`，以服务端处理时的房间状态选择收件人。观战与全房聊天应清楚标出受众，切换阶段后重置发送框或让用户确认草稿。已在途消息没有受众锁定字段。

<a id="configuration"></a>

## 牌组与房规

打开配牌界面时发送 `{"op":"game_request","data":{"action":"template_catalog"}}`。下例节选回执的目录字段。

```json
{"catalog":{"roles":["villager","werewolf","seer","witch"],"presets":["standard","wolf_king_guard"]}}
```

两个数组各自按服务器目录顺序排列，元素是唯一的非空字符串。界面按收到的 key 列出可用选项，查阅[本地词典](#catalog)显示名称，遇到未知 key 时直接显示原值。提交配牌用角色 key，读取预设用预设 key。

载入预设的流程是读 `get_template(preset)`，取回 `configuration`，编辑后将其中的 `deck` 和 `rules` 原样平铺到 `data`，并指定 `action:"set_template"`。没有直接提交预设 key 的选板命令。新建房间默认使用 **12 人标准场**。建房成功后，公开快照 `room_snapshot` 中的 `preset_key` 为 `"standard"`，`player_count` 为 `12`，`configuration.deck` 为 `{"werewolf":4,"villager":4,"seer":1,"witch":1,"hunter":1,"fool":1}`，九项 `configuration.rules` 的初始值见下表。

下面的请求演示房主如何把默认标准场改成六人明牌场。

```json
{"op":"game_request","request_id":"16","data":{"action":"set_template","deck":{"hunter":1,"seer":1,"villager":2,"werewolf":2},"rules":{"victory":"eliminate_faction","sheriff":false,"sheriff_badge_explosion":"single","reveal_eliminated_roles":true,"public_ballots":true,"first_night_attacks":true,"first_night_charm":true,"witch_self_save":"forbidden","guard_and_save":"die"}}}
```

`deck` 是角色 key 到整数张数的对象。每种已选角色为 1–16 张，零张的角色直接省略。总数须为 4–16，至少各有一张初始好人牌和狼人牌。咒狐是独立阵营。以下九项房规全部必填。

| `rules` 字段 | 新建房间的默认值（12 人标准场） | 允许值及中文含义 |
| --- | --- | --- |
| `victory` | `"eliminate_group"` | `eliminate_faction` 屠城（狼方消灭全部好人）。`eliminate_group` 屠边（消灭神职或平民中的一个有效组）。好人以全狼出局取胜。个人胜利和咒狐截胜以结算名单为准。 |
| `sheriff` | `true` | 布尔值，启用警长竞选。 |
| `sheriff_badge_explosion` | `"double"` | 普通自爆吞徽门槛。`single` 固定单爆，`double` 固定双爆。切换模板会载入模板默认值，编辑张数或关闭警长会保留所选值。发牌时冻结本局房规。 |
| `reveal_eliminated_roles` | `false` | 布尔值，普通出局时公开角色。技能要求的公开翻牌另行发生。 |
| `public_ballots` | `true` | 布尔值，公开有效投票的逐席票型。暗票仍公布裁定。 |
| `first_night_attacks` | `true` | 首夜是否允许普通团队狼刀。狼鸦之爪的个人额外刀按自身解封条件判定。 |
| `first_night_charm` | `true` | 布尔值，首夜允许魅惑。 |
| `witch_self_save` | `"forbidden"` | `forbidden` 禁止自救，`first_night_only` 仅首夜，`allowed` 允许自救。 |
| `guard_and_save` | `"die"` | `die` 同守同救出局，`survive` 同守同救存活。 |

内置预设中，`six_player_open`（六人明牌场）改为屠城、关闭警长、固定单爆、出局亮牌。`animal_dream`（动物梦境）关闭首夜狼刀和首夜魅惑。三个 10 人预设均为屠边、固定单爆。10人骑士白狼王默认开启警长，10人觉醒孤独少女和10人奇迹商人默认关闭警长。12 人的觉醒孤独少女默认开启警长、固定双爆。`cursed_fox_crow`（咒狐乌鸦）启用警长、固定单爆，牌组中的咒狐可截胜。其他预设沿用表中的九项房规。前端编辑现有房间时，发送 `{"op":"game_request","data":{"action":"get_template"}}`，用回执的 `configuration.rules` 填表。`set_template` 必须提交完整 `deck` 和全部九项 `rules`。遗漏其中一项会返回 `invalid_template`，并以 `field:"rules.<字段名>", reason:"missing_field"` 指出缺项。

有效配置变更会清除所有准备，超出新人数的座位转为观战。校验失败或等价提交保留准备状态。准备请求没有配置版本字段，可能在改板后按新配置生效。客户端收到配置变化时应重新展示规则和当前准备标记。

<a id="snapshots"></a>

## 快照字段

入房、重连、窗口变化等会触发主动推送。一次更新先发 `room_snapshot`（全房公开）再发 `private_snapshot`（仅本人）。两者须出自当前连接、绑定房间、同一 `game_id/version`，收齐才一起换掉牌面。主动刷新可发 `{"op":"room_snapshot","request_id":"20"}`，从成功回执的 `after_version` 往后取更新版本。只更新本人或狼队的动作也会给相关成员推送双快照。版本跳号是正常现象。清掉旧版本已消失的可选字段和按钮。

### 公共和私有快照的共同信封

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `event, room_id, version` | 字符串、ID、ID | 消息类型、所属房间、房间采样版本。比较版本用整数语义。 |
| `game_id` | ID 或 null | 当前可同步日志的对局。首次发牌前为 null。结算后的空闲房仍可有上一局 ID。 |
| `window_id` | 可选 ID | 有对局记录时附最近行动窗口。是否仍可行动看 `current_game` 和 `actions`。 |
| `public_seq` | ID | 取样时公开流的最新水位。本人快照另外带 `private_seq, private_stream_id`，各为 ID。 |
| `remaining_ms` | 非负整数或 null | 服务端采样时离截止的毫秒数，无计时窗口为 null。约每秒还会收到一次 `calibration`。 |

### 公开房间和棋盘

| 路径 | 类型、中文含义及显示条件 |
| --- | --- |
| `room_state, running` | `idle/running`（空闲／局中）及相应布尔值。 |
| `capacity, member_count, player_count` | 整数，单房成员上限、当前成员数、本板游玩席数。 |
| `preset_key, configuration` | 预设 key 或 null。当下完整房规。自定义板也有完整配置。 |
| `join_state, free_seats` | 加入状态取值同大厅。空游玩席为 `Seat[]`。开局后不能补位。 |
| `host_id, members[]` | 房主 ID。每位当前成员为 `{user_id: ID, name: string, seat: Seat或null, online: boolean, ready: boolean}`。座位为 null 即观战。成员数组顺序可变，用 ID 作列表键。 |
| `start_requirements` | 空闲时出现。含 `satisfied`（条件都满足）、`empty_seats/offline_seats/unready_seats`（三个 Seat 数组）。同一座位可能同时离线和未准备。 |
| `current_game, last_result` | 都是对象或 null。进行中使用前者，结束即转 idle 并使用后者，首次开局前两者均为 null。下一次成功发牌才清上一局。 |

公开 `current_game` 与 `last_result` 的棋盘结构如下。

| 字段 | 含义 |
| --- | --- |
| `game_id, window_id, phase, day, night` | 对局和窗口 ID，阶段 key，第几天／夜的整数。可能是第 0 天。仅夜间行动有 `night_step`。 |
| `configuration, participants[]` | 发牌时冻结的房规和名单。每席含 `seat, user_id, display_name, alive`，已公开身份才有 `role`。成员退房、换座或改板后，结算页仍按这份名单显示。 |
| `sheriff, badge_discarded, candidates` | 警长座号或 null、警徽是否已销毁、当前参选席位。警长选举窗口之外，`candidates` 为空数组。 |
| `speaker, speech` | 发言者座号或 null。发言面板为 null 或 `{order: Seat[], index: 整数, current: Seat, next: Seat或null}`。`index` 从 0 开始，遗言使用单席顺序。 |
| `vote` | null 或 `{kind, round, candidates: Seat[]}`，出现在投票及 PK 发言阶段。`kind` 为 `sheriff` 警长选举或 `exile` 放逐。`round` 为 0 普通轮、1 PK 轮。PK 发言期间显示重投时仍可被选的席位，原始平票名单保存在 `vote_result.seats`。 |
| `bear_roared` | 最近一次黎明结算的公开结果，持续到下次黎明。true 表示咆哮，false 表示未咆哮，null 表示尚无结果。 |
| `outcome` | 终局结果，见下文。 |

**断线与离场。** 宽限期内断线时 `online:false`，对局按时推进，重连可恢复本人席位。局内主动离房、被移除或成员资格到期会取消未结算行动，按离场出局处理，跳过开枪和遗言，持有的警徽销毁。同一身份重新进房只能观战，当局 `participants` 仍保留原参赛记录。

**公开状态的边界。** 决斗、白狼王带人和开枪等公开指定目标技能可选中尚未公布夜间死讯的席位。按公开存活资格受理，炼金救援仅移除普通狼刀，其他独立致命效果仍结算，同一席只公布一次死亡。 白猫发动缓死时有公开技能事件，座位在实际出局前仍显示 `alive:true`。快照没有单独的缓死到期日。历史截断后，界面只能展示快照给出的生死和已亮角色。

### 本人视图

| 路径 | 类型、中文含义及显示条件 |
| --- | --- |
| `private_snapshot.user_id, seat` | 本人 ID 和当前房间座号（可为 null）。对局名单中本人的原座可不同。 |
| `last_template_request` | 可选对象，含 `connection_id` 和 `request_id` 两个 ID 串，记录本人在当前成员资格下最近一次带请求号且成功的配牌操作。同房重连保留。丢回执时，用这两个 ID 核对原请求，再检查当前配牌和房规。 |
| `actions[], chat, room_operations[]` | 当前房内动作描述、各频道读写权限、顶层管理操作。顶层操作每项含 `op`。踢人操作附 `target_ids: ID[]`。目标使用 `members[].user_id` 对应到名字。 |
| `current_game, last_result` | 当局或上一局的本人视图。非参赛者、丢失原成员资格者相应值为 null。结算后转观战但保有原资格者仍可查看上局本人结果。 |
| 本人对局的 `seat, game_id, role, dealt_role, faction` | 原参赛座号、对局 ID、当前角色、发到的底牌、当前阵营整数。角色可因规则变化。终局胜利结算另有 `winning_faction`。 |
| `last_sequence` | 最后一次成功局内命令的 ID，尚未提交为 null。 |
| `known_wolves, mutual_wolves` | 已知狼席及双向互认狼席，均为 Seat 数组。是否可以狼聊看当前动作。 |
| `observed_role` | 本人拟态或继承后，身份查验所见的角色 key。真实阵营取 `faction`，原始牌取 `dealt_role`。 |
| `idol, copy_source` | 崇拜目标和模仿来源，分别为 Seat 或 null。 |
| `skills[]` | 每项含 `skill_instance_id: ID, skill: string, source: object, remaining: 整数或null, used_targets: Seat[], previous_targets: Seat[], last_used_night: 整数或null, enhanced: boolean`。次数 null 表示无整局次数上限。实例存在即可展示，能否操作以 actions 为准。 |
| `source` | 含 `origin`，可选来源座号 `seat`。取值为 `role` 原生、`granted` 受赠、`copied` 模仿、`template_specific` 板型提供、`borrowed` 借用。奇迹商人的赠技来源固定为 `{"origin":"granted"}`，赠送者座号保密。 |
| `knowledge[]` | 本人本局的私有报告，按产生顺序保留。每条带 `window_id, day, night`，各类内容见下表。 |
| `team_attack_target` | 当前仍有法老之蛇资格者在锁刀后获得此私有字段。座号表示实际团队刀口（含被保护者），null 表示空刀，字段缺失表示本快照未提供此信息。 |
| `rescue_targets` | 可选 Seat 数组。女巫药剂窗显示本人在开窗时获知的刀口，实际用药范围见本人动作。炼金救援窗仅对当前答复者显示，与本人 `decision.candidates` 一致；没有可救目标时跳过炼金窗口。其他人的快照省略此字段。 |
| `wolf_attack_votes` | 可选数组。普通狼刀窗口内，具有存活互认队友时可见队友的 `{seat,target}`。target 为 Seat 或 null（明确放弃）。未行动者没有记录。无记录时数组可空，失去资格或换窗后省略。本人选择看 submitted。 |
| `submitted[]` | 局中本人本窗的已提交项。夜间技能含 `action:"use_skill", skill, targets`，依实例可附 `source, skill_instance_id, selected_skill, helpers`。放弃含 `action:"pass", scope:"remaining"`。选票为 `action:"vote", target`。协作答复为 `action:"decision", decision_id, choice`。切窗清除旧提交面板。 |

| 私有报告 | 字段与含义 |
|---|---|
| 本人技能选择（`kind: "skill_choice"`） | 服务端接受主动技能或技能决策时，记录 `skill, skill_instance_id, source, targets`。无目标技能保留空数组。按技能附加原选协助座号 `helpers`、赠予的 `selected_skill` 或巡猎 `direction`。狼刀记录本人投刀。换位、反射、保护或后续改选均保留当时的选择。 |
| 查验及身份报告 | `target` 与 `role` 或 `faction`，或联合报告的 `target, paired_target, contains_wolf`。查验按原选座号返回法官给出的结果，与提交记录分别保存。 |
| 女巫刀口（`kind: "witch_wounds"`） | 有解药知情资格时，在药剂开窗记录当时可见的刀口 `targets`。空数组表示空刀，多刀时保留所有获知座号。 |
| 匿名受赠（`kind: "skill_received"`） | 奇迹商人成功赠技时，仅实际受赠者收到 `skill, skill_instance_id`。每个赠予实例对应一条记录，用后仍可回查。 |
| 协作毒药裁定（`kind: "cooperative_poison_result"`） | 完成答复结算后，提议者获得原选施毒座号 `target` 和是否全员批准 `approved`。个人答复仍仅答复者可见。 |

`previous_targets` 记录上次结算时原选的席位，包括因隐藏条件落空的选择。`used_targets` 记录逐目标限次技能已生效的原选席位。协作毒在全员同意并施毒后才登记原选施毒座位的限次或冷却。本人因逐座限次、同夜重复或连续夜晚限制而禁选的座位会从候选中移除，直接提交返回 `invalid_target`。换位或反射使多个合法选择命中同一人时，各自生效。借牌时判重记录的归属待定，当前再次借用同一原技能会沿用借用者自己的选座记录。

普通狼刀选择或明确放弃会更新本人及存活互认队友。个人票、其他夜间技能及协作答复通常只更新本人。切窗、公开候选变化、成员变更和终局会更新全房。

**结算页。** 读公开 `last_result.outcome.event = "game_ended"`。原因 `victory` 为正常胜利，含 `winning_factions: 整数[], winning_players: ID[], cards: {seat,user_id,role}[]`，此处 role 是发牌时的底牌。以本人 ID 是否在 `winning_players` 中判断个人胜负。第 16 回合结束仍无胜方时，`round_limit_draw` 附底牌和两个空的胜者列表。其他原因仅附原因码：`administrator_abort` 管理员中止、`room_closed` 房间关闭、`no_participants` 全部参赛成员离开、`resource_failure` 服务端结算失败。关房会另行解除成员绑定，前端应能直接返回大厅。

### 实际双快照示例

以下两条来自同一次本地 WebSocket 采样。Alice 建房并应用六人板后仍在观战席。界面可显示空座、聊天、改板和关房，开局条件尚未满足。

```json
{
  "capacity": 16,
  "configuration": {"deck":{"hunter":1,"seer":1,"villager":2,"werewolf":2},"rules":{"first_night_attacks":true,"first_night_charm":true,"guard_and_save":"die","public_ballots":true,"reveal_eliminated_roles":true,"sheriff":false,"sheriff_badge_explosion":"single","victory":"eliminate_faction","witch_self_save":"forbidden"}},
  "current_game": null,
  "event": "room_snapshot",
  "free_seats": [0,1,2,3,4,5],
  "game_id": null,
  "host_id": "72057594037927938",
  "join_state": "seatable",
  "last_result": null,
  "member_count": 1,
  "members": [{"name":"Alice","online":true,"ready":false,"seat":null,"user_id":"72057594037927938"}],
  "player_count": 6,
  "preset_key": "six_player_open",
  "public_seq": "0",
  "remaining_ms": null,
  "room_id": "0",
  "room_state": "idle",
  "running": false,
  "start_requirements": {"empty_seats":[0,1,2,3,4,5],"offline_seats":[],"satisfied":false,"unready_seats":[]},
  "version": "5"
}
```

```json
{
  "actions": [{"action":"spectator_chat"},{"action":"sit","seats":[0,1,2,3,4,5]},{"action":"set_template"}],
  "chat": {"spectator":"write"},
  "current_game": null,
  "event": "private_snapshot",
  "game_id": null,
  "last_result": null,
  "private_seq": "0",
  "private_stream_id": "1",
  "public_seq": "0",
  "remaining_ms": null,
  "room_id": "0",
  "room_operations": [{"op":"leave_room"},{"op":"close_room"},{"op":"kick_member","target_ids":["72057594037927938"]}],
  "seat": null,
  "user_id": "72057594037927938",
  "version": "5"
}
```

以下是同一名玩家实际开局后的完整私有快照。她拿到猎人牌，首夜狼刀窗暂时没有行动。

```json
{
  "actions": [],
  "chat": {"game":"read"},
  "event": "private_snapshot",
  "game_id": "0",
  "last_result": null,
  "private_seq": "1",
  "private_stream_id": "1",
  "public_seq": "1",
  "remaining_ms": 59882,
  "room_id": "0",
  "room_operations": [{"op":"leave_room"}],
  "seat": 0,
  "user_id": "72057594037927938",
  "version": "25",
  "window_id": "1",
  "current_game": {"copy_source":null,"dealt_role":"hunter","faction":1,"game_id":"0","idol":null,"known_wolves":[],"last_sequence":null,"mutual_wolves":[],"role":"hunter","seat":0,"skills":[{"enhanced":false,"last_used_night":null,"previous_targets":[],"remaining":1,"skill":"shoot","skill_instance_id":"1","source":{"origin":"role"},"used_targets":[]}],"submitted":[],"knowledge":[]}
}
```

<a id="phases"></a>

## 阶段与交互

服务端推动窗口。客户端在收齐双快照时记下本地单调时间，用 `max(0, remaining_ms - 本地已过毫秒)` 显示余时。仅用同局、同窗、未过时的 `calibration` 校时。校时本身不切窗、不启用按钮。倒数到零可暂停提交，等服务端发布下一状态。终局可以沿用原窗口 ID，需同时检查 `room_state/current_game`。

| `phase` | 中文／前端交互 |
| --- | --- |
| `preparation`、`dealing` | 准备、发牌。准备房间的按钮来自顶层 actions。 |
| `night_actions`、`night_resolution` | 夜间行动、夜间结算。按 night_step 提示。本人可能没有对应技能。 |
| `sheriff_signup`、`sheriff_speech`、`sheriff_vote` | 上警报名、警上发言、警长投票。独自参选可直接当选。 |
| `dawn`、`speech_order`、`day_speech` | 黎明公告、选择发言方向、白天发言。按 speech 指示当前和下一席。 |
| `exile_vote`、`tie_speech`、`tie_vote` | 放逐投票、平票 PK 发言、PK 重投。警长 PK 和放逐 PK 共用阶段，用 vote.kind 区分。 |
| `death_skill`、`last_words`、`badge_transfer` | 死亡技能响应、遗言、警徽移交。死亡技能与移交选项来自 decision。 |
| `collaboration`、`before_exile`、`after_vote`、`alchemy` | 协作毒药答复、放逐前重投决定、投票后反击决定、炼金救援。 |
| `finished` | 本局已结束。展示 last_result，房内操作重新取最新 actions。 |

**夜间子窗中文名。** 按板型从下列顺序中选用：`exchange` 换位、`fear` 恐惧／封锁、`devour` 吞噬、`redirect` 反射、`modifiers` 增幅／削弱、`idol` 崇拜、`copy` 模仿、`grant` 授予、`transfer` 转爪、`dream` 摄梦、`guard` 保护、`bindings` 绑定、`mist` 迷雾、`wolves` 狼刀、`extra_attack` 额外袭击、`seer` 查验、`hunt` 狩猎、`witch` 药剂。空步骤直接结算，最后一项合法机会完成或跳过即切窗。按钮和候选以本人快照为准。

**默认时限。** 每个夜间行动窗 75 秒。报名、投票、独立决策和协作窗口通常 60 秒。普通发言、PK 和通常遗言 180 秒。警长普通发言 210 秒。普通自爆遗言 75 秒。投票超时按弃权处理，警徽移交超时销毁，方向超时默认顺时针，当前发言超时结束。必选的摄梦／首夜崇拜在满足使用条件时可随机补选。警长报名可在收齐前改选，最后一席表态即切窗。协作没有邀请时跳过，全部有效答复到齐即结算。临时断线待办保留至原截止，永久离场立即重算。重连以最新窗口和本人 actions、submitted 为准。新窗口从实际切换时刻计时，前端显示服务端的 `remaining_ms`。

<a id="events"></a>

## 事件与恢复

### 消息分派

| 顶层 `event` | 额外字段与客户端行为 |
| --- | --- |
| `hello` | `connection_id: ID, max_message_bytes, max_chat_codepoints, max_chat_bytes`（整数）。标记新连接代次，开始认证。 |
| `authenticated` | `user_id: ID, room_pending:true`。身份已恢复，等最终回执。 |
| `connection_status` | `connected, timed_out` 布尔值，描述本连接传输和心跳状态。他人的在线状态取房间 members。 |
| `replaced`、`session_expired` | 当前身份被接管、会话宽限到期。按接入章节停止重连或重新登记。 |
| `room_snapshot`、`private_snapshot`、`calibration` | 公开牌面、本人牌面、倒计时校准。校准含共同信封和 `private_stream_id/private_seq`。 |
| `event_batch`、`sync_batch` | 日常事件批次、主动补发批次。每条只属于一条流。 |
| `page` | 大消息的一页。先重组，再按内层消息的 event 分派。 |
| `member_joined`、`member_left`、`member_kicked`、`host_changed` | 成员加入、离开、被移出、新房主。`room_id, user_id`。空闲房会直接通知。局中进入公开日志。本人离开／被踢还可收到直接通知，收到与本人和当前房间相符的解除通知就清除绑定。 |
| `room_closed` | 房间关闭。直接解除通知含 `room_id, user_id`。身份仍可进大厅。 |
| `chat` | 空闲房的实时聊天直接送达。局中聊天在下表的批次内。 |

### 批次与事件字典

批次含 `event, room_id, game_id, version, public_seq, remaining_ms`，有日志时有 `window_id`。另含 `stream`（`public` 公开或 `private` 本人的私有流）、`water: ID`（本流采样水位）、`truncated: boolean` 和 `events: object[]`。私有批次附 `private_stream_id: ID`。数组可以为空。每个元素包含自己的 `event`、该流的 `seq: ID` 及以下字段。批次信封的窗口是采样窗口，内部历史事件可能来自旧窗口。

| 批次内 `event` | 可见范围 | 载荷和显示文案 |
| --- | --- | --- |
| `member_joined / member_left / member_kicked / host_changed` | 公开 | `room_id, user_id`。分别提示加入、离开、被移出、成为房主。 |
| `window_opened` | 公开 | `window_id, phase, day, night, speaker`。窗口开启。发言窗可有 speaker 座号，其余通常为 null。 |
| `death` | 公开 | `seat` 出局。消息只公布座号。 |
| `card_revealed` | 公开 | `seat, role`。该席翻牌，role 为角色 key。 |
| `public_skill_used` | 公开 | `window_id, skill, actor: Seat, targets: Seat[]`。`duel/self_destruct_attack/shoot/awakened_shoot` 带公开指定席。`self_destruct/patrol/restart_vote/retaliate_against_voters/exile_immunity/awakened_exile_immunity` 及白猫的 `delay_elimination` 目标为空。亮牌与出局分别由相应事件公布。 |
| `ballots` | 公开票型生效时 | `window_id, kind, round, votes[]`。每票含 `seat, target: Seat或null, submission, weight`。pending 未提交、abstained 弃权或因投票人、所投目标永久离场而失效、cast 已投。未提交票结算按弃权。weight 是整数权重单位，普通票 2，警长放逐票 3（相当于 1.5 张普通票）。 |
| `crow_votes_added` | 公开，含暗票 | 放逐计票时每个有效加票目标一条，含 `window_id, round, target, extra_votes`（普通票张数），只公布目标及合计。 |
| `vote_result` | 公开，含暗票 | `window_id, kind, round, result, seats: Seat[]`。elected 当选、exile_selected 选出放逐对象（各一席），pk 进入 PK（多席），no_sheriff 无警长、no_exile 无放逐（空数组）。免死等后续结算仍可能改变最后生死。 |
| `badge_changed` | 公开 | `window_id, previous, holder, reason`。新旧持有人为 Seat 或 null。elected 当选、transferred 移交、discarded 主动弃徽、timeout 超时、departure 离场、lost_vote_right 失去票权、unclaimed 无人当选、election_cancelled 选举取消。 |
| `card_dealt` | 仅本人 | `role`，初始底牌。 |
| `knowledge` | 仅本人 | 字段与本人快照中的 `knowledge[]` 条目一致。 |
| `chat` | 按频道 | `channel, sender: ID, text, room_id`。公开发言／狼聊还有 `seat, game_id, window_id`。局中观战聊天只追加 game_id。公开发言进公开流，狼聊、协作和局中观战进各自私有流。协作消息带 decision_id。 |
| `game_ended` | 公开 | 同公开 `last_result.outcome` 的字段，并带本流 seq。 |

重连时按每个邀请的 `decision_id` 对照 `actions` 和 `submitted` 恢复答复面板。[协作窗口重连示例](#协作窗口重连示例)

下面是一组形状完整的历史补发示例。第一行是客户端请求。第二、三行是该请求触发的两批，其中公开流没有新记录。随后还会收到同版本的两份快照。业务回执另行返回。

```jsonl
{"op":"sync_events","request_id":"21","data":{"game_id":"0","public_seq":"1","private_stream_id":"1","private_seq":"0"}}
{"event":"sync_batch","room_id":"0","game_id":"0","window_id":"1","version":"26","public_seq":"1","remaining_ms":59000,"stream":"public","water":"1","truncated":false,"events":[]}
{"event":"sync_batch","room_id":"0","game_id":"0","window_id":"1","version":"26","public_seq":"1","remaining_ms":59000,"stream":"private","private_stream_id":"1","water":"1","truncated":false,"events":[{"event":"card_dealt","role":"hunter","seq":"1"}]}
```

### 重连和去重

1. 每次登记新身份、进入新房间或切换连接代次，先隔离旧连接回调和未拼完的分页。分别保存“牌面版本”和“**已实际写入本地历史**的两条流的水位”。收到更高的快照／校准水位说明服务端有这么多记录，不能据此跳过尚未取得的聊天。
2. 在新连接用旧 `user_id/token` 重连，等待绑定结果，收齐双快照恢复牌面和按钮。第一局之前 `game_id:null`，直接显示快照。有局号且首次拉历史时，可用当前 `game_id/private_stream_id` 和两个 `"0"` 起步。
3. 续读时提交本地保存的 **旧** `game_id/public_seq/private_stream_id/private_seq`。两条流独立编号，下一号为 `(BigInt(seq) + 1n) % (1n << 64n)`。同资格的断线恢复或连接替换沿用私有流 ID。离房重进即使仍在同房，也有新私有流 ID。每局开局重置事件日志和两条流的水位。
4. 公开事件按 `room_id/game_id/stream/seq` 去重，私有事件的键还要含 `private_stream_id`，并在本地按身份隔离保存。每条流按自身顺序追加。公私序号不能互相比较，协议没有两流合并后的全局顺序。前一局或前一资格的私有历史不可混入当前视图。
5. 服务端每局保留最近 **1024 条原始事件**，单次每流最多 **64 条**。不同局号会使两流重取，同局但私有流 ID 不符仅使私有流重取。游标在未来、超出 64 条、或记录已被覆盖，都会在相应流返回可见的最近后缀并标记 `truncated:true`。局号或私有流不匹配时，相应批次也会标记 `truncated:true`，即使返回了新流的全部记录。此时先重置对应历史来源，同一来源确有缺口时再提示“较早记录不完整”。用批次 water 建立新续读点。接口只支持从水位向后补发，不提供向前翻页拉全局历史。
6. 同一成员连接代次可排队 8 个待处理同步请求。满时返回 `busy`。按请求顺序收到同版本的“公开补发 → 私有补发 → 公开快照 → 私有快照”。仅回执回显 request_id，批次本身按顺序及采样信息识别。离房或连接替换会取消旧代次未发送的结果。补发只补日志／聊天，牌面始终用新一对快照恢复。

#### 协作窗口重连示例

假设第 `10` 窗内，同一玩家收到邀请 `4` 和 `5`，在断线前已拒绝邀请 `4`。重连同步后，如果快照仍是第 `10` 窗，`submitted` 会列出邀请 `4` 的拒绝记录，`actions` 中只剩邀请 `5` 的待答决策。玩家可以在倒计时结束前答复邀请 `5`。

```json
{"op":"game_request","data":{"action":"decision","game_id":"0","window_id":"10","sequence":"7","decision_id":"5","choice":"accept","targets":[]}}
```

若这份答复补齐了所有邀请，服务端立即推送下一可操作窗口或终局。若重连时窗口已切换，客户端直接显示新快照中的操作。

### 应用层分页

大于 8192 B 的逻辑快照或批次拆为多条合法的 `page` **文本消息**。每页都有 `kind`（原 event）、`room_id, game_id, version, index, last, fragment`。index 是从 0 开始的 JSON 整数。last 是布尔值。fragment 是已解码的字符串。批次另带 `stream/water`，含私有流的消息另带 `private_stream_id`，页头可附对应水位。小消息直接分派，完全无需触发拼页。

每连接在同一发送组内顺序收页。收到 index 0 时建组，后续逐页核对身份、房间、局号、版本、kind、流与连续下标。按顺序拼接解码后的 fragment，最后一页到达时对**整段**执行一次 `JSON.parse`，分派得到的原始消息。不要逐页解析片段或手工再次反转义。换连接、换房、换私有资格或接受更新的完整状态时，清除过时的残组。缺页则重新请求快照或补发。整条逻辑消息可以超过 8192 B。

每连接应用层待发预算为 **512 KiB**，邮箱容量为 **64 条投递**。快照与校准可能合并为最新采样，持续积压超限可能导致该连接关闭。失联后走重连恢复。在途请求的提交结果以恢复后的服务端状态为准。

<a id="errors"></a>

## 错误字典

错误回执示例：`{"op":"game_request","request_id":"16","ok":false,"error":"invalid_template","field":"deck.werewolf","reason":"invalid_count"}`。仅有 `error` 时也必须能够显示提示。以下为线上的错误码及建议处理，分组中的每个值都是独立字符串。

| error | 中文提示／建议处理 |
| --- | --- |
| `invalid_request` | 请求格式错误。检查 JSON、顶层字段、类型、必填项、ID 格式。也检查 sync_events 的四项 data 字段。未知顶层 op 同样可能得到此码。 |
| `invalid_operation` | 当前处理入口不支持此操作。检查 op 和路由。 |
| `invalid_command` | 房内动作或内容无效。按动作表重建 data，检查未知字段、空目标及文本。 |
| `text_required` | 需要 WebSocket 文本消息。 |
| `message_too_large` | 消息或聊天超限。检查 UTF-8 字节数、码点数和转义后的整包长度。 |
| `invalid_token`、`invalid_display_name` | 重连凭据格式无效（须为 64 个小写十六进制字符）、显示名长度无效（须为 1–16 个 UTF-8 字节）。 |
| `unauthenticated`、`already_authenticated` | 请先认证、此连接已经认证。后者应继续使用当前身份。 |
| `invalid_credentials` | 身份或凭据无效，也可能已注销、过期或服务重启。重新登记前明确提示用户。 |
| `forbidden` | 权限或聊天受众条件不满足。刷新本人动作。 |
| `local_admin_required` | 此连接不能注册管理员。使用本机前端直连或 SSH 本地转发，整次申请被拒后可重新选择注册方式。 |
| `invalid_permission` | 登记权限无效，可信登记入口的错误。浏览器注册无需权限字段。 |
| `identity_exhausted` | 服务端无法再分配用户 ID，提示稍后联系服务端。 |
| `busy` | 正在绑定，或请求队列已满。等待当前回执，合并刷新请求并稍后重试。 |
| `room_capacity`、`room_full` | 服务端可用房间已满、所选房成员已满。刷新目录或另选房间。 |
| `room_unavailable`、`room_closed` | 目录未命中／房间不可选、房间已关闭。刷新目录，重新选房。 |
| `room_required`、`not_member` | 需要先选房或入房、成员资格或目标成员不存在。按当前操作核对绑定或踢人目标。 |
| `already_in_room`、`binding_conflict` | 已在房间（普通玩家换房先离开）、成员绑定冲突（恢复会话后核实当前房间）。 |
| `room_running`、`game_running` | 对局中普通房主尝试踢人或关房，或成员尝试更改准备期状态。 |
| `seat_occupied`、`not_ready` | 座位已占、开局或准备条件不满足。刷新 free_seats／start_requirements。 |
| `spectator_forbidden`、`not_participant` | 观战席不能执行该行动、该身份不是当前有效参赛者。 |
| `invalid_template`、`unsupported_rule` | 板型参数错误、规则不受支持。表单显示 field/reason。未知预设等情况可能只有错误码。 |
| `game_not_running`、`wrong_game` | 当前无可行动对局、局号已变。取新双快照。 |
| `stale_window`、`deadline_passed`、`wrong_phase` | 窗口已变／时刻不属本窗、已过截止、当前阶段或决策不允许。刷新动作，让用户重新选择。 |
| `invalid_target`、`skill_unavailable`、`ambiguous_skill` | 目标无效、该技能不可用、技能来源不唯一。按最新动作的候选与实例 ID 提交。 |
| `resource_exhausted`、`duplicate_action` | 技能次数／冷却限制、动作已提交或序号不再递增。核对本人 skills、submitted、last_sequence。 |
| `resource_error` | 服务端资源或结算异常。拉取快照，核对是否已以 resource_failure 终止。 |

改板表单可按 `field` 指向 `deck`、`deck.<角色>`、`rules`、`rules.<字段>` 或未知字段名。长错误回执将 field 缩为 `$`（整个 data），保留 reason。具体 reason 的翻译如下。

| reason | 表单说明 |
| --- | --- |
| `unknown_field`、`missing_field`、`wrong_type` | 未知字段、缺少必填字段、字段类型错误 |
| `expected_role_counts`、`expected_object` | deck 应为“角色到张数”的对象、rules 应为对象 |
| `unknown_role`、`invalid_count` | 未知角色、张数必须是 1–16 的整数 |
| `expected_4_to_16_players`、`requires_good_and_wolves` | 总张数须为 4–16、至少各有一张好人和狼人 |
| `unknown_value` | 房规枚举值未被识别 |

<a id="catalog"></a>

## 游戏词典

**阵营值。** JSON 整数 `1` 为好人、`2` 为狼人、`3` 为咒狐。阵营、底牌、查验结果和个人胜利各有独立字段。对未亮牌的其他玩家，仅展示服务端已经公开或发给本人的信息。

### 角色与原生技能

[编译后的目录](../docs/game-catalog.json)提供规则数据，[本地文案](../src_frontend/src/data/catalog-text.ts)提供中文名和说明。下列表格由两者生成。表中的中文名仅供对照，服务端通过 key 标识这些条目。玩家昵称仍由 `display_name` 等字段传递。实际发牌、受赠、借用、模仿后的技能和权限均随快照给出。

<!-- catalog:roles -->

| 角色 key | 中文名 | 初始阵营 | 原生技能 key |
| --- | --- | --- | --- |
| `villager` | 平民 | 好人 | 无 |
| `werewolf` | 狼人 | 狼人 | `wolf_attack`、`self_destruct` |
| `seer` | 预言家 | 好人 | `inspect_alignment` |
| `witch` | 女巫 | 好人 | `antidote`、`poison` |
| `hunter` | 猎人 | 好人 | `shoot` |
| `fool` | 愚者 | 好人 | `exile_immunity` |
| `guard` | 守卫 | 好人 | `protect` |
| `wolf_king` | 狼王 | 狼人 | `wolf_attack`、`self_destruct`、`shoot` |
| `white_wolf_king` | 白狼王 | 狼人 | `wolf_attack`、`self_destruct`、`self_destruct_attack` |
| `knight` | 骑士 | 好人 | `duel` |
| `dream_weaver` | 摄梦人 | 好人 | `dream` |
| `gravekeeper` | 守墓人 | 好人 | `inspect_exiled_player` |
| `wolf_beauty` | 狼美人 | 狼人 | `wolf_attack`、`charm` |
| `nightmare` | 噩梦之影 | 狼人 | `wolf_attack`、`self_destruct`、`fear` |
| `gargoyle` | 石像鬼 | 狼人 | `wolf_attack`、`inspect_role` |
| `dark_knight` | 恶夜骑士 | 狼人 | `wolf_attack`、`retaliate` |
| `red_moon_apostle` | 赤月使徒 | 狼人 | `wolf_attack`、`self_destruct`、`seal_deities`、`delay_elimination` |
| `demon_hunter` | 猎魔人 | 好人 | `hunt` |
| `pure_white_maiden` | 纯白之女 | 好人 | `pure_white_inspection` |
| `wolf_witch` | 狼巫 | 狼人 | `wolf_attack`、`self_destruct`、`wolf_witch_inspection` |
| `order_prince` | 定序王子 | 好人 | `restart_vote` |
| `time_wolf_consort` | 蚀时狼妃 | 狼人 | `wolf_attack`、`self_destruct`、`redirect_to_caster` |
| `alchemist` | 炼金魔女 | 好人 | `alchemical_mist`、`alchemical_antidote` |
| `raven_claw_wolf` | 狼鸦之爪 | 狼人 | `wolf_attack`、`awakened_attack` |
| `day_scholar` | 白昼学者 | 好人 | `amplify`、`weaken` |
| `night_mentor` | 寂夜导师 | 狼人 | `wolf_attack`、`amplify`、`weaken` |
| `light_count` | 流光伯爵 | 好人 | `light_shelter` |
| `sun_devouring_maid` | 蚀日侍女 | 狼人 | `wolf_attack`、`devour_skill` |
| `magician` | 魔术师 | 好人 | `exchange_targets` |
| `miracle_merchant` | 奇迹商人 | 好人 | `grant_skill` |
| `lonely_maiden` | 孤独少女 | 好人 | `choose_idol` |
| `mirror_maiden` | 魔镜少女 | 好人 | `inspect_role` |
| `awakened_hidden_wolf` | 觉醒隐狼 | 狼人 | `wolf_attack`、`copy_skill` |
| `awakened_fool` | 觉醒愚者 | 好人 | `secret_body`、`awakened_exile_immunity` |
| `night_noble` | 夜之贵族 | 狼人 | `wolf_attack`、`self_destruct`、`enslave` |
| `awakened_seer` | 觉醒预言家 | 好人 | `inspect_pair` |
| `scent_phantom` | 寻香魅影 | 狼人 | `wolf_attack`、`bind_fates` |
| `awakened_wolf_king` | 觉醒狼王 | 狼人 | `wolf_attack`、`self_destruct`、`awakened_shoot`、`transfer_claw` |
| `awakened_witch` | 觉醒女巫 | 好人 | `antidote`、`cooperative_poison` |
| `awakened_hunter` | 觉醒猎人 | 好人 | `patrol` |
| `awakened_wolf_beauty` | 觉醒狼美人 | 狼人 | `wolf_attack`、`awakened_charm` |
| `alpaca` | 羊驼 | 好人 | 无 |
| `white_cat` | 白猫 | 好人 | `delay_elimination` |
| `pufferfish` | 河豚 | 好人 | `retaliate_against_voters` |
| `bear` | 熊 | 好人 | `detect_neighbor_wolf` |
| `fox` | 子狐 | 好人 | `disrupt_wolves` |
| `cursed_fox` | 咒狐 | 咒狐 | `cursed_fox_survival` |
| `hidden_wolf` | 隐狼 | 狼人 | `wolf_attack` |
| `awakened_lonely_maiden` | 觉醒孤独少女 | 好人 | `choose_idol` |
| `crow` | 乌鸦 | 好人 | `crow_curse` |

<!-- /catalog:roles -->

### 技能按钮和日志文案

`skill` 的值是下表的 key。前端可以复用这些中文短名，线上不回传翻译。主动技能由 `use_skill` 提交，独立决策由 `decision` 提交，自动触发的效果由服务端结算。不同来源可拥有相同 key，一律用快照里的实例 ID 区分。

<!-- catalog:skills -->

| 技能 key | 中文短名 | 交互方式 | 玩家看到的含义 |
| --- | --- | --- | --- |
| `wolf_attack` | 狼刀 | 主动技能 | 夜间有刀权时可投一人或弃权。团队取最高票，并列时随机选一名并列者，零票通常空刀，迷雾另行结算。狼美人、觉醒狼美人和恶夜骑士不能自刀；首夜能否投刀按房规。 |
| `self_destruct` | 自爆 | 主动技能 | 一局一次，在警上、普通或 PK 发言窗口亮牌出局并打断白天。普通自爆没有攻击目标，也不会触发自己的死亡开枪。警上和警选 PK 发言时遵循本局房规。单爆时，第一次有效普通自爆即吞警徽。双爆时，第一次有效普通自爆将警选推迟到次日，累计第二次吞警徽。 |
| `inspect_alignment` | 查验阵营 | 主动技能 | 查验窗私下收到阵营报告，报告标记原选座号。预言家的原生查验只能选其他存活玩家，已通过原生查验取得报告的座号不能再选。同夜使用原生查验和商人赠予的查验时，两次要选不同座号。隐狼可显示为好人，换位或反射可能改变实际查验对象。 |
| `inspect_role` | 查验身份 | 主动技能 | 查验窗选择其他存活玩家，私下得知其展示身份。同一技能实例不能重复查同一人；拟态会影响结果。查具体身份本身不会触发咒狐的阵营查验死亡。 |
| `antidote` | 解药 | 主动技能 | 一局一瓶。持药时私下得知当夜普通狼刀的刀口，空刀无可救目标。能否自救、同守同救的结果均按房规。每夜同一来源的药剂只能用一种。女巫或觉醒女巫用原生解药救人后，当夜仍可使用商人赠予的毒药。 |
| `poison` | 毒药 | 主动技能 | 药剂窗消耗一瓶毒药攻击一人。商人赠予的毒药与原生药剂分别使用。同夜使用原生毒药和获赠毒药时，两瓶要选不同座号。毒药可穿过普通守护和解药，目标自身免疫或其他保护仍可使其存活，恶夜骑士也可能反伤施毒者。 |
| `shoot` | 开枪 | 决策响应 | 一局一枪。因狼刀、放逐、枪击、白狼王带人或巡猎等原因实际出局，死亡技能窗可选一名有效目标或放弃。单纯毒杀、自爆、永久离场不能开枪。 |
| `protect` | 守护 | 主动技能 | 保护窗可自守、守他人或空守，通常不能连续两夜守同一座。守卫同时持有原生和商人赠予的守护时，同夜两次要选不同座号，且都要避开上一夜任一来源成功守护时原选的座号。普通守护可挡普通狼刀，同守同救按房规。觉醒隐狼模仿守卫所得的强化守护还可挡毒。 |
| `exile_immunity` | 放逐免死 | 自动触发 | 首次实际被放逐时翻牌存活，保留发言权，失去投票权和所持警徽，此后不能再成为放逐候选。其他死因照常结算。 |
| `self_destruct_attack` | 自爆带人 | 主动技能 | 一局一次，在允许自爆的发言窗口同时指定一名有效目标。自身先于目标出局，带人的结果公开；只选择普通自爆不会带走目标。警上和警选 PK 发言期间，有效自爆带人立即吞警徽。 |
| `duel` | 决斗 | 主动技能 | 普通或 PK 发言窗可公开决斗一次。命中狼人，对方出局并结束白天；命中非狼人，自己出局，游戏继续时从被打断的位置续发言。 |
| `dream` | 摄梦 | 主动技能 | 可行动的夜晚必须选一名其他存活玩家，超时随机补选，被封锁时不补。梦游保护目标免受通常夜伤；连续两夜梦到同一人，或摄梦人当夜实际出局，可能使梦游者出局。 |
| `charm` | 魅惑 | 主动技能 | 绑定窗选择一人，首夜能否发动按房规，不能连续两夜选同一人。魅惑持续到下次入夜，狼美人正常出局可使目标跟随出局，决斗或自爆不触发。 |
| `fear` | 恐惧 | 主动技能 | 夜间先手封锁一人的个人能力，不可连续两夜选同一人。实际命中狼人还会封锁团队普通狼刀。 |
| `inspect_exiled_player` | 验放逐阵营 | 自动触发 | 入夜私下得知上一白天实际被放逐者的阵营。无人被放逐或放逐免死均无结果；有恐惧窗时在其结算后向未受封锁者告知。 |
| `retaliate` | 反伤 | 自动触发 | 夜间被查验或施毒时，整局可反伤施术者一次，查验先于毒药触发。自身通常夜伤免疫与反伤次数独立；先手封锁命中本人时两者当夜均暂停。 |
| `seal_deities` | 封锁神职 | 自动触发 | 自爆实际生效后，封锁好人下一夜的能力。此效果依赖自爆，普通出局不会发动。 |
| `hunt` | 狩猎 | 主动技能 | 从第二夜起可猎一人。猎中狼人使目标出局，猎中非狼则自己出局；若命中夜仆，只解除标记。 |
| `pure_white_inspection` | 纯白查验 | 主动技能 | 夜间私下查一人的展示身份，从第二夜起查中狼人还可使其出局。觉醒隐狼模仿所得版本只查身份，没有验狼杀。 |
| `wolf_witch_inspection` | 狼巫查验 | 主动技能 | 夜间私下查一名非狼人玩家的具体身份，从第二夜起查到纯白之女可使其出局。与纯白查验同时造成伤害时，狼巫的查验杀先结算。 |
| `restart_vote` | 发起重投 | 决策响应 | 首次放逐结果生效前，可翻牌一次废弃该轮票型。额外发言后重新投票，以新结果检查免死、出局及胜负。 |
| `redirect_to_caster` | 技能反射 | 主动技能 | 夜间为目标设置反射，好人的可反射技能命中时返回施术者。首次实际反射成功后，该实例从下一夜起永久失能。 |
| `alchemical_mist` | 炼金迷雾 | 主动技能 | 一局一次，选三人限定当夜团队刀候选。零张有效刀票时从仍有效的雾区目标随机选人。多份雾取交集，会清空候选的那份无效且不耗次。 |
| `alchemical_antidote` | 炼金救援 | 决策响应 | 一局一次。死讯公布前，在炼金救援窗口可救除一人的普通团队刀伤；只有首夜可以自救，成功救除才消耗次数。 |
| `awakened_attack` | 额外袭击 | 主动技能 | 额外袭击窗可单独攻击一人，一次。狼鸦之爪解封后的袭击穿透保护。增幅授予的额外刀按普通狼刀伤害结算，仅当夜有效，与团队刀原选同一座号时落空。觉醒隐狼模仿普通狼人得到普通额外刀，模仿狼鸦之爪得到穿透额外刀，两者都要等其他狼人全部出局才能使用。 |
| `amplify` | 增幅 | 主动技能 | 第二夜起可增幅一人，一局一次，与同来源削弱每夜只能选一种。适用的原生能力可多选目标，狼人可能获得当夜额外刀；额外目标不能重复或留到下夜。 |
| `weaken` | 削弱 | 主动技能 | 第二夜起可削弱一人，一局一次，与同来源增幅每夜只能选一种。命中狼人会封其个人行动和全队普通刀，其他狼人已解封的个人额外刀仍可用。 |
| `light_shelter` | 庇护 | 主动技能 | 第二夜起可保护一名其他玩家，使其免受通常夜伤。不可自选，也不能连续两夜庇护同一人。 |
| `devour_skill` | 吞噬技能 | 主动技能 | 第二夜起尝试借用一名好人的适用原生技能，用该实例剩余资源，黎明归还。选咒狐无法取得能力；选流光伯爵或受其庇护者会反噬。 |
| `exchange_targets` | 交换座位目标 | 主动技能 | 夜间换位窗选两个不同座位，关窗后交换当夜技能实际命中的位置，玩家座位本身不动。每个座位整局最多参加一次成功交换。 |
| `grant_skill` | 赠予技能 | 主动技能 | 一局一次，可向一人赠予一次性查验、毒药或守护，受赠者当夜即可使用。给狼人会失败并使商人遭反噬。 |
| `choose_idol` | 选择崇拜对象 | 主动技能 | 首夜必须选一名其他存活玩家，超时随机补选。普通孤独少女的个人胜负跟随偶像。觉醒孤独少女在偶像实际出局时，按死因变狼或继承。 |
| `copy_skill` | 模仿 | 主动技能 | 每个实例一次，模仿一名其他玩家的原始牌，当晚立即改变展示身份，夜末才得到对应能力。不会取得对方受赠、借用或复制的技能，模仿觉醒隐狼可再获得一次模仿，模仿任一种孤独少女均不获得崇拜。主动模仿保留自己的真实阵营与胜利目标。 |
| `awakened_exile_immunity` | 觉醒放逐免死 | 自动触发 | 放逐时可翻牌免死，与同来源的秘密之身共用一次预算。秘密之身已经实际挡伤后，不能再依靠翻牌免死。 |
| `enslave` | 设置夜仆 | 主动技能 | 第二夜起可设一名其他玩家为夜仆，存活至下一夜黎明到期时出局。有夜仆时不能再设；夜仆实际出局或被猎魔人解除标记后才能另选。 |
| `inspect_pair` | 联合查验 | 主动技能 | 夜间选两个不同目标，私下只得知其中是否至少有一人展示为狼人，没有个人结论。普通隐狼呈好人，觉醒隐狼按拟态展示。 |
| `bind_fates` | 命运绑定 | 主动技能 | 每夜可绑定两个不同目标，可含自己，也可重复选择。持续至下一次入夜，一人实际出局可使另一人跟随；每实例整局只触发一次，来源死亡不会撤销已生效的绑定。 |
| `awakened_shoot` | 狼王爪 | 决策响应 | 原生持有两爪。满足普通开枪死因时，可选择不超过剩余爪数的不同目标，每个目标消耗一爪；已转出的爪不能再次使用。 |
| `cooperative_poison` | 协作毒药 | 主动技能 | 三次用药依次邀请一、二、三人协助。同组可私聊，各人独立答复。默认全员同意才耗药，获批后即使目标获救也消耗。明确答复会用去相应协助资格，超时未答则保留。 |
| `patrol` | 巡猎 | 决策响应 | 实际出局时可选一个方向，巡猎该方向最近的存活狼人，一局一次，毒杀也可触发。夜间出局的巡猎同时封锁被命中者的死亡技能。 |
| `awakened_charm` | 觉醒魅惑 | 主动技能 | 可隔夜设置魅惑目标，一局最多替死一次。首次可转移的致命效果由仍存活且在席的合格目标承担；目标失格时照常结算原伤害，保留替死机会。 |
| `delay_elimination` | 延迟出局 | 自动触发 | 白猫可翻牌将实际出局延至随后一次放逐结束；自爆跳过该次放逐时于日终结算。末狼赤月被放逐则延至下一黎明。每实例一次，延期期间仍计入存活。 |
| `retaliate_against_voters` | 反击投票者 | 决策响应 | 有效放逐投票结算后可发动一次，反击本轮投给自己且仍存活的玩家。依好人先、狼人后的顺序结算，各组按座位升序。 |
| `detect_neighbor_wolf` | 熊的咆哮 | 自动触发 | 黎明从环形座位的左右两侧各找最近的存活玩家，跳过夜死或离场者。任一存活熊邻狼就公开咆哮，公告不指明方向或具体身份。 |
| `disrupt_wolves` | 干扰狼人 | 主动技能 | 第二夜起可干扰一次。命中狼人会封锁当夜团队刀；命中普通狼美人还会封锁当夜魅惑。个人额外刀、觉醒魅惑及查验仍按各自条件发动。 |
| `cursed_fox_survival` | 咒狐生存 | 自动触发 | 免疫普通狼刀。单人或联合阵营查验可能使其出局，魔镜的具体身份查验没有此效果。普通阵营首次满足胜利条件时，仍存活的咒狐阵营玩家截取胜利。 |
| `secret_body` | 秘密之身 | 主动技能 | 夜间指定一人。其他救援结算后，若存在可抵挡的夜伤，替目标抵消一次；目标没有这类伤害时可回退保护自己。实际挡伤才消耗与放逐免死共用的一次机会。 |
| `transfer_claw` | 转移狼王爪 | 主动技能 | 夜间可把同来源的一次剩余狼王爪转给另一名存活狼人，整局限一次。原持有人少一爪，受赠者获得独立的一次爪击，仍须满足开枪死因。 |
| `crow_curse` | 乌鸦诅咒 | 主动技能 | 每晚可选一名存活玩家，可选自己或放弃。不能连续两晚选同一原座，换位后诅咒落在实际目标上。下个白天每轮有效放逐投票（含重投、放逐 PK）额外计一张普通票，多份叠加；当日结束到期。计票时公开目标和票数，施术者保密。警选不加票。 |

<!-- /catalog:skills -->

### 内置预设

将下列 key 作为 `get_template` 的 `preset` 参数即可读取配牌和九项房规。自定义房返回 `preset_key:null`，前端显示“自定义板”。读取它时省略 preset。

<!-- catalog:presets -->

| 预设 key | 中文名 | 游玩席 |
| --- | --- | --- |
| `standard` | 标准场 | 12 |
| `wolf_king_guard` | 狼王守卫 | 12 |
| `white_wolf_king_guard` | 白狼王守卫 | 12 |
| `wolf_king_dream_weaver` | 狼王摄梦人 | 12 |
| `wolf_beauty_knight` | 狼美人骑士 | 12 |
| `gargoyle_gravekeeper` | 石像鬼守墓人 | 12 |
| `dark_knight` | 恶夜骑士 | 12 |
| `red_moon_demon_hunter` | 赤月猎魔人 | 12 |
| `nightmare` | 噩梦之影 | 12 |
| `pure_white_night` | 纯白夜影 | 12 |
| `eternal_order` | 永序之轮 | 12 |
| `mist_raven` | 迷雾鸦影 | 12 |
| `time_wave` | 时波之乱 | 12 |
| `chasing_sunlight` | 猎日逐光 | 12 |
| `magician` | 魔术师板子 | 12 |
| `miracle_merchant` | 奇迹商人 | 12 |
| `lonely_maiden` | 孤独少女 | 12 |
| `mirror_mystery` | 镜隐迷踪 | 12 |
| `awakening_night` | 觉醒之夜 | 12 |
| `scent_fate` | 寻香识命 | 12 |
| `awakened_wolf_king` | 觉醒狼王 | 12 |
| `awakened_witch` | 觉醒女巫 | 12 |
| `night_stars` | 暗夜星辰 | 12 |
| `animal_dream` | 动物梦境 | 12 |
| `cloud_investigation` | 云端探查 | 12 |
| `salon_night` | 沙龙之夜 | 12 |
| `six_player_open` | 六人明牌场 | 6 |
| `awakened_lonely_maiden` | 10人觉醒孤独少女 | 10 |
| `cursed_fox_crow` | 咒狐乌鸦 | 12 |
| `ten_knight_white_wolf_king` | 10人骑士白狼王 | 10 |
| `ten_miracle_merchant` | 10人奇迹商人 | 10 |
| `twelve_awakened_lonely_maiden` | 觉醒孤独少女 | 12 |

<!-- /catalog:presets -->
