# 后端开发指南

首次运行请按[环境下载](../docs/README.zh-Hans.md#setup)、[Release 构建](../docs/README.zh-Hans.md#build)、[本机启动](../docs/README.zh-Hans.md#local)操作。这里说明依赖选择、线程边界和验证方法。客户端字段查[通信协议](BACKEND_PROTOCOL.md)，局内规则查[配牌与裁定](src/GAME_LOGIC/RULES.md)，跟一条命令读代码从[对局引擎](src/GAME_LOGIC/ENGINE.md)开始。

[环境依赖](#环境依赖) · [构建与调试](#构建与调试) · [请求如何进入房间](#请求如何进入房间) · [断线与关闭](#断线与关闭) · [测试](#测试) · [性能测量](#性能测量)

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
- 排查版本差异时查看 `build/dependencies/environment.json` 中的 `vcpkgCommit`、`drogonCommit`、triplet 和清单哈希。更新端口树时，项目内的 vcpkg 仓库用 `refs/lycanmasx/previous` 保留上一次检出的版本。Drogon 的端口版本号不能定位实际源码。下载和缓存默认位于 `build/dependencies/`，自定义二进制缓存沿用 `VCPKG_BINARY_SOURCES`。
- Windows 下，下载脚本仅为本次依赖安装设置 `TEMP` 和 `TMP`，指向 `build/dependencies/tmp/`。本地路径超过 Boost.System 建议的长度时，脚本用 `subst` 临时映射空闲盘符来缩短构建路径，退出时解除映射。构建日志仍在 `build/dependencies/buildtrees/`。
- 安装失败时，先看 vcpkg 输出的首个错误。如果 vcpkg 生成了失败报告，脚本会提示包名和报告路径 `build/dependencies/installed/vcpkg/issue_body.md`。各包的日志位于 `build/dependencies/buildtrees/<包名>/`。修复后重新运行 `download-env`。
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

[ServerOptions](src/GAME_NET/game_server.hpp) 设置监听地址、I/O 线程数及停机期限，默认监听 `0.0.0.0:28471`。用本机 `ws://127.0.0.1:28471/ws/game` 联调，公网入口见[部署教程](../docs/README.zh-Hans.md#deploy)。游戏端口仅接受符合[握手检查](src/GAME_NET/websocket_handshake.cpp)的升级请求，静态页面由前端服务提供。

**Drogon 和 Trantor 的默认日志通道保持关闭**，避免同步输出阻塞业务线程。对局异常在所属 worker 上读 [Game::last_failure()](src/GAME_LOGIC/ENGINE.md#故障定位)。

## 请求如何进入房间

```mermaid
flowchart TD
    Client[WebSocket 客户端] --> IO[I/O 线程校验连接与消息]
    IO -->|注册、重连、建房、入房、注销| Control[主 EventLoop 的会话队列]
    Control -->|创建或恢复成员| Queue[目标房间的请求队列]
    IO -->|已有成员的房间操作| Queue
    Control --> Directory[主 EventLoop 的房间目录]
    Directory -. 大厅摘要和弱引用 .-> IO
    Queue --> Worker[所属 worker 独占房间]
    Directory -->|SPSC 交付房间| Worker
    Worker -->|SPSC 归还槽位| Directory
    Worker --> Room[RoomContext 校验成员和权限]
    Room --> Game[GameContext 分派强类型命令]
    Game --> Sync[同步层按受众生成快照和事件]
    Sync --> Mail[连接邮箱]
    Room -->|回执| Mail
    Mail -->|检查连接代次| IO
    IO --> Client
```

**从一条房内请求跟代码**，先看 [WebSocket 回调](src/GAME_NET/game_socket.cpp)和[请求路由](src/GAME_NET/request_router.cpp)，再看 [run_room_tick_](src/GAME_RT/olroom_model_gamethreadmachine.cpp) 的三个调用。

1. [process_tick_](src/GAME_RT/olroom_model_roomcontext.cpp) 维护成员，失效的游玩席按座号送入规则核心。
2. `process_request_` 逐条复查阶段、成员与权限。[GameContext](src/GAME_RT/game_context.cpp) 把可信身份、房间和时间交给规则核心。每个 tick 最多取 256 条请求。每次进入[对局主循环](src/GAME_LOGIC/rules/flow.cpp)另计 128 步上限。
3. [submit_settlement_events_](src/GAME_RT/olroom_model_roomcontext.hpp) 经 `GameContext::advance_time` 检查到期窗口，调用[同步发布](src/GAME_SYNC/publication.cpp)，最后更新房间摘要。[投影](src/GAME_SYNC/projection.cpp) 直接编码[对局授权视图](src/GAME_LOGIC/views.cpp)。协议里的确认、分页和续读见[事件与恢复](BACKEND_PROTOCOL.md#events)。

[顶层协议](src/GAME_NET/game_protocol.cpp)按操作描述校验白名单、权限和路由。[动作解析](src/GAME_NET/game_request.cpp)只接受动作字段，身份、权限和时间由服务端补入。模板解析失败保留字段路径。[大厅](src/GAME_RT/lobby.cpp)维护座位、准备和配置，开局前重新检查在线资格。管理员跨房动作由目标房间执行。

[同步流](src/GAME_SYNC/room_feed.cpp)按规则事件计数插入聊天和成员变更。日志追加成功后才确认事件，终局记录在前序事件全部提交后写入。开新局先冻结配置与名单，清空两条流和知识缓存。离场再入房获得新的私有流，断线重连只更换连接代际。

[发布](src/GAME_SYNC/publication.cpp)在每一轮固定版本、时间戳和水位，按需生成一次公开快照。普通事件按公私流分别确认。显式恢复把两条事件流与同版本双快照组成一组，投递被接纳后才出队。[消息构造](src/GAME_SYNC/frames.cpp)共享完整知识块与日志对象，分页由单个 I/O 游标完成。构造异常保留未提交的后缀，离线读者保留待刷新标志。可单独运行 `game_sync_contracts` 验证解析、重进、字节边界与部分投递。

### 谁能写哪些数据

| 所属线程 | 写入范围和调度 |
| --- | --- |
| 主 EventLoop | 独占[会话目录](src/GAME_NET/session_service.cpp)和[房间目录](src/GAME_RT/olroom_model_gamethreadmachine.cpp)。每 10 ms 处理至多 256 条控制请求和 256 条待办。控制队列容量 1024。 |
| 房间 worker | 8 个 worker 各持有至多 8 间房。每房一个容量 1024 的多生产者、单消费者队列。成员、席位、房主、对局和日志只在所属 worker 变更。 |
| 连接所属 I/O loop | 维护连接绑定和选房结果，消费[端点邮箱](src/GAME_NET/outbox.cpp)。每轮最多检查 256 条连接、发送 256 帧，每连接最多 16 帧、32 KiB。 |

主循环每秒采样房间摘要，经每个 I/O loop 独立的 `spsc_value` 通道发布不可变快照。缓存未命中时不临时查询目录。选房保存弱引用，入房捕获提交时的选择，重连沿用原成员关系。每次使用弱引用都要 `lock()` 并持有强引用到操作结束。

[GameThreadMachine](src/GAME_RT/olroom_model_gamethreadmachine.hpp) 在主 EventLoop 所在线程初始化、建房、采样目录和停机。其他线程只能查询运行状态、使用已发布的句柄。目录只保存房号、弱引用和分配信息。每个 worker 对应两条容量各为 8 的固定 SPSC 队列。

1. 主循环分配房号和槽位，通过 `incoming` 把初始化完成的房间强引用交给 worker。worker 在扫描开始时接管，用 CAS 从 `starting` 进入 `idle`，避免覆盖并发关闭。
2. worker 结束房间后通过 `retired` 归还槽号。主循环在建房和每秒采样前收回槽位。任一槽位从交付到收回期间只对应一间房，其归还消息最多一条。即使外部仍持有旧房间，槽位也可在收到回执后复用。
3. 交付、执行和待收回的槽位合计不超过 8。主循环不等待 worker，worker 也不需要查询目录。快照构建失败时 I/O 端沿用上次样本。

建房时选择占用槽位最少的 worker，房间不迁移。活动扫描周期 64 ms，空闲复查周期 128 ms，起点轮转，超时不补跑历史 tick。`request_push()` 成功只表示已经入队。Boost `mpsc_weak_queue` 的生产者若在发布中暂停，消费可能提前结束，剩余请求等下一轮。

**排查慢连接**时区分三种限制。端点邮箱最多 64 条投递，应用层待发载荷预算和 TCP 发送高水位分别为 512 KiB。分页组可跨轮续发，自动快照和校时可合并。持续积压会关闭该连接，已经受理的行动仍可能生效。

### 入房与重连

[身份登记和接管](src/GAME_NET/session_identity.cpp)在提交身份之前准备凭据和回执。认证计时器只持有弱引用。控制线程只为当前连接代次调度[入房事务](src/GAME_NET/room_entry.cpp)，建房、选房后的加入、断线恢复共用同一流程。

| 事务阶段 | 唯一责任方 | 离开条件 |
| --- | --- | --- |
| 等待房间 | 主循环 | 房间完成启动，或在准入前关闭。 |
| 等待容量 | 主循环 | 复用同一份不可变请求和弱房间句柄，每轮尝试一次。队列满时保留在轮转链表。 |
| 等待 worker | 房间 worker | 校验并提交成员资格，尝试发送最终回执，再以 release 写入该请求的完成标志。 |
| 收尾 | 主循环与 I/O 各自收尾 | 主循环 acquire 读到完成标志后解除待办。I/O 消费最终回执时解除等待，并根据该回执更新本连接绑定。 |

若生产者迟于最后一次排空才发布节点，主循环先观察房间终态，再检查请求完成标志，只有 worker 没接到的事务由主循环补发关闭回执。接管替换待办时，旧请求无法完成新事务。房间关闭拒绝恢复时先撤销对应成员资格，客户端收到拒绝后即可再次建房。

### 发送与失败

[端点](src/GAME_NET/endpoint.hpp)返回已接纳、已封闭、容量不足、单帧过大、构造失败或代次过期。[连接状态](src/GAME_NET/connection.cpp)按回执顺序应用绑定，带成员资格的解绑仅匹配当前绑定。快照和事件必须通过当前代次与在房资格检查。可丢弃的状态提示在队列满时跳过，认证、入房、解绑、注销和过期等控制消息无法交付时异步关闭受影响的连接。已提交的结果通过重连恢复。

[发送轮询](src/GAME_NET/delivery_pump.cpp)在帧组之间轮转普通队列、自动快照和校时。分页前缀在 worker 上冻结，[输出游标](src/GAME_NET/output.cpp)按 UTF-8 边界组页。预算跟随投递移动。终止时释放活动游标和合并槽，排空未消费的绑定时同时关闭该绑定的合并槽。生产者只能请求关闭。I/O 停止消费后，如仍有生产者正在发布，则由最后完成发布的线程排空剩余节点，全程无需等待。

## 断线与关闭

- **升级前**由 Drogon 回收空闲 HTTP 连接，包括请求头未收齐或拒绝升级后仍未关闭的连接。空闲时限取认证时限向上取整到秒，限制在 2 至 30 秒之间。升级成功后停用该计时器。
- **认证与重连**时，控制线程和 I/O 超时回调通过 CAS 竞争 `pending → authenticated / expired`。认证结果只仲裁归属，身份数据通过队列发布。进程内注册由 `ControlRequest::registration_permission` 指定权限。网络端的管理员资格和时限见[接入与身份](BACKEND_PROTOCOL.md#connect)。
- **断线宽限期**从首次检测到断线或心跳超时开始，两者互换不续期。扫描先处理到期身份，再处理排队请求。重连接管后，旧连接的迟到回调和投递由连接代次隔离。到期撤销身份，worker 随后释放成员席位。
- **WebSocket 关闭**时先释放应用层待发数据。I/O 轮询保留连接的弱引用，给双方 2 秒完成关闭握手。若对端仍未关闭 TCP，随后轮询会强制回收连接。此期限独立于身份的断线宽限期。
- **空房**自创建起保留 120 秒。首位成员加入后，房间在 tick 开始时若已无人便关闭。`request_close()` 只发布 `closing`。worker 完成已接纳的 tick 后终止对局、移除成员、拒绝可读积压，再发布 `closed` 并归还槽号。此时外部强引用仍可保活对象。
- **进程停机**由 `GameServer::request_stop` 发布原子请求。Windows 的 Ctrl+C、Ctrl+Break 和 Unix 的 SIGINT、SIGTERM 都经此入口。主循环停止准入并清理会话，标记房间关闭后发布停止信号。worker 最后一次接收尚未接管的房间，逐一关闭并归还槽号。主循环等待 worker 退出后收回目录。独立监控线程按 `worker_shutdown_timeout` 计时，默认 30 秒，重复请求不续期。超时退出码默认为 1，已有非零退出码时保留首个值。
- 等待结束或超时后，[SYS](src/SYS/process_exit.cpp) 调用系统 API **终止进程**，跳过 Drogon 清理和静态析构。不能依赖最后一条回执、关闭握手或日志刷新来确认停机。

## 测试

先[显式构建](../docs/README.zh-Hans.md#build)，再从仓库根目录运行[普通测试](../docs/README.zh-Hans.md#development)。传入 `release-full` 可跑全部 WebSocket 板型。默认套件在规则层覆盖全部预设，网络整局覆盖标准场、六人明牌场、动物梦境、云端探查。

| 在 `src_backend/` 中执行 | 用途 |
| --- | --- |
| `ctest --preset release-full -j 4` | 完整套件，示例将并行度从 32 调到 4 |
| `ctest --preset release -L pending_rule` | 锁定待定规则的当前裁定 |
| `ctest --preset release -R backend_include_graph` | 检查 `src/`、`tools/` 和 `tests/` 内的直接与间接包含环，同时将同目录、同名头源文件合并检查 |
| `ctest --preset release -R game_published_catalog` | 核对本次构建导出的角色、技能和预设与[公开目录](../docs/game-catalog.json)。若有变化，按[更新图鉴和协议表](src/GAME_LOGIC/ENGINE.md#更新图鉴和协议表)重新发布。CTest 根据本次构建的预设自动列出 WebSocket 整局测试。 |
| `ctest --preset release -R game_static_catalog` | 检查[正式技能与角色目录](src/GAME_LOGIC/ENGINE.md#静态技能与角色)、标识边界、预设牌序和房规 |
| `ctest --preset release -R random_match` | 随机牌组、合法行动、重连及离场。参见[固定种子对照](src/GAME_LOGIC/ENGINE.md#对照固定种子对局) |
| `ctest --preset release -R "game_(network\|session)"` | 会话、握手、连接恢复、背压和停机 |
| `ctest --preset release -R olroom` | 房间生命周期和并发投递 |
| `ctest --preset release -R websocket_guarded_clock` | 核对发言交棒、结算和重新发牌后，迟到的测试时钟请求不能推进新窗口 |

[网络夹具](tests/game_network_fixture.cpp)的 `advance` 控制命令需要传入观察到的 `room_id`、`game_id`、`window_id` 和推进量 `ms`。房间 worker 处理只读查询后核对当前对局和窗口，过期时返回 `applied: false`。测试时钟按夹具进程共享，并行推进的不同牌桌应各用一个实例。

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
./src_backend/build/release/bin/game_network_tests.exe ./src_backend/build/release/bin/game_network_fixture.exe benchmark
```

- 默认模式对比在不可变快照中查找房号（`snapshot_lookup`）和复用弱引用（`cached_weak_ptr`），分别测预填充与初始空队列。历史 `snapshot_each_push` 每次复制整个目录，不能和 `snapshot_lookup` 直接比较。消费者可在测量期间取走请求，投递速率只反映尝试开销。
- `--scheduler` 测空闲、持续投递和热点房间对同 worker 的影响。`load_ms` 记录加载时间，`wall_ms` 包含关闭收尾。出队数按成功入队减去最终积压计算，包含回收时被拒绝的操作。
- `benchmark` 在本机启动真实 WebSocket 测试服务。16 个客户端轮流突发发送聊天，逐一核对广播与回执，最后用各自注册得到的临时凭据并发重连。输出包含每秒请求数、回执 P95/P99、接收字节和单端点发送预算峰值。
- 对比多次相同负载的结果。进程 CPU 按用户态与内核态总时间除以墙钟时间计算，可超过 100%。公平性列记录探测队列恢复容量的间隔，未恢复的等待时长仅是下界。业务延迟需要另用真实对局测量。
