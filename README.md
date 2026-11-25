# LycanMASX

LycanMASX 已支持真人在浏览器中完成狼人杀对局。玩家可以选服注册、建房或加入同服房间、入座准备、发言与行动，结算后可在原房再次发牌。现已验收 27 个内置预设和 1 个自定义板，下一阶段接入首个 AI 参赛席。[前端开发计划](src_frontend/FRONTEND_PLAN.md)

`src_backend/` 是 C++20 游戏服务端，`src_frontend/` 是 Svelte 前端。两端分别下载依赖、编译和测试，各自的 `build/` 保存依赖与产物。[游戏规则](src_backend/src/GAME_LOGIC/RULES.md) · [后端通信协议](src_backend/BACKEND_PROTOCOL.md)

## 在本机玩一局

1. 首次运行时，按下方环境说明准备两端依赖并编译 Release。分别运行前后端的 `run` 脚本，打开 `http://127.0.0.1:5173/`。
2. 在登录页选择游戏服务器，填写昵称并点「注册并进入大厅」。本机默认连接 `ws://127.0.0.1:28471/ws/game`。已有身份可在原标签页恢复登录，也可输入本服的用户 ID 和身份令牌。
3. 房主点「创建房间」，在「配牌与房规」选板。自定义配牌支持 4–16 人。要开四人局，可从「六人明牌场」开始，在「编辑角色张数」中将狼人和平民各减到 1 张，保留预言家和猎人各 1 张，再点「应用配牌与房规」。
4. 其他玩家连接同一服务器，在房间目录点「进入房间」。所有游玩席都有人在线并准备后，房主点「开始发牌」。房主可以入座，也可以观战。各席按本人牌桌提供的发言、投票、技能或决策操作，服务端裁定胜负。结算后可查看参赛名单，重新准备并再开一局。

### 管理员注册与远程登录

在游戏服务器本机打开前端，注册时勾选「注册为管理员」。从另一台电脑也可先运行下面的 SSH 命令，将 `user@game-server` 换成有转发权限的 SSH 账号与服务器地址。

```sh
ssh -N -L 127.0.0.1:38471:127.0.0.1:28471 user@game-server
```

保持隧道打开，在自己电脑的本机前端选择自定义服务器 `127.0.0.1`、端口 `38471` 和 WS，再注册管理员。之后可在其他设备用服务器签发的 UID 和令牌恢复身份。在大厅点击某行的「关房」会立即请求关闭该房间，包括进行中的对局。同机 HTTP 反向代理应为每个上游请求设置 `Forwarded` 或 `X-Forwarded-For`，使后端能够识别代理。

注册还可选择动物头像和 Bot 身份。自动头像随 UID 固定。单局最多 64 回合，第 64 回合结束仍无胜方时判平，随后可重新准备。

## 后端开发环境

在仓库根目录执行对应平台的命令。已有 `src_backend/build/dependencies/environment.json` 且依赖清单匹配时，可直接编译。构建脚本将 CMake 缓存写入 `src_backend/build/release/cmake/`，服务端输出到 `src_backend/build/release/bin/`。[后端环境、构建与测试说明](src_backend/README.md)

| 操作 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| 下载依赖 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_backend/scripts/download-env.ps1` | `bash ./src_backend/scripts/download-env.sh` |
| 编译 Release | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_backend/scripts/build-release.ps1` | `bash ./src_backend/scripts/build-release.sh` |
| 测试已有产物 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_backend/scripts/test-release.ps1` | `bash ./src_backend/scripts/test-release.sh` |
| 后台运行游戏服务端 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_backend/scripts/run.ps1` | `bash ./src_backend/scripts/run.sh` |
| 停止游戏服务端 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_backend/scripts/stop.ps1` | `bash ./src_backend/scripts/stop.sh` |

首次启动前先编译 Release。运行脚本启动已有的 `LycanMASX`，本机 WebSocket 地址为 `ws://127.0.0.1:28471/ws/game`。停止脚本在 Windows 上向游戏服务端的独立控制台发送 Ctrl+C，在 Linux 和 macOS 上发送 SIGTERM，并等待服务退出。

## 前端开发环境

部署默认服务器由 `VITE_GAME_WS_URL` 指定，玩家也可自填地址和端口。构建时可设置 `VITE_GAME_REQUEST_TIMEOUT_MS`（每次发送等待回执的毫秒数，默认 5000）和 `VITE_GAME_REQUEST_MAX_RETRIES`（最多额外重试次数，默认 2，设为 0 关闭重试）。两者均为十进制整数，超时须大于零。修改后重新构建并发布 `src_frontend/build/dist/`。[前端环境变量示例](src_frontend/.env.example)

游戏请求和推送全程异步。只有发起操作的控件在等待受理或拒绝回执时显示加载动画。回执丢失后，客户端先核对服务端状态。若显示「结果未确认」，可点「重新核对」，或在查看当前牌桌后主动结束核对。

前端使用 Svelte 5、TypeScript 和 Vite。准备 Node.js 22.13+（22.x）或 24+，以及 `src_frontend/package.json` 指定版本的 pnpm。从仓库根目录分别执行以下命令，每条都可以单独运行。

