# LycanMASX

LycanMASX 的游戏服务端提供狼人杀对局，前端开发计划涵盖真人与浏览器托管 AI 同桌。`src_backend/` 包含 C++20 游戏服务端、协议、测试和 CMake 工程，`src_frontend/` 包含 Svelte 前端。两端分别下载依赖、编译和测试，依赖和产物分别放在 `src_backend/build/` 与 `src_frontend/build/` 下。[游戏规则](src_backend/src/GAME_LOGIC/RULES.md) · [后端通信协议](src_backend/BACKEND_PROTOCOL.md) · [前端开发计划](src_frontend/FRONTEND_PLAN.md)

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

前端使用 Svelte 5、TypeScript 和 Vite。准备 Node.js 22.13+（22.x）或 24+，以及 `src_frontend/package.json` 指定版本的 pnpm。从仓库根目录分别执行以下命令，每条都可以单独运行。

| 操作 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| 下载锁定的依赖 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_frontend/scripts/download-env.ps1` | `bash ./src_frontend/scripts/download-env.sh` |
| 类型检查和 Release 编译 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_frontend/scripts/build-release.ps1` | `bash ./src_frontend/scripts/build-release.sh` |
| 测试已有 Release 产物 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_frontend/scripts/test-release.ps1` | `bash ./src_frontend/scripts/test-release.sh` |
| 后台运行本地开发服务 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_frontend/scripts/run.ps1` | `bash ./src_frontend/scripts/run.sh` |
| 停止本地开发服务 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_frontend/scripts/stop.ps1` | `bash ./src_frontend/scripts/stop.sh` |

首次运行或依赖变更后执行下载脚本。修改源码后先编译，再单独测试。测试读取发布目录中的 HTML，检查挂载点和引用的 JavaScript 文件。要启动本地开发服务，可在已安装依赖的 `src_frontend/` 下运行 `node --run dev`。

前端后台入口在 `http://127.0.0.1:5173/` 提供 Vite 热更新。运行和停止入口可从任意工作目录调用，各自只管理同一项目目录下由脚本启动的实例。重复运行会显示当前 PID，重复停止可正常返回。其他进程占用端口时，启动会报错。每次启动的标准输出和错误日志分别写入对应工程 `build/run/windows/` 或 `build/run/unix/` 下的 `stdout.log`、`stderr.log`。

Windows 前端运行脚本按顺序从当前 `PATH`、Node.js 标准安装目录和当前用户已注册的 Codex 运行时中查找 `node.exe`。

### 阶段 1 复测

在 `src_frontend/` 运行以下命令。两个浏览器测试入口均使用本机安装的 Microsoft Edge，测试结束时会关闭自己启动的浏览器和服务。

| 入口 | 操作 |
| --- | --- |
| `node --run test:browser` | 对已有 Release 产物启动普通静态服务器。验证四个视图、1100／320／360 像素工具栏和键盘操作，对照仓库词典及配牌表核验 48 个角色、27 个模板。输出大厅冷缓存 Brotli 体积，并以模拟凭据验证厂商请求和关闭面板时的清理。 |
| `node --run test:live` | 使用空闲的本机 5173 端口启动开发服务，检查密钥 URL 返回 403。随后用 Edge 从页面依次对 DeepSeek 和 OpenAI 各发起一次真实工具调用，输出浏览器、来源、端点、模型和结果。任一家失败时命令返回非零。 |

自动实测从 `src_frontend/apikey/` 读取两个普通文本文件，文件名分别包含 `deepseek` 和 `openai`，每份仅含对应厂商的一行 Key。手动复测可在开发页或 HTTPS 预览页打开「AI 管理」，选厂商、填模型和临时 Key，点击「测试直连」。OpenAI 使用 Responses API。切换厂商或关闭侧栏会结束当前验证并清空输入。真实调用仅由显式的实测命令或按钮触发。

登录、大厅、牌桌和复盘可分别通过 `/#/login`、`/#/lobby`、`/#/table`、`/#/replay` 直接打开。静态服务器的发布根目录为 `src_frontend/build/dist/`。登录页使用 `VITE_GAME_WS_URL` 展示公开的游戏服务器地址，配置示例见 [前端环境变量示例](src_frontend/.env.example)。[阶段 1 验收记录](src_frontend/FRONTEND_PLAN.md#阶段-1-验收记录)

| 目录 | 内容 |
| --- | --- |
| `src_frontend/src/` | `main.ts` 为应用入口，`ui/` 放 Svelte 界面，`protocol/` 放游戏协议客户端，`ai/` 放托管调度，`storage/` 放本地存储。 |
| `src_frontend/assets/` | 牌面、徽记等游戏资源。 |
| `src_frontend/scripts/`、`src_frontend/tests/` | 分平台工程脚本和独立测试。 |
| `src_frontend/build/dependencies/` | pnpm 包存储、已安装的包及工具缓存。源码目录中的 `node_modules/` 提供本机依赖链接与包管理器元数据。 |
| `src_frontend/build/dist/` | 可单独部署的静态网页和编译后的资源。 |
