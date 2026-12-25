# 前端开发指南

浏览器运行 Svelte 5 和 TypeScript，Vite 构建静态页面。首次运行见[本机启动](../README.md#local)。房主使用 AI 的操作见[AI 管理与入房](../README.md#ai)。

[连接与行动](#连接与行动) · [AI 托管](#ai-托管) · [测试](#测试) · [界面交互](#界面交互) · [图鉴](#左侧工具栏与图鉴) · [重构评估](REFACTORING.md) · [待办](#待办)

## 下载环境与本机服务

`download-env` 先在 `build/dependencies/tools/` 和 `PATH` 中查找 `packageManager` 指定版本的 pnpm。缺少时用 npm 安装到项目内，npm 缓存位于 `build/dependencies/npm-cache/`。这一步失败时，请检查 npm 命令和软件源，脚本尚未开始更新项目依赖。

默认模式同时更新运行与开发依赖，更新失败时还原清单和锁文件。删除 `build/` 后，`node_modules` 中可能仍保留指向旧依赖的链接。按锁安装时脚本会跳过 pnpm 的快速判断，重新检查并恢复依赖。两种模式都禁用依赖的安装脚本。

Release 构建先运行 `svelte-check`，通过后再由 Vite 打包。TypeScript 7.1 通过 [tsconfig.json](tsconfig.json) 顶层的 `contentMappers` 加载 `@sveltejs/ts-content-mapper`，检查 `src/` 下的 Svelte 组件。更新 TypeScript 或 Svelte 工具链后，使用更新后的依赖运行 `build-release` 和 `test-release`。

运行脚本以 Vite API 启动独立的本机服务。重复运行会请求首页和入口模块，连续两次失败时只重启通过进程归属校验的实例。服务运行期间没有定时探测。Release 的 `build/dist` 另行验证。

Windows 启动新实例时，脚本先在前端项目目录中通过 `process.execPath` 获取实际的 Node.js 可执行文件路径。使用 Volta 等版本管理器时，这样可以复制项目选用的 Node.js，避免重命名代理程序后启动失败。脚本仅在 `build/run/windows/LycanMASX.Frontend.exe` 缺失或文件哈希不同时更新副本。正在运行的实例沿用启动时的版本。停止服务仍按 PID、启动时间和可执行文件路径核对归属。

排查久置掉线时，先保留实例记录和同目录下的日志，再运行启动脚本。Windows 的实例记录为 `build/run/windows/instance.json`，Linux 和 macOS 为 `build/run/unix/instance`。

`stdout.log` 记录启动时间、PID、Node 版本和 Node 触发退出事件时的退出码，时间使用 UTC。系统强制结束进程时可能没有退出记录。`stderr.log` 保留 Node 原始错误，Windows 下还会记录显式调用 `process.exit()` 的堆栈。重新启动后，上一轮的两个日志带 `.previous` 后缀。`health.log` 只记录启动脚本的 HTTP 探测失败。

## 连接与行动

在构建时配置[环境变量](.env.example)。`VITE_GAME_WS_URL` 指定默认游戏服。[请求设置](request-settings.mjs)中的 `VITE_GAME_REQUEST_TIMEOUT_MS` 默认 6000 毫秒，`VITE_GAME_REQUEST_MAX_RETRIES` 默认 2 次，可设为 0。模型调用另按[托管规则](#为什么这一席没有再请求模型)计数。

真人和每名 AI 各有一条 WebSocket 连接。每席独立保存重连凭据、快照、历史游标和提交队列。用同一浏览器托管多个席位时，排查问题先确定是哪一席、哪一局、哪一窗。

| 要跟踪的行为 | 先看 | 核对什么 |
| --- | --- | --- |
| 选服与恢复身份 | [服务器地址](src/protocol/servers.ts)、[连接](src/protocol/connection.ts)、[GameClient](src/protocol/client.ts) | 切换连接时隔离旧回调。收到 `authenticated` 后，原房间可能仍在绑定，见[重连状态](../src_backend/BACKEND_PROTOCOL.md#connect)。 |
| 牌面与历史 | [RoomFeed](src/protocol/feed.ts)、[本地录像](src/storage/recordings.ts) | 公私快照要配对。两条事件流分别去重，实际保存的游标可能落后于快照水位，见[分页与恢复](../src_backend/BACKEND_PROTOCOL.md#events)。 |
| 真人操作 | [牌桌](src/ui/GameTable.svelte)、[本窗操作](src/ui/table-turn.svelte.ts)、[聊天](src/ui/Chat.svelte) | 从本人 `actions` 读候选、数量和决策 ID。频道权限看 `chat`，技能实例和邀请分开处理。 |
| 提交与核对 | [ActionQueue](src/protocol/actions/queue.ts)、[回执组件](src/ui/ActionReceipt.svelte) | 同席串行提交。回执丢失时先核对快照与历史，旧窗口已失效的动作不能重发。`request_id` 用于关联回执，局内防重依赖 `sequence`。 |

[同步状态](src/protocol/sync.ts)跟随连接和房间。一次 `sync_events` 成功回执只确认读取请求。该次补发的公私两条流版本必须相同且高于回执里的 `after_version`，配对快照也须达到该版本。切换对局或私有流后，旧恢复请求的读取结果失效。[会话历史](src/session/history.ts)和[录像](src/storage/recordings.ts)分别维护接收和落盘进度。重复事件保留首次送达来源，实时序号有缺口时触发补发。同窗公私快照配对期间，已开始的回查仍可读取冻结的记录，后续行动等配对完成。真正补发历史时会中断回查。补发进行中发现的缺口如果晚于本次补发版本，客户端会继续读取，直到补齐或报告恢复失败。

[GameSession](src/session/game-session.svelte.ts)按身份组装[登录](src/session/login.ts)、[重连退避](src/session/reconnect.ts)、[历史合并](src/session/history.ts)与[房间写入核对](src/session/room-management.svelte.ts)。[HumanSession](src/ui/session.svelte.ts)在快照配对后恢复操作，并处理聊天回显。[HostedSeat](src/ai/seat.svelte.ts)同步记录每张配对快照的变化，等该席历史和权限就绪后再恢复匹配窗口、批次和步骤的行动。丢失入房回执时保留待核对的身份。重连确认在大厅才释放，恢复到别的房间则暂停。

[行动证据](src/protocol/actions/evidence.ts)区分序号消耗、选项失效与结果确认。仅凭序号消耗不能认定成功，已消耗的命令不得重发。连续发送相同正文时还要核对独立的聊天回显。手动核对和结束核对入口对真人与托管席均可用。

### 界面文案与模型词表

- UI 使用稳定的页签 ID、技能类别、运行阶段、协议错误码和操作身份。提示可以重名或为空。校验字段和提示清除归属通过原错误对象关联。
- [语言入口](src/i18n/index.ts)统一登记语言枚举、语言自称、固定缩写、词典与具名参数。[词典目录](src/i18n/locales/)中每种语言一个文件，收录界面、图鉴和 AI 词条，业务模块通过入口取词。新增语言时同时登记枚举、名称、缩写和文件，在[构建校验](scripts/catalog-data.mjs)中保持词条、参数与枚举覆盖一致。四套资源随应用加载，运行中切换无需请求语言包。
- [界面语言](src/i18n/ui.ts)默认逐项匹配浏览器偏好，中文先匹配文字系统，再看地区。无法匹配时使用简体中文。手动偏好单独保存在本机，禁止存储时仍可在当前页面改选。[统一选单](src/ui/LanguagePicker.svelte)使用独立覆盖层，界面入口和每个配置的入口分别保存选择。
- [界面图鉴](src/ui/catalog.ts)按当前语言提供响应式视图。被动技能来自[生成器](scripts/catalog-data.mjs)的时机分类，可执行的技能实例由服务端提供。
- [系统提示词与版本](src/ai/prompt/system.ts)、[发言顺序](src/ai/prompt/speech.ts)和[行动提示](src/ai/prompt/options.ts)集中在 `src/ai/prompt/`。[工具策略](src/ai/tool-policy.ts)提供每项工具的基础说明、优先级、阻断和跨窗规则。[工具参数](src/ai/tool-input.ts)按本次候选和人数上下限构造说明及校验规则。
- 模型从[席位词表](src/data/catalog.ts)取词。调用 `observation({language, pair, actions, rows, gap, remaining, recall, feedback, ...})` 时显式传入该席配置语言，保持 Worker、工具说明、反馈、回查和录像使用同一份配置。模型提示版本为 42。回查使用[统一解析](src/ai/context/recall.ts)，例如 `3 号`、`3 號`、`seat 3`、`3番` 查同一席，`public#` 与 `private#` 继续按原流检索。昵称、发言、笔记与厂商诊断保留原文。
- 新增配置时读取界面语言，复制和编辑时读取来源配置。开始游戏后，[配置锁](src/ai/profile-lock.ts)按服务端地址、身份和配置 ID 记录局号、席位身份与版本号。标识中不含密钥。局中重试只能用原配置，模型故障也不能编辑或替换。重新托管时版本不匹配会沿用自动行动，收到本局结束快照才能解锁。不同席独立运行，同席行动队列与批次恢复顺序保持不变。

## AI 托管

1. [调度面板](src/ui/AiDispatch.svelte)通过[托管入口](src/ai/host.svelte.ts)为每个配置建立一个 [HostedSeat](src/ai/seat.svelte.ts)。[配置库](src/ai/profiles.ts)与录像库分开。本机保存的密钥以明文写入 IndexedDB，「仅当前页面」的配置留在内存。
2. [决策输入](src/ai/turn.ts)从该席已收到的公私事件、当前快照和自己的笔记整理任务。Worker 发送请求前若补齐了旧序号，取消旧输入并重新组织本席证据，不占用请求次数。每个回查步骤在开始执行时分别固定公开事件、私有事件和快照版本的上限，恢复未完成的回查时沿用该上限。查[协作邀请重连示例](../src_backend/BACKEND_PROTOCOL.md#协作窗口重连示例)时，注意同一窗有多个 `decision_id`。
3. [调度器](src/ai/scheduler.ts)安排请求。[厂商配置](src/ai/providers.ts)定义模型、地址与思考档位，[模型适配器](src/ai/model-adapters.ts)使用 OpenAI Responses 或 DeepSeek、Qwen、小米 MiMo 的 Chat Completions 接口。模型可一次返回多个工具调用。
4. [参数校验](src/ai/tool-input.ts)忽略多余字段，对缺失或错误的参数给出具体原因。[执行器](src/ai/decision-runner.ts)按[工具规则](#跨窗笔记与执行反馈)逐项核对本席权限、提交并记录结果。录像优先展示游戏行动结果，各项工具的结果见步骤明细。

### 为什么这一席没有再请求模型

| 检查项 | 当前行为 |
| --- | --- |
| [请求次数](src/ai/budget.ts) | 每席每窗最多请求 10 次，连续失败 3 轮也会自动处理剩余行动。工具报错的请求仍计入总次数。已发出的请求可在窗口有效期内返回。 |
| 并发与限流 | 不同席位并行推理，每席独立维护连接、历史和行动队列。同席按序执行，前一条命令核对完成后才能提交下一条。同一调度器按厂商和 API Key 分组，每组最多并发 64 个请求。同一厂商的不同 Key 独立计数。收到 429 时，只有该 Key 下尚未取得并发名额的请求需要等待冷却结束。 |
| 单次请求时限 | 排队占用行动窗口。调度器生成提示词时，`clock.remainingMs` 和请求的 `timeoutMs` 都取窗口剩余时间与 60 秒上限中的较小值。 |
| 可用时间 | 本人行动的普通后续请求、纠错与替换请求需要剩余时间超过 10 秒。首次与已预留的请求仍可在最后 10 秒内发起。工具列表按权限、可用数据和剩余额度生成，倒计时不会隐藏工具。回查、单独记笔记，或有待办时私聊、等待，可为后续行动预留机会。预留仍计入总上限。本人行动最后 10 秒只收到笔记时，保存笔记并直接自动处理剩余行动。 |
| [公开旁听](src/ai/listening.ts) | 警上、白天和 PK 发言期间，有打断或退水权限的旁听席首次收到新证据立即推理。每席从实际发出请求起冷却 20 秒，期间跨发言人合并证据，到期按当前权限处理。无新证据时不请求。轮到本人或阶段结束时清空旁听状态。 |
| 旁听证据与时限 | 他人公开发言、翻牌、出局、候选名单或本席打断及退水权限变化可触发旁听。单纯开窗和交棒不触发。同一决策的续问、纠错和因行动选项变化而发起的替换请求不受冷却限制。剩余时间少于 10 秒时禁止发起任何旁听请求，同轮未处理的证据留到下一窗。 |
| [工具批次](src/storage/batches.ts) | 除 `wait`、`end_speak`、`pass` 外，每类工具每席每窗最多 2 批。同一回复同类工具多次成功只占 1 批，全部失败不占批次。技能实例共用一类，邀请答复共用一类，各协作聊天共用一类，追加、修改和删除笔记共用一类。 |
| [剩余行动](src/ai/automatic-move.ts) | 仅剩交棒或放弃可选技能时直接提交。耗尽请求或达到连续失败上限时，按当前权限交棒、弃权、不竞选、拒绝决策或选择顺时针。必选摄梦和崇拜从合法候选中随机选取。 |
| 同窗恢复 | 重新托管沿用已用请求、剩余批次、预留与回查位置。笔记按局保存，每席最多 16 条，每条最多 200 个 Unicode 码点。 |

公开旁听与私聊的冷却间隔由 [budget.ts](src/ai/budget.ts) 中的 `LISTEN_COOLDOWN_MS` 控制。推理截止时间由 `RETRY_CUTOFF_MS` 控制。单位均为毫秒。

### 夜间讨论和等待

[席位调度](src/ai/wake.ts)按席响应推送，使用同一个计时器复核冷却和加载状态。狼聊与协作毒药私聊在同一夜共用 20 秒冷却，从本席实际发出模型请求时开始计时。新消息不会重新计时。

| 本席状态 | 调度行为 |
| --- | --- |
| 新轮到本人行动，或已提交的原目标离场后服务端重开技能 | 直接允许决策，仍遵守请求次数和时限 |
| 仅发私聊，还有待办，未调用 `wait` | 立即续问完成行动。工具纠错、回查和单独记笔记仍沿用各自的续问规则 |
| 成功调用 `wait`，或处理完行动只剩私聊 | 没有新消息就继续等。倒计时本身不会唤醒席位或触发自动放弃。超时由服务端结算 |
| 收到同窗队友狼聊、可见刀票变化，或当前邀请的同组私聊 | 合并新信息，在冷却到期且窗口、权限与预算仍有效时请求一次。原有待办和预留机会都不能跳过冷却 |
| 重连或重新托管 | 恢复本席已读位置、刀票、等待时的待办和冷却起点。按原命令核对尚未确认的步骤。首次托管的历史只供参考。恢复后，未读狼聊可在同夜的新窗口唤醒一次，协作私聊只在原邀请窗口恢复 |

[私聊记录](src/ai/discussion.ts)按窗口保存上次请求已读的队友消息序号，允许识别迟到的低序号补发。重试和回查续问时可以继续使用上次开放的回复工具，仍需具备相应权限。推理过程中到达的消息仍然有效，自己的回显、重复补发和无权查看的协作消息不会唤醒当前等待。写入较慢的笔记可以继续在后台保存。

[狼刀提示](src/ai/prompt/options.ts)只用于仍可投团队狼刀的狼人。本窗队友已发狼聊、已投刀或明确弃刀时，提示模型本次回复直接投刀，不调用 `wait`。已读的同窗表态仍影响提示。客户端保留模型的工具选择，不代选目标。

例如同一次回复回查 3 次、追加 2 条笔记、公开发言 1 次再交棒，全部成功时使用 1 次请求，回查、笔记和公开发言各扣 1 批。最后一次机会仍有投刀或邀请待办时，会省去私聊。

提示词引导 AI 在一条回复中一次提交所需的多次 `recall`，每次传一个查询。各项结果分别保存在 `feedback.steps` 对应的 `value` 中。收到结果后优先完成行动，避免反复回查耗尽时间。这条建议保留了每窗两批回查的额度。

模型输入中的 `recallPage` 保留最近一次回查的查询词和翻页位置。若 `feedback.steps` 或 `feedback.modelBeforeAutomatic.steps` 已包含该页的事件和快照，前端省略顶层的 `recalled` 和 `recalledSnapshots`。后续批次替换了回查反馈时，这两个字段仍提供最近一页的内容。

自动处理没有待办时，若两处步骤完全相同且包含回查结果，模型输入只保留一份 `steps`。`modelBeforeAutomatic` 仍保留原窗口和错误详情。换窗重试携带的 `previousBatch` 也沿用这一规则，已保存的回执保持完整。

### 跨窗笔记与执行反馈

[工具定义](src/ai/tool-policy.ts)集中指定优先级、执行方式、批次额度分组、失败是否阻断和跨窗权限。新回复和恢复的批次都使用本地规则。[批次执行](src/ai/batch.ts)从小到大排序，同级保留模型返回顺序。阻断项失败后，跳过本批所有剩余调用，已经成功的操作继续有效。

| 优先级 | 工具 | 失败后 | 可跨窗 |
| ---: | --- | --- | --- |
| 0 | `recall` | 继续 | 否 |
| 0 | `append_note`、`update_note`、`delete_note` | 继续 | 是 |
| 1 | `speak` | 停止 | 否 |
| 1 | `faction_chat`、`collaboration_chat_*` | 继续 | 否 |
| 2 | `use_skill_*`、`vote`、`sheriff_candidacy` | 停止 | 否 |
| 2 | `reply_*` | 继续 | 否 |
| 3 | `pass` | 停止 | 否 |
| 4 | `wait` | 停止 | 否 |
| 5 | `end_speak` | 停止 | 否 |

例如同批返回投票、回查、追加笔记时，先回查，再追加，最后投票。回查失败或笔记写入失败都不妨碍投票。投票成功后无需专为回查错误再问一次模型。若仍有待办，可在时间和请求额度内纠错。同批 `wait` 成功时保留等待，错误留给下次正常决策。

换窗时取消尚在推理的旧请求。前端已经收到的笔记属于本局本席，交棒、退水、投票或换阶段后仍按原窗口的额度串行写入。保存较慢时，新窗口可用最后确认的笔记继续行动，写入完成前暂不提供新的笔记工具。[托管检查点](src/ai/decision-recovery.ts)分别保留执行中的批次和已转到后台的笔记写入。刷新或重新托管后，[笔记队列](src/ai/notebook.ts)按原顺序恢复，写完后按原调用索引更新对应步骤。每次写入先在同一 IndexedDB 事务内核对原窗口、批次 ID 和调用索引，命中时直接返回原编号。回执按窗保留，同一批只扣原窗一次额度。

[笔记编号](src/storage/notebook.ts)按本局本席的私有流独立递增。第一次追加得到 1，计数器按无符号 32 位整数回绕，0 也是有效编号。`update_note(note_id, text)` 原位替换并分配新编号，`delete_note(note_id)` 删除指定条目。删除不改变其他编号，清空也不重置计数器。空本只提供 `append_note(text)`，满 16 条时可在同一回复中先删再加。

修改和删除只接受本次提供给模型的编号。例如先修改 4 号，再删除 4 号并追加，第二步的目标已经失效，记录为 `expired`，第三步仍然执行。笔记按编号判断，无需比较版本。新笔记使用独立的存储键，托管检查点和反馈分别使用 `lycan:host:requests:`、`lycan:host:batch:`。旧笔记、旧待写任务和旧托管反馈不迁移，既有账号和对局录像保留。AI 配置和密钥按[配置库 v4 的升级规则](../README.md#ai)单独清理。

单独返回笔记时，以前端收到模型回复的时刻判断是否进入最后 10 秒。写入期间跨过这条时间线，仍保留原有的续问机会。候选人变化需要重新决策时，旧笔记在后台继续保存。重新托管后，按原请求顺序更新尚未写完的笔记所在批次的连续失败次数。

原窗口结束、行动截止或服务端明确判定过期的步骤记作 `expired`，跳过该步并继续。游戏命令未确认时先核对，结果仍不明则停止该批。若快照证明公开发言已消耗序号，只缺少原文回显，允许紧接着的交棒。迟到回执只更正原批次和对应录像，不会重发命令或重复写笔记。慢笔记与行动回执各自到达时立即更正对应步骤。即使笔记尚未写完，第三次行动失败也会触发自动处理。

[连续失败次数](src/ai/decision-feedback.ts)按请求顺序计算。全部成功清零。阻断项失败或所有可判定的调用都失败时加 1，每轮最多加一次。非阻断错误与成功并存时保持不变。只有过期或未确认结果也保持不变。旁听时仍有可用行动且没有选择等待，即使回查与笔记只部分成功，也可以在时限内纠错。同窗迟到的回执按原顺序重算，旧窗更正不影响新窗的请求数、批次额度或失败次数。

### 上警、交棒和退水

1. **上警。** 在 `sheriff_signup` 收到本人 `sheriff_candidacy` 动作后，AI 选择 `true` 报名或 `false` 不上警。服务端回执或本人快照确认后，本席在同一报名窗结束决策，刷新并重新托管时也沿用已确认的选择。结果未明时先核对，明确失败才重试。最后一席表态即可触发换窗。
2. **警上发言。** 多人参选时，AI 先听已发言候选人的原话。轮到本人且有公开发言权限时，用 `speak`（协议 `game_chat`）说明竞选理由、争取选票或回应具体质疑。发完仍想留在警上，可用 `end_speak`（协议 `end_speech`）交给下一位。此前的竞选承诺与公开发言记入各席可见历史。
3. **退水或继续竞选。** 警上发言期间，以及警选 PK 发言期间（`tie_speech` 且 `vote.kind` 为 `sheriff`），候选 AI 听到新证据后可重新评估。本人 `actions` 允许 `standing:false` 时，即使正在听别人发言，也可用 `sheriff_candidacy` 正式退水。在公频说“我退水”只产生聊天记录。退水生效后以新快照核对候选名单，并撤销已失效的发言或结束发言任务。曾上警者退水后仍没有本次警选票，其他有票权的席位按最新 `vote` 候选投票或弃权。[房内动作](../src_backend/BACKEND_PROTOCOL.md#actions)

## 测试

先从仓库根目录[构建 Release](../README.md#build)，再单独运行[前端普通测试](../README.md#development)。浏览器测试使用本机 Edge，模型调用由本地模拟。以下命令在 `src_frontend/` 内执行。

| 范围 | 命令和检查重点 |
| --- | --- |
| 普通测试中的图鉴 | [目录测试](tests/catalog.test.mjs)检查生成产物和文档是否过期。[图鉴校验](tests/guide-catalog.mjs)读取[协议词典](../src_backend/BACKEND_PROTOCOL.md#catalog)和[规则配牌表](../src_backend/src/GAME_LOGIC/RULES.md#配牌)，在浏览器逐张核对牌面、技能、牌序和房规。 |
| 本机联调 | 构建前后端后运行 `node --run test:game`。单独验证真人整局、重连恢复或模拟 AI 逐板对局，分别使用 `node --run test:matches`、`node --run test:recovery`、`node --run test:ai:boards`。 |
| 录像清理 | `node --run test:recordings` 需要桌面环境，使用隔离的 Edge 配置和虚构录像，包含长时间占用录像库的场景。 |

### 联调并发与选板

四个入口共用[联调脚本](scripts/test-game.mjs)。默认最多同时执行 4 个测试用例，所有文件共用这个上限。不同用例复用一个 Edge 进程，各自创建浏览器上下文、本地网页服务和独立游戏服，账号、存储与模型拦截互相隔离。每席提交顺序和游戏内的超时规则保持不变。

需要等待或判断当前阶段时，用 [readGameWindow](tests/game-server.mjs) 一次读取房间号、局号和窗口号，再把这次观察的结果传给 `server.advance(view)`。后端测试夹具只在原窗口仍有效时推进时钟，已切窗时返回 `false`。更新夹具后需要重新构建后端。

- `LYCAN_TEST_CONCURRENCY` 接受正整数。排查时序问题或内存不足时可设为 `1`。提高并发会同时打开更多标签页，单项测试可能变慢。
- `LYCAN_TEST_PRESETS` 可指定逗号分隔的板型标识，例如 `six_player_open,standard,custom`。它只筛选真人与 AI 的逐板对局，完整联调中的对话、房间、协议和恢复用例仍会执行。全量验证前清除该变量。
- [真人整局](tests/game-match.test.mjs)最多分两组，每组用一名房主和十二个玩家页面，逐板验证结算与重新发牌。窗口切换后立即继续，若 140 毫秒后仍在原窗才推进测试时钟。结果按请求顺序汇总到 `build/test-results/matches-*.json`，用 `group` 和 `game` 区分不同游戏服的对局。
- [AI 逐板对局](tests/game-ai-boards.test.mjs)每套板型单独调度，结果写入 `build/test-results/ai-board-<板型>.json`。重复指定同一板型时，按请求顺序为后续报告添加 `-2`、`-3` 等后缀。

只调试一个对话场景时，可直接运行对应文件，例如 `node --experimental-strip-types --test tests/ai-dialogue/listening.mjs`。全部对话场景仍可通过 [game-ai-dialogue.test.mjs](tests/game-ai-dialogue.test.mjs) 运行。

### 可选的厂商实连

以下入口会读取本机密钥并产生付费请求。构建、普通测试和本机游戏联调与它们分开。

- 从仓库根目录运行 `./src_frontend/scripts/test-ai-live.ps1` 或 `bash ./src_frontend/scripts/test-ai-live.sh`。可追加 `--provider qwen` 或 `--provider xiaomi` 只测一家。
- [连通性测试](tests/live-probe.mjs)从 `apikey/` 读取每家单独的一行 Key。DeepSeek 和 OpenAI 文件名分别包含 `deepseek`、`openai`，各匹配一个文件。Qwen 和小米 MiMo 分别使用 `testkey_qwen.txt`、`testkey_xiaomi.txt`。
- `node --run test:live` 默认测试 DeepSeek 和 OpenAI。指定 `-- --provider qwen` 或 `-- --provider xiaomi` 可测试对应模型的思考开关。`node --run test:live -- --parallel` 检查四家能否在同一次回复中发言并交棒。
- [真实整局](tests/live-match.mjs)使用 `node --run test:live:match`，警选场景用 `node --run test:live:election`。判断警选覆盖时，分别查看报名、警上发言、正式退水、警下票权和投票回执。模型可能全程不退水，正常终局也可能未覆盖全部场景。

## 界面交互

- 四个视图的顶栏与浏览器标签页按当前界面语言显示同一个游戏名称。主导航和图鉴分类标明当前页，侧栏工具标明展开状态。窄屏只显示[图标](src/ui/Icon.svelte)时保留可访问名称。首屏只使用本机字体。[碎镜场景](src/ui/effects/MirrorScene.svelte)复用两张角色 WebP，≤700 px 加载 384 px 版本，其余加载 640 px 版本，合计预算分别为 160 和 320 KiB。视口 ≥1680 px 或 ≥960 px 且像素比 ≥1.5 时，在两张基础图就绪后用浏览器空闲时间升级到 1024 px WebP。升级失败保留基础图，首屏 WebP 失败则回退原立绘。SVG 裁切和反射复用同一图像，减少动态效果时停用持续动效及指针跟随。
- [导航和选项卡](src/ui/navigation.css)共用透明底色和四角标记。主导航、图鉴分类、AI 管理、聊天频道和行动待办根据各自的 ARIA 状态突出当前项。标记绘制在点击区域内，切换时不改变文字宽度或牌桌位置。顶栏保留单行高度，视口宽度达到 900 px 时在最右侧显示[前端版本](src/data/version.ts)。
- 主按钮、关闭按钮和侧栏工具在桌面与窄屏均提供至少 44 × 44 px 的点击区域。正常按钮文字与背景的对比度至少为 4.5:1，键盘焦点轮廓与相邻底色至少为 3:1。焦点、选中、禁用和提交中状态应能区分。

### 语言切换与布局验证

侧边栏的 `LANG` 按钮与帮助、图鉴和 AI 管理共用 `.tool-item` 样式。界面和 AI 选单使用固定缩写，只有界面选单提供 `AUTO`。视口高度不足 282 px 时隐藏选单标题，保留每项 44 px 的触控高度。

以 `b1b2fe4` 的简体中文短昵称界面为基线。在相同视口和对局状态下，组件的坐标、尺寸和点击区域必须保持不变。优先使用明确的列宽和行高。需要沿用旧版文字占位时，[Caption](src/ui/components/Caption.svelte) 在当前字号下按简体中文参考值占位，内部译文脱离文档流。长昵称允许显示省略号，保留完整名称供查询。阅读区内的长说明允许滚动。

[浏览器入口](tests/browser.test.mjs)分别加载导航、封面、图鉴、牌桌和[语言回归](tests/browser/languages.mjs)。固定计时器后比较同一页各语言的布局，严格比较时向 `sampleCourt` 传 0。新增布局优先用协议 ID 或稳定选择器定位。[模型回归](tests/ai-turn/languages.mjs)在本机拦截请求，检查四语交叉组合与配置隔离。

### 各视图的操作要求

| 视图 | 修改时要保留的行为 |
| --- | --- |
| [登录](src/ui/Login.svelte)和[大厅](src/ui/Lobby.svelte) | 保留选服、注册、恢复登录和凭据登录入口。首次打开[封面](src/ui/cover/Cover.svelte)可进入登录或通过左侧工具看图鉴，满足条件时自动恢复已有会话。昵称旁保留完整 UID，服务器地址允许换行。 |
| [头像选择](src/ui/AvatarPicker.svelte) | 普通头像按 UID 自动选取或由玩家指定。勾选 Bot 后可选模型头像，取消勾选保留已选头像。新增头像保持[已保存的编号](src/data/avatars.ts)稳定。 |
| [房间配置](src/ui/Configuration.svelte)和[配牌](src/ui/TableDeck.svelte) | 目录区分可入座、仅观战和已满。开局前允许编辑，张数超出 4–16 时禁用提交。开局后展示发牌时的配置。 |
| [牌桌](src/ui/GameTable.svelte)和[座位](src/ui/TableSeat.svelte) | [议庭](src/ui/table/MirrorCourt.svelte)两翼按席号递增，9 席起在议庭净宽达到 860 px 时每翼分两列。底部[个人操作区](src/ui/table/PlayerDock.svelte)展示底牌、私有知识和行动，空闲时同一块区域展示最近操作或存活数。右侧未读窄签展开聊天浮窗，可固定，收起保留同一局的 Chat 实例。观战名单支持悬停预览和点击固定。两种浮窗均不参与席位分栏。选人不能遮挡身份和席位状态，成员管理入口与选座分开。 |
| 窄屏牌桌 | 容器净宽小于 900 px 时，席位分 2–4 列独立滚动，底牌和聊天改用抽屉。日月镜通常在上方，行动区在下方。视口高度不超过 560 px 且容器净宽至少 530 px 时，日月镜和行动区移到左列，右列显示播报和席位。 |
| [法官播报](src/ui/judge-events.ts) | 公开播报使用[非对称横幅](src/ui/JudgeBanner.svelte)，叠在[日月镜](src/ui/table/CelestialMirror.svelte)上方，私有消息仅进入个人操作区，标明「仅你可见」。动画期间仍可操作新窗口。[播报队列](src/ui/judge-playback.ts)按事件自身的窗口号核对开窗提示，公私事件分别使用对应的快照水位。结算后跳过已隐藏的开窗提示和私有记录，继续按顺序播放公开结果。[投票连线](src/ui/table/BallotLinks.svelte)仅使用当前公开播报中已投出的票，不从私有行动或匿名结果反推。席位和结算只渲染本席快照可见的身份，发牌翻转跟随实时首夜播报。 |
| [行动卡](src/ui/TurnCard.svelte) | 行动区常驻，底牌技能与待办标签只切换操作，保留仍合法的草稿。警长报名以本席快照的 `submitted` 高亮当前选择，服务端允许时可直接改选。行动、回执和等待共用原来的位置。有待办时优先显示操作，无待办时根据本窗提交记录显示结果。正式退水没有提交记录，需核对回执所属窗口与警选阶段。回执未确认时保留核对入口。 |
| [聊天](src/ui/Chat.svelte) | [聊天浮窗](src/ui/table/chat.css)的频道标签在输入框左下方等宽排列，溢出时横向滚动，发送按钮独立靠右。各频道独立保存未读数与草稿。[自动收放](src/ui/chat-attention.ts)只接收当前可见频道，按消息 ID 去重，忽略初始快照、补发、本人回显与系统事件。新的未答决策只收起一次，可手动重开。已提交后的改投、发言与遗言不触发强制收起。可选的插话技能在主动选中时才优先。待办清空时重新检查未读和频道权限。多份协作邀请各用一个标签。发言保留发送时的席位，其他成员离房后仍能辨认原消息。真人发言丢失回执时，`HumanSession` 在核对结果不明或历史合并后，调用 `ActionQueue.confirmChatEcho` 检查同局同流的发送人、原窗口、频道、文本和独立消息序号。此步骤只确认匹配回显，不发起重试。`submitChat` 返回本地提交 ID。`HumanSession` 收到成功回执或核对到回显后，只清除 ID 匹配的草稿。等待期间重新输入的相同文字也会保留。 |
| [AI 管理](src/ui/AiManager.svelte) | 非模态抽屉最宽 680 px。房内优先显示调度名单，低高度时批量操作跟随内容滚动。窄屏从详情返回时焦点回到名单。 |

[真人会话](src/ui/session.svelte.ts)从快照提取[频道与发送权限](src/ui/chat/channels.ts)，在内存中按频道保存已读位置和草稿，从复盘回桌或自动重连到同一局时沿用。结算保留公开记录的已读位置，切回全房聊天时清空草稿。切换房间、局号、身份或私有流时两者都重置。

[消息分组](src/ui/chat/history.ts)同时检查公私流与可见频道。[聊天列表](src/ui/chat/viewport.svelte.ts)在宽窄屏间复用，读者上翻时保留阅读位置，主动切换频道时滚到末尾。[浮层控制](src/ui/overlays.ts)让浏览器优先关闭原生模态框或弹出层，再按工具栏、观战名单、聊天的顺序处理 Esc。只有焦点在聊天内时，Esc 才会收起桌面聊天。[手牌和聊天](src/ui/table/sheets.svelte.ts)共享同一个窄屏抽屉状态。

[牌桌测量](src/ui/table/layout.ts)从标题栏读取[容器查询](src/ui/table.css)设置的 `--table-compact`，避免脚本对小数宽度取整。[倒计时](src/ui/table/clock.ts)与[播报订阅](src/ui/judge-playback.ts)在页面隐藏时暂停，恢复后依据当前截止时间和事件源更新。[席位](src/ui/table/seats.css)与[个人操作区](src/ui/table/dock.css)各自维护外观，[牌桌分层样式](src/ui/table/layers.css)固定播报区域、席位高度和个人操作槽。开局条件用原生弹出层，公共横幅放在席位区上方，私人结果放在个人浮卡。技能选择记录留在私有知识中，由行动卡显示提交反馈，查验结果等新信息仍独立播报。日月镜的裁切、银边、倒计时和准备状态共用一条路径，桌面和窄屏各有一套轮廓。席位的银边、头像与私有标记独立定位，命中区域和装饰层分离。结算、提示、私有记录浮在牌桌上。新增动效时，使用[房间联调工具](tests/room-browser.mjs)的 `sampleCourt` 逐帧核对席位、按钮位置和滚动尺寸，允许 1 CSS px 的舍入差异。

[房规编辑器](src/ui/Configuration.svelte)复用服务端目录和现有规则键。头部与总数栏固定，中段独立滚动。警长关闭后禁用吞徽规则，服务端返回字段错误时展开对应区域并聚焦。新增房规需要同时检查分组、规则名称、协议映射和模板测试。

### 左侧工具栏与图鉴

工具默认收起，桌面左侧入口与右侧聊天入口对称居中，宽度不超过 700 px 时工具移至左上角，支持悬停、触屏和键盘展开。一次只打开一个面板，覆盖牌桌时保持聊天与成员列表的阅读位置。Esc 逐层关闭详情、面板，焦点回到原卡或工具入口。收起 AI 管理时结束进行中的连接测试。

[角色图鉴](src/ui/Guide.svelte)使用 `#/table?panel=guide`，模板图鉴使用 `#/table?panel=guide&section=templates`。服务器的 `template_catalog` 回执决定房间实际可选的角色和板型。已知条目按后端枚举值排列，未知键保留在末尾。配牌页、大厅和牌桌通过 [game-labels.ts](src/ui/game-labels.ts) 查询本地词典，未知 key 原样显示。连接旧版服务器时也只读取目录项的 key。

- **规则数据**只改[后端定义](../src_backend/src/GAME_LOGIC/ENGINE.md#静态技能与角色)。构建后端后，在 `src_frontend/` 运行 `node --run catalog:update`，将当前编译结果发布到[公开目录](../docs/game-catalog.json)并刷新两份 Markdown 的表格。普通构建只写 `build/`，不会自动覆盖已提交的文档。将更新后的目录与文档一起提交。
- **编号和顺序**来自公开目录的 `enumId`，分别对应 `RoleId`、`SkillId` 和 `TemplateId`。[生成器](scripts/catalog-data.mjs)按编号检查连续性并排列条目，[前端目录](src/data/catalog.ts)为每类条目提供键和编号的双向查询。索引 0 无效。图鉴、牌桌和 AI 共用这套顺序。网络、录像和模型仍使用字符串键。同技能的实例按 `skill_instance_id` 区分。
- **图鉴文案**分别维护在[简体中文](src/i18n/locales/zh-Hans.ts)、[繁體中文](src/i18n/locales/zh-Hant.ts)、[英文](src/i18n/locales/en.ts)和[日语](src/i18n/locales/ja.ts)文件中。简体中文是规则文档的文案来源。`roleText` 填写角色名、简介和参考玩法，`skillText` 填写技能名和效果，`presetNames` 填写预设名。复制特例和补充裁定可分别在 `copyNote` 和 `ruleNote` 里补充，这两项只进入规则文档。文案文件中的条目顺序不影响图鉴。只改文案时运行 `node --run catalog:docs` 刷新表格。
- **生成与使用**。前端构建在类型检查之前校验公开目录、四语文案和 SVG 符号，把规则和索引写入 `build/catalog.ts`，Vite 开发服务启动时也会生成。无需编译本机后端或连接服务器。图鉴和牌桌读取[显示图鉴](src/ui/catalog.ts)，AI 使用[原始角色与技能词表](src/data/catalog.ts)。
- **新增角色和技能**。新角色还需在 [cards.svg](assets/table/cards.svg) 添加同名徽记，在 [palette.ts](src/ui/guide/palette.ts) 的 `roleTone` 指定配色。新技能沿用已有时机和提交参数时，界面和 AI 从服务端给出的可用行动生成选项。[glyphs.svg](assets/table/glyphs.svg) 的同名技能图标自动识别，缺图回退问号。新增触发时机需同步[目录分类](scripts/catalog-data.mjs)。若引入新的参数或私有事件，还需核对[行动校验](src/protocol/actions/rules.ts)、[模型工具](src/ai/tool-input.ts)、[可见字段](src/ai/context/visibility.ts)和[界面反馈](src/ui/judge-events.ts)。
- **立绘**放在 `assets/roles/<角色 key>.png`。[牌面组件](src/ui/RoleCardArt.svelte)按 PNG、SVG、WebP 顺序选取，保留原始瞳色和透明度，分层绘制[牌底](assets/card-background.svg)、人物和[牌框](assets/card-frame.svg)。缺图显示[徽记](assets/table/cards.svg)，未知身份显示[牌背](assets/card-back.svg)。觉醒角色与原版共用立绘，另加觉醒标识。图鉴用文字标明阵营。
- **加载与布局**采用 2∶3 牌面，列表使用 160 px 缩略图，底牌立绘按需加载 384 px 版本并保留缩略图回退，详情原图就绪后替换。[图鉴详情](src/ui/guide/CharacterGallery.svelte)在宽度大于 700 px 时采用左右分栏。左右键、触摸或头像带翻页，Esc 原位返回，[配牌](src/ui/DeckCards.svelte)复用同一舞台，传入底部操作区后禁用翻页与滑动，锁定始终绑定打开时的角色和副本序号。大厅冷缓存首次可交互的 JS、CSS、SVG 合计预算为 **150 KiB Brotli**。
- **立绘取景**由 [palette.ts](src/ui/guide/palette.ts) 统一维护。图鉴详情与个人底牌允许立绘伸出装饰边框，按原图高度的比例在 `topMargin` 中记录人物上方的透明留白，默认值为 0。替换立绘时同步检查头像带的眼睛位置 `eyes` 和强调色 `roleTone`。

### 素材与主题维护

- [封面](src/ui/effects/MirrorScene.svelte)用单帧内最新指针坐标控制视差，进退场只改变前景标题、局部碎片和表单。保持整屏镜头、背景亮度和角色纹理稳定。高清图解码完成并避开进退场后再切换。图鉴舞台的徽记共用聚合和扫光动画，缺图时以舞台中心定位，目录缩略图保持静止。
- [碎镜背景](src/ui/scenes/PrismBackdrop.svelte)由大厅、牌桌、复盘按需共用，以透明切面、银边、绯红小片和局部网点组成。环境只读取昼夜计数，山谷和狼留在桌心，面板覆盖或页面隐藏时暂停持续动画。

- [全局主题](src/ui/app.css)统一登录与牌桌配色。主操作使用冰银底 `--silver` 和深色字 `--on-silver`，两侧入口使用 `--tab-glass`，次级按钮使用 `--control`。烟青背景上的文字使用 `--on-canvas`，普通玻璃 `--glass`、浮窗衬底 `--sheet` 和输入底色 `--field` 上的正文使用 `--ink`。标题点阵使用 `--veil`。底牌、私有知识和图鉴详情从角色色派生 `--role-ink` 和 `--role-wash`。正文区域避免叠加点阵。[栏目标题](src/ui/components/SectionTitle.svelte)提供中英文层次。[牌桌样式](src/ui/table.css)随牌桌按需加载。应用只使用本机字体和打包资源。
- [日月镜演出](src/ui/table/EventStage.svelte)仅通过公开播报加载亮牌立绘。发言头像取公开参与者，发牌飞向席位的图像使用统一牌背。过期阶段及已结束的发言由 [publicCue](src/ui/judge-playback.ts) 过滤，原播报和聊天记录保留。动画均不参与行动、时间计算或服务器时限。触发减少动态效果时保留文字和静态构图，持续动画跟随页面可见性。
- [场景](src/ui/scenes/)采用原创漫画淡彩矢量图。`ValleyScene` 只生成一份山谷与钟楼路径。天光、窗灯、月相与薄雾独立变化，日夜共用坐标系。`ArchiveScene` 在同一座山谷前叠加拱窗、窗光和地面，按视图取景。每个实例独立生成 SVG 引用 ID，多个场景可同时显示。
- [回归测试](tests/browser.test.mjs)验证首屏包体、离线图鉴、绘制像素、焦点、头像带与失败回退。[实局验证](tests/game-room.test.mjs)按[房间场景](tests/game-room/)拆分，覆盖投票连线、发牌、查验权限、低宽度操作和结算。改动后应分别运行 Release 构建、普通测试，并使用本机游戏夹具验证实际对局。

## 待办

- **观战 AI** 使用独立身份，只接收可见的观战消息和公开事件。赛后评价需标明作者和受众。切换到结算时取消尚未提交的评论。
- **本地朗读**只读本人新收到的公开发言，补发历史保持静默。覆盖切换视角、缺少本地中文语音和手动停止。
- [复盘与导出](src/ui/Replay.svelte)按窗口还原本人可见的记录和历史缺口，区分公开版与指定席位视角。终局翻牌不追溯扩大早先的权限，导出应排除 Key、令牌和鉴权头。