| 操作 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| 下载锁定的依赖 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_frontend/scripts/download-env.ps1` | `bash ./src_frontend/scripts/download-env.sh` |
| 类型检查和 Release 编译 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_frontend/scripts/build-release.ps1` | `bash ./src_frontend/scripts/build-release.sh` |
| 普通测试（已有 Release 产物） | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_frontend/scripts/test-release.ps1` | `bash ./src_frontend/scripts/test-release.sh` |
| AI 真实 API 测试（显式运行） | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_frontend/scripts/test-ai-live.ps1` | `bash ./src_frontend/scripts/test-ai-live.sh` |
| 后台运行本地开发服务 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_frontend/scripts/run.ps1` | `bash ./src_frontend/scripts/run.sh` |
| 停止本地开发服务 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_frontend/scripts/stop.ps1` | `bash ./src_frontend/scripts/stop.sh` |

首次运行或依赖变更后执行下载脚本。修改源码后先编译，再单独测试。普通测试需要本机安装 Microsoft Edge，覆盖发布入口、浏览器交互和使用虚构凭据的 AI 模拟测试，全程只访问本机测试服务。要启动本地开发服务，可在已安装依赖的 `src_frontend/` 下运行 `node --run dev`。

前端后台入口在 `http://127.0.0.1:5173/` 提供 Vite 热更新。运行和停止入口可从任意工作目录调用，各自只管理同一项目目录下由脚本启动的实例。重复运行会显示当前 PID，重复停止可正常返回。其他进程占用端口时，启动会报错。每次启动的标准输出和错误日志分别写入对应工程 `build/run/windows/` 或 `build/run/unix/` 下的 `stdout.log`、`stderr.log`。

Windows 前端运行脚本按顺序从当前 `PATH`、Node.js 标准安装目录和当前用户已注册的 Codex 运行时中查找 `node.exe`。

<a id="阶段-1-复测"></a>

### 前端复测

以下命令在 `src_frontend/` 运行。先显式编译所需的 Release 产物，再运行测试。游戏联调需前后端产物和 Microsoft Edge，会在随机回环端口启动 Drogon 测试服务 `game_network_fixture`。整局由网页提交选择，测试时钟加快无人操作的窗口，游戏服裁定胜负。每次整局测试的逐板结果写入 `src_frontend/build/test-results/matches-*.json`。

| 入口 | 操作 |
| --- | --- |
| `node --run test` | 完整普通测试，对应 `test-release` 脚本。覆盖发布入口、协议与动作队列、浏览器交互及模拟 AI 请求。 |
| `node --run test:browser` | 在静态服务器上检验登录入口、复盘入口、四种屏宽的工具栏与键盘交互、48 个角色和 27 个模板。输出未登录访问大厅地址时的冷缓存 Brotli 体积，并验证 AI 面板的模拟请求和清理。 |
| `node --run test:game` | 完整游戏联调。验证四人局配牌与发牌、断线补录、双服身份隔离、抢座、房主转移、各板型整局及回执恢复。 |
| `node --run test:matches` | 单跑 27 个预设和 1 个自定义板，逐板检查正常胜负、冻结名单及再次发牌的新局号。 |
| `node --run test:recovery` | 单跑丢回执、连续发言、换窗重连、关房结算及协作邀请撤销与私聊隔离。 |
| `node --run test:ai:mock` | 单独运行 AI 模拟回归。厂商响应和错误由测试提供，无需 API Key。 |
| `node --run test:live` | 对应 `test-ai-live` 脚本。使用空闲的本机 5173 端口启动开发服务，检查密钥 URL 返回 403。随后用 Edge 从页面依次对 DeepSeek 和 OpenAI 各发起一次真实工具调用，输出浏览器、来源、端点、模型和结果。任一家失败时命令返回非零。 |

自动实测从 `src_frontend/apikey/` 读取两个普通文本文件，文件名分别包含 `deepseek` 和 `openai`，每份仅含对应厂商的一行 Key。手动复测可在开发页或 HTTPS 预览页打开「AI 管理」，选厂商、填模型和临时 Key，点击「测试直连」。OpenAI 使用 Responses API。切换厂商或关闭侧栏会结束当前验证并清空输入。真实调用仅由显式的实测命令或按钮触发。

### 前端目录

| 目录 | 内容 |
| --- | --- |
| `src_frontend/src/` | `main.ts` 为应用入口，`ui/` 放 Svelte 界面，`protocol/` 放游戏协议客户端与动作队列，`ai/` 放厂商适配与直连测试，`storage/` 放本地对局记录。 |
| `src_frontend/assets/` | 牌面、徽记等游戏资源。 |
| `src_frontend/scripts/`、`src_frontend/tests/` | 分平台工程脚本和独立测试。 |
| `src_frontend/build/dependencies/` | pnpm 包存储、已安装的包及工具缓存。源码目录中的 `node_modules/` 提供本机依赖链接与包管理器元数据。 |
| `src_frontend/build/dist/` | 可单独部署的静态网页和编译后的资源。 |
