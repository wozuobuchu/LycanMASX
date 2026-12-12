# 前端开发指南

浏览器运行 Svelte 5 和 TypeScript，Vite 构建静态页面。首次运行见[本机启动](../README.md#local)。房主使用 AI 的操作见[AI 管理与入房](../README.md#ai)。

[连接与行动](#连接与行动) · [AI 托管](#ai-托管) · [测试](#测试) · [界面设计](#界面设计) · [图鉴](#右侧工具栏与图鉴) · [待办](#待办)

## 连接与行动

在构建时配置[环境变量](.env.example)。`VITE_GAME_WS_URL` 指定默认游戏服。[请求设置](request-settings.mjs)中的 `VITE_GAME_REQUEST_TIMEOUT_MS` 默认 6000 毫秒，`VITE_GAME_REQUEST_MAX_RETRIES` 默认 2 次，可设为 0。模型调用另按[托管规则](#为什么这一席没有再请求模型)计数。

真人和每名 AI 各有一条 WebSocket 连接。每席独立保存重连凭据、快照、历史游标和提交队列。用同一浏览器托管多个席位时，排查问题先确定是哪一席、哪一局、哪一窗。

| 要跟踪的行为 | 先看 | 核对什么 |
| --- | --- | --- |
| 选服与恢复身份 | [服务器地址](src/protocol/servers.ts)、[连接](src/protocol/connection.ts)、[GameClient](src/protocol/client.ts) | 切换连接时隔离旧回调。收到 `authenticated` 后，原房间可能仍在绑定，见[重连状态](../src_backend/BACKEND_PROTOCOL.md#connect)。 |
| 牌面与历史 | [RoomFeed](src/protocol/feed.ts)、[本地录像](src/storage/recordings.ts) | 公私快照要配对。两条事件流分别去重，实际保存的游标可能落后于快照水位，见[分页与恢复](../src_backend/BACKEND_PROTOCOL.md#events)。 |
| 真人操作 | [牌桌](src/ui/GameTable.svelte)、[本窗操作](src/ui/table-turn.svelte.ts)、[聊天](src/ui/Chat.svelte) | 从本人 `actions` 读候选、数量和决策 ID。频道权限看 `chat`，技能实例和邀请分开处理。 |
| 提交与核对 | [ActionQueue](src/protocol/actions.ts)、[回执组件](src/ui/ActionReceipt.svelte) | 同席串行提交。回执丢失时先核对快照与历史，旧窗口已失效的动作不能重发。`request_id` 用于关联回执，局内防重依赖 `sequence`。 |

## AI 托管

1. [调度面板](src/ui/AiDispatch.svelte)通过[托管入口](src/ai/host.svelte.ts)为每个配置建立一个 [HostedSeat](src/ai/seat.svelte.ts)。[配置库](src/ai/profiles.ts)与录像库分开。本机保存的密钥以明文写入 IndexedDB，「仅当前页面」的配置留在内存。
2. [决策输入](src/ai/turn.ts)从该席已收到的公私事件、当前快照和自己的笔记整理任务。回查只取该席在决策时可见的证据。查[协作邀请重连示例](../src_backend/BACKEND_PROTOCOL.md#协作窗口重连示例)时，注意同一窗有多个 `decision_id`。
3. [调度器](src/ai/scheduler.ts)安排请求。[厂商配置](src/ai/providers.ts)定义模型、地址与思考档位，[模型适配器](src/ai/model.ts)使用 OpenAI Responses 或 DeepSeek、Qwen、小米 MiMo 的 Chat Completions 接口。模型可一次返回多个工具调用。
4. [参数校验](src/ai/tool-input.ts)忽略多余字段，对缺失或错误的参数给出具体原因。[批次执行](src/ai/batch.ts)依次处理笔记与回查、聊天、游戏行动、`pass`、`wait`、`end_speak`。同组保留原顺序。每步执行前复核当前权限，下一轮反馈已完成、失败和未执行的步骤。

### 为什么这一席没有再请求模型

| 检查项 | 当前行为 |
| --- | --- |
| [请求次数](src/ai/budget.ts) | 每席每窗最多请求 10 次，连续失败 3 轮也会自动处理剩余行动。工具报错的请求仍计入总次数。已发出的请求可在窗口有效期内返回。 |
| 可用时间 | 普通后续请求、纠错与替换请求需要剩余时间超过 8 秒。首次与已预留的请求仍可在最后 8 秒内发起。回查、单独记笔记，或有待办时私聊、等待，可为后续行动预留机会。预留仍计入总上限。 |
| [工具批次](src/storage/batches.ts) | 除 `wait`、`end_speak`、`pass` 外，每类工具每席每窗最多 2 批。同一回复同类工具多次成功只占 1 批，全部失败不占批次。技能实例共用一类，邀请答复共用一类，各协作聊天共用一类，追加和更新笔记共用一类。 |
| [剩余行动](src/ai/seat.svelte.ts) | 仅剩交棒或放弃可选技能时直接提交。耗尽请求或达到连续失败上限时，按当前权限交棒、弃权、不竞选、拒绝决策或选择顺时针。必选摄梦和崇拜从合法候选中随机选取。 |
| 同窗恢复 | 重新托管沿用已用请求、剩余批次、预留与回查位置。笔记按局保存，每席最多 16 条，每条最多 200 个 Unicode 码点。 |

例如同一次回复回查 3 次、追加 2 条笔记、公开发言 1 次再交棒，全部成功时使用 1 次请求，回查、笔记和公开发言各扣 1 批。最后一次机会仍有投刀或邀请待办时，会省去私聊。

### 上警、交棒和退水

1. **上警。** 在 `sheriff_signup` 收到本人 `sheriff_candidacy` 动作后，AI 选择 `true` 报名或 `false` 不上警。服务端回执或本人快照确认后，本席在同一报名窗结束决策，刷新并重新托管时也沿用已确认的选择。结果未明时先核对，明确失败才重试。最后一席表态即可触发换窗。
2. **警上发言。** 多人参选时，AI 先听已发言候选人的原话。轮到本人且有公开发言权限时，用 `speak`（协议 `game_chat`）说明竞选理由、争取选票或回应具体质疑。发完仍想留在警上，可用 `end_speak`（协议 `end_speech`）交给下一位。此前的竞选承诺与公开发言记入各席可见历史。
3. **退水或继续竞选。** 警上发言期间，以及警选 PK 发言期间（`tie_speech` 且 `vote.kind` 为 `sheriff`），候选 AI 听到新证据后可重新评估。本人 `actions` 允许 `standing:false` 时，即使正在听别人发言，也可用 `sheriff_candidacy` 正式退水。在公频说“我退水”只产生聊天记录。退水生效后以新快照核对候选名单，并撤销已失效的发言或结束发言任务。曾上警者退水后仍没有本次警选票，其他有票权的席位按最新 `vote` 候选投票或弃权。[房内动作](../src_backend/BACKEND_PROTOCOL.md#actions)

## 测试

先从仓库根目录[构建 Release](../README.md#build)，再单独运行[前端普通测试](../README.md#development)。浏览器测试使用本机 Edge，模型调用由本地模拟。以下命令在 `src_frontend/` 内执行。

| 范围 | 命令和检查重点 |
| --- | --- |
| 普通测试中的图鉴 | [图鉴校验](tests/guide-catalog.mjs)从[协议词典](../src_backend/BACKEND_PROTOCOL.md#catalog)读取角色、技能和预设，按[规则配牌表](../src_backend/src/GAME_LOGIC/RULES.md#配牌)逐张核对页面。修改表格格式时同步检查解析代码。 |
| 本机联调 | 构建前后端后运行 `node --run test:game`。只测整局或恢复分别用 `test:matches`、`test:recovery`，模拟 AI 逐板测试用 `test:ai:boards`。这些入口使用本机游戏服。 |
| 录像清理 | `node --run test:recordings` 需要桌面环境，使用隔离的 Edge 配置和虚构录像，包含长时间占用录像库的场景。 |

### 可选的厂商实连

以下入口会读取本机密钥并产生付费请求。构建、普通测试和本机游戏联调与它们分开。

- 从仓库根目录运行 `./src_frontend/scripts/test-ai-live.ps1` 或 `bash ./src_frontend/scripts/test-ai-live.sh`。可追加 `--provider qwen` 或 `--provider xiaomi` 只测一家。
- [连通性测试](tests/live-probe.mjs)从 `apikey/` 读取每家单独的一行 Key。DeepSeek 和 OpenAI 文件名分别包含 `deepseek`、`openai`，各匹配一个文件。Qwen 和小米 MiMo 分别使用 `testkey_qwen.txt`、`testkey_xiaomi.txt`。
- `node --run test:live` 默认测试 DeepSeek 和 OpenAI。指定 `-- --provider qwen` 或 `-- --provider xiaomi` 可测试对应模型的思考开关。`node --run test:live -- --parallel` 检查四家能否在同一次回复中发言并交棒。
- [真实整局](tests/live-match.mjs)使用 `node --run test:live:match`，警选场景用 `node --run test:live:election`。判断警选覆盖时，分别查看报名、警上发言、正式退水、警下票权和投票回执。模型可能全程不退水，正常终局也可能未覆盖全部场景。

## 界面设计

页面以暖骨瓷白衬托角色牌。牌底使用中明度烟紫灰，白发、黑衣与透明发梢均能显出轮廓。角色立绘保留原始瞳色和透明度，阵营由文字标明。琥珀金仅用于角色正面的边框纹饰。

### 色板与圆角

| 色彩 | 色值 | 使用位置 |
| --- | --- | --- |
| 骨瓷白、浅瓷白 | `#E8E3DA`、`#F3EFE8` | 分别用于页面和顶栏、面板、弹窗。 |
| 墨紫、灰紫 | `#302B35`、`#625965` | 墨紫用于标题、正文和按钮文字，灰紫用于次要说明与辅助图标。 |
| 深烟紫 | `#76596E` | 导航选中项和主按钮的下划线，以及表单焦点、工具项和角色行高亮。 |
| 烟紫灰 | `#938893` | 角色牌背景的中间色，月轮和远山在相邻明度内分层。 |
| 琥珀金、深烟褐 | `#EBC477`、`#5C4538` | 角色牌的连续金边及外侧衬边。 |

座位和角色牌使用 4 px 圆角，面板、弹窗和桌心使用 6 px 圆角。顶栏导航和图鉴分类用深烟紫下划线标记当前页。按钮和表单控件的键盘焦点使用 2 px 深烟紫轮廓，右侧工具项和角色行使用反白高亮。[全局样式](src/ui/app.css)

### 主按钮与关闭按钮

- 登录的「注册并进入大厅」或「恢复登录」、大厅的「创建房间」和复盘的「返回大厅」共用顶栏当前页的高亮样式。默认透明底，墨紫文字字重为 650，底部常显 3 px 深烟紫直线。下划线横跨文字、图标和两侧各 6 px 的内边距，随内容定宽。
- 侧栏和角色详情的关闭按钮默认只显示居中的墨紫叉号，点击区域为 44 × 44 px，交互底色使用 4 px 圆角。
- 主按钮和关闭按钮悬停时铺 9% 烟紫底色，按下时加深至 17%。键盘聚焦时外显 2 px 深烟紫轮廓。
- 主按钮和关闭按钮在桌面和窄屏均提供至少 44 × 44 px 的点击区域。正常按钮文字与背景的对比度至少为 4.5:1，焦点轮廓与相邻底色至少为 3:1。

### 字体与图标

- **中文标题、角色名**优先使用本机霞鹜文楷（LXGW WenKai），依次回退到系统楷体、宋体。四个视图的顶栏与浏览器标签页统一显示「狼人杀」，顶栏游戏名沿用中文标题字体。**英文牌名**使用 Cormorant Garamond 斜体，回退到 Baskerville、Georgia。**聊天、规则、按钮、输入框**使用系统中文无衬线字体。首屏只使用本机字体。
- **品牌标记**为向右微仰的侧面狼头。骨瓷白底上，墨紫剪影勾出尖耳、长吻与颈鬃，烟紫色块点出鼻端。眼部和耳内留空，鬃毛间的弧形留白顺着下颌收尖。浏览器标签页、导航和桌心共用这枚标记。[狼头标记](assets/mark.svg)
- **功能图标**使用 24 × 24 画布、1.7 单位圆头描边，颜色跟随 `currentColor`。帮助用问号，图鉴用展开的书，AI 管理用四芒星。桌面在图标下显示名称，窄屏使用单个图标，保留可访问名称和至少 44 × 44 像素的点击区域。[功能图标](src/ui/Icon.svelte)

### 页面与交互

| 视图 | 修改时要保留的行为 |
| --- | --- |
| [登录](src/ui/Login.svelte)和[大厅](src/ui/Lobby.svelte) | 共用[月下松林插画](assets/moonridge.svg)。窄屏把插画放在文案上方，宽度不超过 400 px 时主导航单独占一行。昵称旁保留完整 UID，服务器地址允许换行。 |
| [头像选择](src/ui/AvatarPicker.svelte) | 普通头像按 UID 自动选取或由玩家指定。勾选 Bot 后可选模型头像，取消勾选保留已选头像。新增头像保持[已保存的编号](src/data/avatars.ts)稳定。 |
| [房间配置](src/ui/Configuration.svelte)和[配牌](src/ui/TableDeck.svelte) | 目录区分可入座、仅观战和已满。开局前允许编辑，张数超出 4–16 时禁用提交。开局后展示发牌时的配置。 |
| [牌桌](src/ui/GameTable.svelte)和[座位](src/ui/TableSeat.svelte) | 左侧底牌和私有知识，中间成员与操作，右侧聊天。宽度小于 900 px 时底牌和聊天改用抽屉。选人不能遮挡身份和席位状态，成员管理入口与选座分开。 |
| [法官播报](src/ui/judge-events.ts) | 播报覆盖[桌心插画](assets/table/scenes.svg)，私有消息标明「仅你可见」。动画期间仍可操作新窗口。公开票型标记投票人与投向，裁定标记结果席。 |
| [行动卡](src/ui/TurnCard.svelte) | 多项待办用横排标签切换，展开时保留仍合法的选择。真人报名后可重新展开改选。区分弃权、放弃、退水和交棒，回执超时时显示核对状态。 |
| [聊天](src/ui/Chat.svelte) | 各频道独立保存未读数与草稿。多份协作邀请各用一个标签。发言保留发送时的席位，其他成员离房后仍能辨认原消息。 |
| [AI 管理](src/ui/AiManager.svelte) | 非模态抽屉最宽 680 px。房内优先显示调度名单，低高度时批量操作跟随内容滚动。窄屏从详情返回时焦点回到名单。 |

### 右侧工具栏与图鉴

房间外工具栏常驻右侧，房间内收为短竖线，支持悬停、触屏和键盘展开。一次只打开一个面板，覆盖牌桌时保持聊天与成员列表的阅读位置。Esc 逐层关闭详情、面板，焦点回到原卡或工具入口。收起 AI 管理时结束进行中的连接测试。

[角色图鉴](src/ui/Guide.svelte)使用 `#/table?panel=guide`，模板图鉴使用 `#/table?panel=guide&section=templates`。房间实际可选的板型和配牌由当前游戏服务器提供。

- **新增角色**时一起维护[角色牌表](src/data/roles.ts)、[能力简介](src/data/role-abilities.ts)、[原生技能](src/data/role-skills.ts)、[技能词典](src/data/skills.ts)与[模板表](src/data/templates.ts)。同步更新[协议词典](../src_backend/BACKEND_PROTOCOL.md#catalog)和[规则配牌](../src_backend/src/GAME_LOGIC/RULES.md#配牌)。
- **立绘**放在 `assets/roles/<角色 key>.png`。[牌面组件](src/ui/RoleCardArt.svelte)按 PNG、SVG、WebP 顺序选取，透明人物位于[牌底](assets/card-background.svg)和[金框](assets/card-frame.svg)之间。缺图显示[徽记](assets/table/cards.svg)，未知身份显示[牌背](assets/card-back.svg)。觉醒角色与原版共用立绘，左上角加星月吊章。
- **加载与布局**采用 2∶3 牌面，列表和手牌优先加载缩略图，详情原图就绪后替换。宽屏[详情](src/ui/RoleDetail.svelte)左图右文，宽度不超过 580 px 时上下排列，保留标题和关闭按钮。大厅冷缓存首次可交互的 JS、CSS、SVG 合计预算为 **150 KiB Brotli**。

## 待办

- **观战 AI** 使用独立身份，只接收可见的观战消息和公开事件。赛后评价需标明作者和受众。切换到结算时取消尚未提交的评论。
- **本地朗读**只读本人新收到的公开发言，补发历史保持静默。覆盖切换视角、缺少本地中文语音和手动停止。
- [复盘与导出](src/ui/Replay.svelte)按窗口还原本人可见的记录和历史缺口，区分公开版与指定席位视角。终局翻牌不追溯扩大早先的权限，导出应排除 Key、令牌和鉴权头。
