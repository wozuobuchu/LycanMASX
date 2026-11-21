# LycanMASX

LycanMASX 的游戏服务端提供狼人杀对局，前端开发计划涵盖真人与浏览器托管 AI 同桌。`src_backend/` 包含 C++20 游戏服务端、协议、测试和 CMake 工程，`src_frontend/` 包含 Svelte 前端。两端分别下载依赖、编译和测试，依赖和产物分别放在 `src_backend/build/` 与 `src_frontend/build/` 下。[游戏规则](src_backend/src/GAME_LOGIC/RULES.md) · [后端通信协议](src_backend/BACKEND_PROTOCOL.md) · [前端开发计划](src_frontend/FRONTEND_PLAN.md)

## 后端开发环境

在仓库根目录执行对应平台的命令。已有 `src_backend/build/dependencies/environment.json` 且依赖清单匹配时，可直接编译。构建脚本将 CMake 缓存写入 `src_backend/build/release/cmake/`，服务端输出到 `src_backend/build/release/bin/`。[后端环境、构建与测试说明](src_backend/README.md)

| 操作 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| 下载依赖 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_backend/scripts/download-env.ps1` | `bash ./src_backend/scripts/download-env.sh` |
| 编译 Release | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_backend/scripts/build-release.ps1` | `bash ./src_backend/scripts/build-release.sh` |
| 测试已有产物 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_backend/scripts/test-release.ps1` | `bash ./src_backend/scripts/test-release.sh` |

## 前端开发环境

前端使用 Svelte 5、TypeScript 和 Vite。准备 Node.js 22.13+（22.x）或 24+，以及 `src_frontend/package.json` 指定版本的 pnpm。从仓库根目录分别执行以下命令，每条都可以单独运行。

| 操作 | Windows PowerShell | Linux / macOS Bash |
| --- | --- | --- |
| 下载锁定的依赖 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_frontend/scripts/download-env.ps1` | `bash ./src_frontend/scripts/download-env.sh` |
| 类型检查和 Release 编译 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_frontend/scripts/build-release.ps1` | `bash ./src_frontend/scripts/build-release.sh` |
| 测试已有 Release 产物 | `powershell -NoProfile -ExecutionPolicy Bypass -File ./src_frontend/scripts/test-release.ps1` | `bash ./src_frontend/scripts/test-release.sh` |

首次运行或依赖变更后执行下载脚本。修改源码后先编译，再单独测试。测试读取发布目录中的 HTML，检查挂载点和引用的 JavaScript 文件。要启动本地开发服务，可在已安装依赖的 `src_frontend/` 下运行 `node --run dev`。

| 目录 | 内容 |
| --- | --- |
| `src_frontend/src/` | `main.ts` 为应用入口，`ui/` 放 Svelte 界面，`protocol/` 放游戏协议客户端，`ai/` 放托管调度，`storage/` 放本地存储。 |
| `src_frontend/assets/` | 牌面、徽记等游戏资源。 |
| `src_frontend/scripts/`、`src_frontend/tests/` | 分平台工程脚本和独立测试。 |
| `src_frontend/build/dependencies/` | pnpm 包存储、已安装的包及工具缓存。源码目录中的 `node_modules/` 提供本机依赖链接与包管理器元数据。 |
| `src_frontend/build/dist/` | 可单独部署的静态网页和编译后的资源。 |
