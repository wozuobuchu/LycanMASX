# 后端开发指南

首次运行请按[环境下载](../README.md#setup)、[Release 构建](../README.md#build)、[本机启动](../README.md#local)操作。这里说明依赖选择、线程边界和验证方法。客户端字段查[通信协议](BACKEND_PROTOCOL.md)，局内规则查[配牌与裁定](src/GAME_LOGIC/RULES.md)，跟一条命令读代码从[对局引擎](src/GAME_LOGIC/ENGINE.md)开始。

[环境依赖](#环境依赖) · [构建与调试](#构建与调试) · [请求如何进入房间](#请求如何进入房间) · [断线与关闭](#断线与关闭) · [测试](#测试) · [性能测量](#性能测量) · [重构顺序](REFACTORING.md#建议重构顺序)

## 环境依赖

C++20 工程使用 CMake 3.21+、Ninja 和 Git。系统工具需预先安装。

| 平台 | 额外准备 |
| --- | --- |
| Windows | Visual Studio 或 Build Tools 的 C++ 桌面开发组件及 Windows SDK。PowerShell 脚本通过 `vswhere` 定位并加载 MSVC。 |
| Linux | 支持 C++20 的 GCC 或 Clang，`curl`、`zip`、`unzip`、`tar`、`make`，以及下列 Unix 工具。 |
| macOS | Xcode Command Line Tools 和下列 Unix 工具。 |

Linux 和 macOS 都需要 `pkg-config`、`autoconf`、`automake`、`libtool` 和 Perl。Bash 脚本先检查 `PATH` 中 Perl 的 `IPC::Cmd`、`FindBin`、`Time::Piece` 模块。Fedora 最小安装缺失时可执行 `sudo dnf install perl-IPC-Cmd perl-FindBin perl-Time-Piece`。

### 哪些操作会改变依赖

- 显式运行 `download-env` 时，[下载脚本](scripts/download-env.cmake)更新项目自己的 vcpkg，解析一次 Drogon 默认分支的 HEAD，并从本次端口生成指定完整 SHA 的 overlay。其他版本由同一份端口树决定。[清单](vcpkg.json)按组件选择 Boost，另含 curl、Drogon 与 nlohmann-json。
- 排查版本差异时查看 `build/dependencies/environment.json` 中的 `vcpkgCommit`、`drogonCommit`、triplet 和清单哈希。Drogon 的端口版本号不能定位实际源码。安装失败时检查就绪标记，修复原因后重新运行下载脚本。下载和缓存默认位于 `build/dependencies/`，自定义二进制缓存沿用 `VCPKG_BINARY_SOURCES`。
- 默认 triplet 取系统架构和平台。静态 Windows x64 示例为 `./src_backend/scripts/download-env.ps1 -Triplet x64-windows-static`。Bash 脚本的第一个参数为 triplet。Linux 和 macOS 选择编译器时，下载和构建使用相同的 `CC`、`CXX`。更换编译器或 triplet 后重新准备依赖并使用干净的 `build/release/`。
- [工具链](cmake/dependencies-toolchain.cmake)关闭 `VCPKG_MANIFEST_INSTALL`。常规构建与测试只读已安装的依赖。新增依赖先改清单，再在 [CMakeLists.txt](CMakeLists.txt) 里用 `find_package` 和导出目标传给相应 target。Drogon 通过 Trantor 传递 OpenSSL。新增源文件也要显式列入目标。

## 构建与调试

已初始化工具链时，可在 `src_backend/` 下直接使用 [CMake 预设](CMakePresets.json)。

```bash
cmake --preset release
cmake --build --preset release --parallel
```

二进制放在 `build/release/bin/`，缓存、编译数据库和 CTest 结果放在 `build/release/cmake/`。个人预设放在已忽略的 `CMakeUserPresets.json`。Windows 动态库由 vcpkg 集成复制到可执行文件目录。

用 VS Code 打开仓库根目录，首次运行 **Dependencies: Download Environment**。**Ctrl+Shift+B**（macOS 为 **Cmd+Shift+B**）只执行 Release 构建。运行和测试分别选 **Run Game Server (Release)** 与 **CMake: Test Release**。CMake Tools 选择 `release`，首次配置因缺少依赖失败时，下载完成后重新执行 **CMake: Configure**。

[ServerOptions](src/GAME_NET/game_server.hpp) 设置监听地址、I/O 线程数及停机期限，默认监听 `0.0.0.0:28471`。用本机 `ws://127.0.0.1:28471/ws/game` 联调，公网入口见[部署教程](../README.md#deploy)。游戏端口仅接受符合[握手检查](src/GAME_NET/websocket_handshake.cpp)的升级请求，静态页面由前端服务提供。

**Drogon 和 Trantor 的默认日志通道保持关闭**，避免同步输出阻塞业务线程。对局异常在所属 worker 上读 [Game::last_failure()](src/GAME_LOGIC/ENGINE.md#故障定位)。

## 请求如何进入房间

```mermaid
flowchart TD
    Client[WebSocket 客户端] --> IO[I/O 线程校验连接与消息]
    IO -->|注册、重连、建房、入房、注销| Control[主 EventLoop 的会话队列]
    Control -->|创建或恢复成员| Queue[目标房间的请求队列]
    IO -->|已有成员的房间操作| Queue
    Control --> Directory[房间目录]
    Directory -. 大厅摘要和弱引用 .-> IO
    Queue --> Worker[所属 worker 独占房间]
    Worker --> Room[RoomContext 校验成员和权限]
    Room --> Game[GameContext 解析行动并调用 Game]
    Game --> Sync[同步层按受众生成快照和事件]
    Sync --> Mail[连接邮箱]
    Room -->|回执| Mail
    Mail -->|检查连接代次| IO
    IO --> Client
```

**从一条房内请求跟代码**，先看 [GameServer](src/GAME_NET/game_server.cpp)，再看 [run_room_tick_](src/GAME_RT/olroom_model_gamethreadmachine.hpp) 的三个调用。

1. [process_tick_](src/GAME_RT/olroom_model_roomcontext.cpp) 维护成员，失效的游玩席按座号送入规则核心。
2. `process_request_` 逐条复查阶段、成员与权限。[GameContext](src/GAME_LOGIC/game_context.cpp) 把可信身份、房间和时间交给规则核心。每个 tick 最多取 256 条请求。每次进入[对局主循环](src/GAME_LOGIC/rules/flow.cpp)另计 128 步上限。
3. [submit_settlement_events_](src/GAME_RT/olroom_model_roomcontext.hpp) 经 `GameContext::advance_time` 检查到期窗口，调用[同步发布](src/GAME_SYNC/publication.cpp)，最后更新房间摘要。[投影](src/GAME_SYNC/projection.cpp) 从行动规则取得菜单，按本人可见范围构造私有视图。协议里的确认、分页和续读见[事件与恢复](BACKEND_PROTOCOL.md#events)。

### 谁能写哪些数据

| 所属线程 | 写入范围和调度 |
| --- | --- |
| 主 EventLoop | [会话服务](src/GAME_NET/session_service_impl.hpp)独占会话目录。每 10 ms 处理至多 256 条控制请求和 256 条待办。控制队列容量 1024。 |
| 房间 worker | 8 个 worker 各持有至多 8 间房。每房一个容量 1024 的多生产者、单消费者队列。成员、席位、房主、对局和日志只在所属 worker 变更。 |
| 连接所属 I/O loop | 维护连接绑定和选房结果，消费[端点邮箱](src/GAME_NET/game_protocol.hpp)。每轮最多检查 256 条连接、发送 256 帧，每连接最多 16 帧、32 KiB。 |

主循环每秒采样房间摘要，经每个 I/O loop 独立的 `spsc_value` 通道发布不可变快照。缓存未命中时不临时查询目录。选房保存弱引用，入房捕获提交时的选择，重连沿用原成员关系。每次使用弱引用都要 `lock()` 并持有强引用到操作结束。

[房间目录](src/GAME_RT/olroom_model_gamethreadmachine.hpp)使用 `aop::LockBoxShared`。运行期尝试获取一次 guard，所有业务处理和线程等待都在 guard 之外。建房争用返回 `busy`，列表刷新失败保留上次快照，接管或释放槽位遇争用留到下一轮。目录登记后即占用槽位，worker 通过 CAS 从 `starting` 进入 `idle`，避免覆盖并发关闭。

建房时选择占用槽位最少的 worker，房间不迁移。活动扫描周期 64 ms，空闲复查周期 128 ms，起点轮转，超时不补跑历史 tick。`request_push()` 成功只表示已经入队。Boost `mpsc_weak_queue` 的生产者若在发布中暂停，消费可能提前结束，剩余请求等下一轮。

**排查慢连接**时区分三种限制。端点邮箱最多 64 条投递，应用层待发载荷预算和 TCP 发送高水位分别为 512 KiB。分页组可跨轮续发，自动快照和校时可合并。持续积压会关闭该连接，已经受理的行动仍可能生效。

## 断线与关闭

- **认证与重连**时，控制线程和 I/O 超时回调通过 CAS 竞争 `pending → authenticated / expired`。认证结果只仲裁归属，身份数据通过队列发布。进程内注册由 `ControlRequest::registration_permission` 指定权限。网络端的管理员资格和时限见[接入与身份](BACKEND_PROTOCOL.md#connect)。
- **断线宽限期**从首次检测到断线或心跳超时开始，两者互换不续期。扫描先处理到期身份，再处理排队请求。重连接管后，旧连接的迟到回调和投递由连接代次隔离。到期撤销身份，worker 随后释放成员席位。
- **空房**自创建起保留 120 秒。首位成员加入后，房间在 tick 开始时若已无人便关闭。`request_close()` 只发布 `closing`。worker 完成已接纳的 tick 后终止对局、移除成员、拒绝可读积压，再发布 `closed` 并释放目录槽位。此时外部强引用仍可保活对象。
- **进程停机**由 `GameServer::request_stop` 发布原子请求。Windows 的 Ctrl+C、Ctrl+Break 和 Unix 的 SIGINT、SIGTERM 都经此入口。主循环停止准入，清理会话，再在锁外等待 worker 退出。独立监控线程按 `worker_shutdown_timeout` 计时，默认 30 秒，重复请求不续期。超时退出码默认为 1，已有非零退出码时保留首个值。
- 等待结束或超时后，[SYS](src/SYS/process_exit.cpp) 调用系统 API **终止进程**，跳过 Drogon 清理和静态析构。不能依赖最后一条回执、关闭握手或日志刷新来确认停机。

## 测试

先[显式构建](../README.md#build)，再从仓库根目录运行[普通测试](../README.md#development)。传入 `release-full` 可跑全部 WebSocket 板型。默认套件在规则层覆盖全部预设，网络整局覆盖标准场、六人明牌场、动物梦境、云端探查。

| 在 `src_backend/` 中执行 | 用途 |
| --- | --- |
| `ctest --preset release-full -j 4` | 完整套件，示例将并行度从 32 调到 4 |
| `ctest --preset release -L pending_rule` | 锁定待定规则的当前裁定 |
| `ctest --preset release -R random_match` | 随机牌组、合法行动、重连及离场。参见[固定种子对照](src/GAME_LOGIC/ENGINE.md#对照固定种子对局) |
| `ctest --preset release -R "game_(network\|session)"` | 会话、握手、连接恢复、背压和停机 |
| `ctest --preset release -R olroom` | 房间生命周期和并发投递 |

网络测试由 `game_network_fixture` 子进程运行服务端，需允许回环 TCP 和进程信号。普通退出验证进程状态及 TCP 断开。CTest 的超时场景用 2 秒期限，验证生产默认的 30 秒期限可从仓库根目录手动运行下列两种命令之一，两个子场景共约一分钟。

```powershell
# Windows
& "./src_backend/build/release/bin/game_network_tests.exe" "./src_backend/build/release/bin/game_network_fixture.exe" shutdown_timeout_slow
```

```bash
# Linux / macOS
./src_backend/build/release/bin/game_network_tests ./src_backend/build/release/bin/game_network_fixture shutdown_timeout_slow
```

## 性能测量

`olroom_benchmark` 由 Release 生成，需手动运行。在仓库根目录执行，Linux 和 macOS 去掉 `.exe` 后缀。

```powershell
./src_backend/build/release/bin/olroom_benchmark.exe > ./src_backend/build/release/olroom-benchmark.csv
./src_backend/build/release/bin/olroom_benchmark.exe --scheduler > ./src_backend/build/release/olroom-scheduler.csv
```

- 默认模式对比每次查询目录和复用弱引用，分别测预填充与初始空队列。消费者可在测量期间取走请求，投递速率只反映尝试开销。
- `--scheduler` 测空闲、持续投递和热点房间对同 worker 的影响。`load_ms` 记录加载时间，`wall_ms` 包含关闭收尾。出队数按成功入队减去最终积压计算，包含回收时被拒绝的操作。
- 对比多次相同负载的结果。进程 CPU 按用户态与内核态总时间除以墙钟时间计算，可超过 100%。公平性列记录探测队列恢复容量的间隔，未恢复的等待时长仅是下界。业务延迟需要另用真实对局测量。
