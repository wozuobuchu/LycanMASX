# LycanMASX 后端

C++20 + CMake + VS Code 跨平台工程，支持 Windows、Linux 和 macOS。
环境下载、项目编译和测试是三个独立步骤。

游戏服务端支持 4–16 人自定义模板、角色重牌和 32 个内置预设，包括 4 个基础模板和 28 个常见扩展、觉醒和活动模板，
包含观战、入座、准备、昼夜流程、技能连锁、结算与再次开局。
文本聊天提供独立旁观入口、当前轮次发言和夜间互认狼人私聊；出局玩家完成本人的死亡技能、交徽和遗言后可在观战区收发消息，并接收最近 64 条仍保留的观战消息。空闲房间允许所有成员聊天。
模板配牌与项目裁定见[游戏规则](src/GAME_LOGIC/RULES.md)。模块设计、请求格式和 CTest 覆盖见[游戏逻辑模块](src/GAME_LOGIC/README.md)。
WebSocket 客户端从 `current_game` 恢复当前发言顺序和投票面板，从 `last_result` 展示上局名单与结算。公开日志提供技能、投票和警徽裁定。本人快照列出可执行的房间操作，私有事件按成员资格独立编号。[后端通信协议完整手册](BACKEND_PROTOCOL.md) · [连接与恢复消息样例](src/GAME_SYNC/PROTOCOL.md)

## 环境依赖

- CMake 3.21 或更新版本（包含 CTest）、Ninja、Git。
- Windows：Visual Studio / Build Tools 的“使用 C++ 的桌面开发”组件、Windows SDK 和 CMake 工具。
  脚本自动通过 `vswhere` 查找安装位置并加载 MSVC 环境，普通 PowerShell 和 VS Code 中也可调用。
- Linux：支持 C++20 的 GCC / Clang，以及 vcpkg 构建依赖需要的 `curl`、`zip`、`unzip`、`tar`、
  `pkg-config`、`make`、`autoconf`、`automake`、`libtool`、Perl（含 `IPC::Cmd`、`FindBin` 和 `Time::Piece` 模块）等系统工具。
  Fedora 的最小 Perl 安装可能缺少这些模块，可通过 `sudo dnf install perl-IPC-Cmd perl-FindBin perl-Time-Piece` 补齐。
- macOS：Xcode Command Line Tools、CMake、Ninja、Git，以及 `pkg-config`、`autoconf`、`automake`、`libtool`、Perl（含 `IPC::Cmd`、`FindBin` 和 `Time::Piece` 模块）等构建工具。
- VS Code，以及工作区推荐的 C/C++、CMake Tools 扩展。

Boost 通过独立的 `boost-*` 端口按需安装常用库和项目所需库，不安装完整的 `boost` 元包或 Boost.Python。
Windows 使用 MSVC 和匹配的 vcpkg Windows triplet；此前的 MinGW 构建缓存需要先移出 `src_backend/build/release/`。
系统工具链需要预先安装，环境下载脚本负责下载 vcpkg 和安装项目第三方依赖。

## 下载依赖环境

在仓库根目录首次执行；需要更新到最新依赖，或修改依赖清单、工具链后，再次执行相同命令。

Windows：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File ./src_backend/scripts/download-env.ps1
```

Linux / macOS：

```bash
bash ./src_backend/scripts/download-env.sh
```

`download-env.sh` 会在下载或修改依赖环境前检查 Perl 及 `IPC::Cmd`、`FindBin`、`Time::Piece`，
一次列出所有无法加载的模块并以非零状态退出。Fedora 缺少这些模块时执行：

```bash
sudo dnf install perl-IPC-Cmd perl-FindBin perl-Time-Piece
bash ./src_backend/scripts/download-env.sh
```

脚本不自动安装系统软件；使用自定义 Perl 时，须为 `PATH` 中实际选中的解释器补齐模块。

两套脚本共用 `scripts/download-env.cmake`：每次执行都从官方 vcpkg 仓库获取最新 HEAD，
更新项目自己的 vcpkg 工具和端口，然后安装或升级依赖。
脚本同时读取 Drogon 官方默认分支的 HEAD，从当次官方 vcpkg 端口生成 overlay，按解析出的完整 Git SHA 安装 Drogon。
其余依赖使用当次 vcpkg 端口树中的版本。`vcpkg.json` 不设置 `builtin-baseline` 或版本覆盖。
只安装 `vcpkg.json` 中明确列出的 Boost 组件及其必要的传递依赖；相同版本会复用已安装包和缓存。
脚本可以读取已有用户二进制缓存，不修改其他 vcpkg 安装。
默认新增的下载、源码、依赖编译文件、安装结果及二进制缓存均位于 `src_backend/build/dependencies/`，已被 Git 忽略。
如设置了 `VCPKG_BINARY_SOURCES`，则尊重该自定义缓存配置。
从旧环境升级时，先运行对应平台的 `download-env`。后续构建与测试复用已安装的 Drogon，直到下次显式刷新环境。
成功后，`src_backend/build/dependencies/environment.json` 记录环境格式版本、triplet、清单哈希、`vcpkgCommit` 和 `drogonCommit`。
vcpkg 安装摘要中的 Drogon 版本号来自端口清单，排查框架行为时以 `drogonCommit` 定位源码。
网络或安装失败时脚本返回非零退出码；开始改变环境后会撤销就绪标记，直到安装成功才重新发布。

| 直接依赖 | 用途 / 配置 |
| --- | --- |
| Boost | vcpkg 最新常用组件与项目所需组件，具体清单见下文；不安装完整库集合 |
| curl | vcpkg 最新 libcurl，启用默认 TLS 后端；Windows 使用 Schannel |
| Drogon | 官方主分支的 HTTP / HTTPS 框架，由 vcpkg 安装；Trantor 传递引入 OpenSSL，默认包含 zlib、Brotli 和 JsonCpp |
| nlohmann-json | vcpkg 最新 JSON 解析与序列化库 |

不启用未使用的 ORM、数据库、Redis、YAML 或 `drogon_ctl` 功能。
JsonCpp 是 Drogon 的传递依赖，项目仍保留独立的 nlohmann-json。

Boost 直接依赖按用途选择：

- 项目当前需要：`boost-headers`（CMake 头文件目标）、`boost-intrusive`、`boost-lockfree`、`boost-static-string`（固定容量字符串）、`boost-system`。
- 常用算法与容器：`boost-algorithm`、`boost-container`、`boost-unordered`。
- 常用网络组件：`boost-asio`、`boost-beast`。
- 常用工具：`boost-program-options`、`boost-regex`、`boost-uuid`。

vcpkg 会自动补齐这些组件所需的基础库，因此实际安装的 Boost 端口数量会多于上述直接依赖。
不额外选择 Python、MPI、完整数学库等未使用组件。

默认使用当前系统架构对应的 `x64-windows` / `arm64-windows`、`x64-linux` / `arm64-linux`、
`x64-osx` / `arm64-osx` triplet。Windows 如需静态依赖和静态 CRT，可显式指定：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File ./src_backend/scripts/download-env.ps1 -Triplet x64-windows-static
```

Linux / macOS 可将 triplet 作为 Bash 脚本的第一个参数传入。选择的架构须有对应工具链支持。
环境下载不配置或编译本项目，不运行项目测试；依赖库自身的编译属于依赖安装过程。

## Release 编译

Windows：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File ./src_backend/scripts/build-release.ps1
cd ./src_backend
./build/release/bin/LycanMASX.exe
```

Linux / macOS：

```bash
bash ./src_backend/scripts/build-release.sh
cd ./src_backend
./build/release/bin/LycanMASX
```

构建脚本只配置 CMake 并编译 Release。`VCPKG_MANIFEST_INSTALL=OFF` 禁止构建阶段自动安装依赖；
缺少依赖环境或依赖清单已变化时会明确提示先运行环境下载脚本。
上述启动命令和 VS Code 运行任务均以 `src_backend/` 为工作目录，Drogon 的临时上传目录为 `src_backend/uploads/`。
程序启动游戏执行层和 Drogon，默认在所有 IPv4 接口监听 `0.0.0.0:28471`，使用 8 个 I/O 线程。
公网客户端连接 `ws://<服务器公网 IPv4 或域名>:28471/ws/game`，本机可用 `ws://127.0.0.1:28471/ws/game`。
直接部署时，服务器防火墙和云安全组需允许测试客户端入站 TCP 28471。服务器位于 NAT 后时，还需将该端口转发至服务器。Ctrl+C 可清理并退出。
在后端目录运行 `./scripts/run.ps1`（Windows）或 `bash ./scripts/run.sh`（Linux / macOS）可后台启动已有 Release 服务端。用对应的 `./scripts/stop.ps1` 或 `bash ./scripts/stop.sh` 请求正常停机并等待退出。[仓库根目录调用方式与日志位置](../README.md#后端开发环境)
监听参数位于 `src/GAME_NET/game_server.hpp` 的 `ServerOptions`，时间参数位于
`src/GAME_NET/game_protocol.hpp`。均为启动时选择的代码配置，不提供热更新或配置文件。

从仓库根目录看，可执行文件位于 `src_backend/build/release/bin/`。CMake 缓存、编译数据库和 CTest 结果均位于 `src_backend/build/release/cmake/`。
Windows 动态库依赖由 vcpkg 的 CMake 集成复制到可执行文件目录。
在 Windows 上，构建会按控制台输出代码页处理 MSVC 的 `/showIncludes` 前缀，确保 Ninja 能跟踪头文件变更。

工具链已在当前终端初始化时，也可以在 `src_backend/` 下执行：

```bash
cmake --preset release
cmake --build --preset release --parallel
```

Linux / macOS 可以在环境下载和构建前设置同一组 `CC` / `CXX` 来选择 GCC 或 Clang。
切换编译器或 triplet 后，重新运行环境下载脚本并使用新的 `src_backend/build/release/` 目录，避免旧缓存混用。
个人 CMake 配置可以放进已忽略的 `src_backend/CMakeUserPresets.json`。
所有脚本均根据自身位置定位项目，支持从其他工作目录通过完整路径调用。

## 在线房间执行层

`src/GAME_RT/olroom.hpp` 提供 8 个 worker，每个最多 8 个房间。全服最多 64 间，每间最多 16 名成员，合计 1,024 个成员名额。
每房间使用容量 1024 的 MPSC 队列，只有所属 worker 消费。活动扫描间隔为 64ms（约 15.6 次/秒），每个 tick 最多消费 256 条操作。
创建按最少占用槽位分配 worker，房间不迁移；扫描起点轮转，有积压也不补跑历史 tick。
空 worker 每 128ms 复查。两种间隔都从本轮扫描开始计时，只休眠剩余时间。创建、关闭和停止均不提前打断休眠，操作系统调度和业务耗时会影响实际延迟。
四轮消化满队列、约 256ms 只是队列发布正常且每轮足额消费时的估算，不是完成时限或公平准入保证。

针对上下行各 20 Mbps 的测试服，Windows x64 Release 回环实测使用 64 个满房、1,024 个 WebSocket 客户端。
每房每秒广播 4 条正文为 130 字节的观战聊天，持续 12 秒。3,072 条消息对应的 49,152 次投递全部收到，
服务端应用数据平均上行 8.35 Mbps、下行 0.40 Mbps。协议头、重传、对局阶段切换及集中重连的流量需另外预留。

通过 `GameThreadMachine::initialize()` 启动，再调用 `create_room()`，返回 `optional<RoomHandle>`，
包含房间 ID、`weak_ptr<RoomContext>` 和初始房间摘要。登记成功立即占用目录槽位，但不等待 worker 接管；创建方直接使用返回的弱引用。
目录写锁争用、容量耗尽、停止、资源失败或必要原子/队列原语不支持无锁操作时返回 `nullopt`。
调用方可用 `create_room(&directory_busy)` 区分锁争用。此时没有占用槽位或消耗 ID，网络建房返回可重试的 `busy`。
ID 从 0 递增并按无符号算术回绕；与任意未移出目录的 ID 冲突时只消耗这个候选 ID 并返回失败，不继续搜索。
容量和资源检查失败不消耗 ID，旧弱引用不会因槽位或数字 ID 复用而指向新房间。

`RoomContext::get_state()` 返回 `starting`、`idle`、`running`、`closing`、`closed` 或 `failed`。
worker 通过 CAS 将 `starting` 发布为 `idle`，不覆盖并发关闭；`is_open_phase(phase)` 对 `idle`、`running` 返回 true。
`idle` 表示房间打开且没有进行中的游戏，`running` 表示正在游戏；开局、结算和终止均由 worker 调用游戏上下文后用 CAS 发布，关闭优先。
`process_request_()` 校验会话、房间状态、权限和成员资格后，将 `game_request` 转发给每房间独立的
`src/GAME_LOGIC/game_context.hpp` / `game_context.cpp` 中的 `GameContext`，同时传递权威房间 ID 与有效权限。
该入口集中处理席位、准备、模板选择和局内命令，返回实际业务结果；房间负责回执和生命周期通知，线程机保持调度职责。

`get_room_list()` 在一次目录读锁内返回所有 `idle`、`running` 房间的 `optional<vector<RoomHandle>>`。
每个句柄的 `summary` 保存目录读取时该房间已发布的人数和模板。I/O 线程用这些采样值生成 `list_rooms`，并跳过已经进入关闭流程的房间。
空列表表示没有打开的房间，包括初始化前或停机后。读锁争用或资源失败返回 `nullopt`，网络层继续使用上次成功发布的快照。
外部从快照选择目标，后续操作只使用弱引用；没有按 ID 查房或按 ID 关闭的接口。
目录查询、创建及清理必须在其他 AOP/锁作用域之外执行，创建和清理还必须在 worker 之外执行。

```cpp
// Select a weak handle from an external cached snapshot, or use create_room()->room.
if (auto room = weak_room.lock(); room &&
    olroom::GameThreadMachine::is_available() &&
    olroom::RoomContext::is_open_phase(room->get_state())) {
    const bool queued = room->request_push(request);
}
// Trusted lifecycle code closes the selected object directly; no directory lookup.
if (auto room = weak_room.lock()) room->request_close();
```

`is_available()` 仅读取全局停止标志，须在成功初始化后使用，不负责初始化或检查具体房间。
`request_push()` 仅返回入队结果，不检查权限、阶段或执行层状态，不查目录、不唤醒 worker。
队列直接保存 `std::shared_ptr<const game_def::RoomRequest>`，`request_push()` 按值接收并移动入队；
固定容量队列的 push 不动态分配，智能指针移动不抛出异常；空指针可以入队，但没有业务效果。
返回 true 不保证请求会执行。查询和入队之间可能发生关闭；worker 对有效业务请求再次检查阶段、权限和成员资格。
已开始的操作可完成，后续观察到关闭的请求返回 `room_closed`。

`RoomContext::request_close() noexcept` 以 CAS 将 `starting`、`idle`、`running` 改为 `closing`，
重复调用或在 `closed`、`failed` 调用无副作用。它只发布状态，不查询目录、不等待 worker，也不清理成员。
worker 完成已接纳的 tick 后移除成员，最多拒绝 1024 条当前可读积压，再发布 `closed` 并释放目录槽位。
`closed` 不保证槽位或对象存储已释放；回收后提交或暂时不可读的请求随存储销毁。
保留强引用的已关闭对象仍可纯入队，但不再消费。强引用全部释放后对象销毁，弱引用只延长控制块寿命。

每次使用弱引用都须 `lock()`，并保留取得的强引用覆盖检查、入队或关闭调用；不能检查 `expired()` 后使用裸指针。
各线程可持有各自的弱引用副本，同一个弱引用对象不能在读取时被其他线程重置或销毁。
`cleanup()` 停止创建、标记房间关闭，在锁外等待 worker 退出并回收目录，支持重复调用但不支持重新初始化。
初始化和清理由应用生命周期线程串行调用，不依赖静态析构，不等待调用方的临时强引用释放。

目录使用 `aop::LockBoxShared`。运行期通过 `try_read_lock()` 或 `try_write_lock()` 尝试一次，回收槽位遇争用留待下轮扫描，关闭通知和队列收尾只执行一次。
普通互斥锁盒提供 `try_lock()`。三个接口均返回 `std::optional`，其中的 guard 拥有锁，须在当前作用域内销毁。
共享锁不保证公平性或有界等待。Boost `mpsc_weak_queue` 负责多生产者与单消费者间发布和节点回收；
暂停的生产者可能暂时阻止消费，因此检查原子/队列的 `is_lock_free()` 不代表整条路径严格无锁。

## 用户、连接与房间协议

游戏端口直接使用官方 Drogon 的 HTTP/1.1 WebSocket 升级。客户端发送 `GET /ws/game`、有效 Host、包含 Upgrade 的 Connection、`Upgrade: websocket`、版本 13 和 Base64 编码的 16 字节随机键。支持省略 Content-Length 或声明零长度。
项目在同步请求回调中检查解析后的字段，普通 HTTP 请求和带查询参数的升级会被拒绝。请求流模式配合零正文上限，拒绝带正文的请求。
原始头总长、重复字段的合并和 HTTP 语法错误的状态码遵循所安装的官方解析器。客户端以 `101 Switching Protocols` 确认升级成功后再发送游戏帧。

WebSocket 消息使用 UTF-8 JSON 文本。ID 和 `connection_id` 使用十进制字符串，房间 ID 0 有效。
连接后首条 `hello` 给出连接 ID、单条消息上限和聊天长度上限。回执包含 `ok`、可识别的 `op` 及请求中合法的 `request_id`。失败附 `error`。
网络注册默认授予 USER。`admin:true` 在本机回环或 SSH 本地转发连接上按来源校验后授予 ADMIN，`bot:true` 标记 Bot；`avatar` 可选 0–255。注册与重连条件见[通信协议](BACKEND_PROTOCOL.md)。仅 `reconnect` 接受 `user_id` 作为待认证的身份选择，
注册和其他业务请求仍不得指定用户 ID，未知字段按 `invalid_request` 拒绝。
可信进程内注册通过 `ControlRequest::registration_permission` 赋予 USER 或 ADMIN，其他值返回 `invalid_permission`。

### 大厅选房与成员绑定

网络主 EventLoop 通过独立定时器，每 `ROOM_LIST_REFRESH_INTERVAL{1000ms}` 调用一次 `get_room_list()`。
每个 I/O loop 有独立的 Boost `spsc_value` 通道。主 EventLoop 发布同一份不可变弱引用快照，I/O loop 在查询时领取最新版本，并在本线程复用。暂停期间的多个版本可合并，共享所有权负责快照回收。
每个房间在一批请求结算后以八字节原子摘要一次发布成员数、入座数、开局人数、预设索引、运行状态及空座位掩码。目录采样同一个原子值，观战人数由成员数减入座数得出。断线保留的成员仍占名额。
刷新失败保留旧快照，缓存未命中不临时加锁查目录，新房间可以延迟被发现。

大厅通过 `list_rooms` 展示全部预览。公共 `capacity` 为 16，同下标 `free_seat_masks[i]` 的第 n 位为 1 表示该房间的游玩席 n 为空。普通玩家从目录选定房间后发送 `switch_room(room_id)`，成功后发送 `join_room`。目录约每秒刷新，选择未命中会清空原选择并返回 `room_unavailable`。入房捕获该弱引用，房间关闭时返回 `room_closed`，名额已满时返回 `room_full`。创建和重连直接使用已有句柄。

入房成功后读取成员快照。普通成员在房内列目录或选房均返回 `already_in_room`。聊天、投票、快照、同步与离房使用提交时的成员资格。可信 ADMIN 可独立选择管理目标并踢人、关房、中止、读写模板或开局。切换目标只影响随后提交的管理请求。入房或恢复期间冲突操作返回 `busy`。

| 操作 | 额外字段 | 最低权限与行为 |
| --- | --- | --- |
| `register` | 必填 `display_name` | NONE；每次成功登记独立身份，回执含 `user_id`、服务端签发的 `token` 和 `room_pending:false` |
| `reconnect` | 必填 `user_id`、`token` | NONE；按完整 ID 查找并校验原 token，未知或已注销 ID、token 不匹配均返回 `invalid_credentials` |
| `list_rooms` | 无 | USER。返回公共容量 `capacity`，以及同下标的房间 ID、人数、预设 key（自定义为 null）、运行状态、加入状态（`seatable/spectate_only/full`）和空座掩码 `free_seat_masks` |
| `room_snapshot`、`sync_events` | 无，或同步 data | 房间成员；读取权威快照或补发事件 |
| `switch_room` | `room_id` | USER；只从网络缓存选择目标 |
| `create_room` | 无 | USER；创建并自动申请入房，不预留名额 |
| `join_room` | 无 | USER；加入选定房间，换房须先离开原房间 |
| `leave_room` | 无 | 成员离开本人所在房间并保留身份，ADMIN 同样适用 |
| `logout` | 无 | USER；撤销本身份、凭据及成员资格并关闭连接，其他身份仍有效 |
| `game_request` | `data` | USER；处理准备期或局内动作并返回实际结果，选模板／开局需 HOST 或 ADMIN |
| `kick_member` | `target_id` | HOST；仅 idle 可执行，运行中返回 `room_running` |
| `force_kick` | `target_id` | ADMIN；idle、running 均可踢人 |
| `force_abort` | 无 | ADMIN；终止当前对局并转 idle，清除准备、保留成员及席位，idle 时幂等成功 |
| `close_room` | 无 | 空闲时 HOST 或 ADMIN，局中仅 ADMIN。worker 调用 `RoomContext::request_close()` 关闭目标房间 |

权限有序：`NONE < USER < HOST < ADMIN`，通过 `required_permission()` / `permits()` 集中判断。
HOST 在请求执行时根据本 tick 开始时选定的房主计算，不缓存到身份；成员资格仍按当前成员列表校验。权限不足返回 `forbidden`，未认证业务请求返回 `unauthenticated`。
ADMIN 可选择未加入的房间操作，但仍只能加入一个房间；普通用户对未加入的目标执行业务返回 `not_member`。
ADMIN 使用普通踢人仍受 idle 限制。踢人不比较目标权限，房主可踢 ADMIN；自踢等同离房；最后成员移除后，若下一 tick 开始时房间仍为空，则关闭房间。

每房间最多 `RoomContext::MAX_PLAYERS = 16` 人，人类、bot 和宽限期内的离线成员均占名额。
worker 在新增成员时检查总人数，满员返回 `room_full`；新成员默认观战，running 仍允许加入观战但禁止入座；拒绝入房清理待加入资格。
已有有效成员的重复入房和重连恢复不占新名额，running 或满员时仍允许恢复。
成员删除时与末尾交换并 `pop_back()`，不保证顺序；房主是当前 vector 中第一个非 bot，全是 bot 时选择首项。
选主统一在每个 tick 开始时执行；请求中的加入、离开和踢人不会立即刷新房主。
交换删除可能改变继任者，不维护加入先后或原房主优先；人类加入全 bot 房间后，在下一 tick 选主时取得房主资格。

加入其他房间的示例（等待每步响应，缓存尚未发现时稍后重试查询）：

```json
{"op":"register","display_name":"Alice"}
{"op":"list_rooms"}
{"op":"switch_room","room_id":"0"}
{"op":"join_room"}
{"op":"game_request","data":{"action":"sit","seat":0}}
{"op":"game_request","data":{"action":"ready"}}
```

保存注册成功回执中的 `user_id` 和 `token`。在重连宽限期内，断线后新建 WebSocket，再发送下列请求；
下面的 ID 和 token 应替换为注册回执的值。保留完整 ID 字符串，包括身份属性位，不得转换成可能丢失精度的浮点数：

```json
{"op":"reconnect","user_id":"72057594037927937","token":"a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718a1b2c3d4e5f60718"}
```

会话目录按完整用户 ID 索引，服务端仅在注册成功回执中发送 token，此后在私有会话记录中校验凭据。
相同显示名的注册也会创建不同身份，分别保留连接、成员资格和权限。
重连校验成功后才替换旧连接；认证失败不刷新活跃时间、不改变原连接代次或成员资格，也不关闭旧连接。
已认证连接再次注册或重连仍返回 `already_authenticated`；正常重连保留身份和有效成员资格，旧连接收到 `replaced` 后停止自动重连并关闭。
用户 ID 是公开标识，不能单独用于认证；凭据由服务端使用密码学随机源生成，知道某身份的 ID 和 token 就可以接管它。
没有按 token 自动查找或回退认证。旧版携带 token 的注册、仅带 token 的重连不再兼容，客户端必须同步升级。
身份仅存内存，无持久化迁移；注销后重复注册相同字段会得到新 ID，服务重启后旧身份失效。

创建、加入和带房间的恢复由会话消费者准备，再向房间 worker 投递。启动或队列背压允许后续控制轮次重试。
正常入队后由消费者发送业务回执。创建、加入或恢复房间时，协调器在房间进入终态后检查完成标记。如果请求错过了房间线程的最后一次排空，协调器补发一条带原请求编号的 `room_closed` 回执。
入房成功回执含 `room_id`、`user_id`。恢复期间可能先收到 `authenticated` 事件，`room_pending:true` 表示前端应等待最终 `reconnect` 回执后再进入房间或返回大厅。
成员加入、离房、被踢和房主变更进入事件流，在线状态通过权威房间快照推送。
`connection_status`、连接替换和认证通知保留。重连通过 `game_id/public_seq/private_stream_id/private_seq` 补发本局有界日志。原资格恢复沿用私有流 ID，离房重进获得新 ID。详见[前端 WebSocket 协议](src/GAME_SYNC/PROTOCOL.md)。

客户端可用顶层 `request_id` 关联并行请求与回执。编号采用规范 uint64 十进制字符串，合法值在成功与失败回执中原样返回。省略时回执也省略。局内动作继续使用 `sequence` 防重。首次入房、刷新恢复、另一标签页接管及恢复时关房的逐帧样例见[协议消息样例](src/GAME_SYNC/PROTOCOL.md#连接与恢复消息样例)。
身份、连接代次、权限和成员资格校验仍然生效。输出失败不撤销已提交操作。

### 字节限制、连接状态与生命周期

- WebSocket 数据分片之间可以插入 Ping/Pong。Drogon 独立处理控制帧，最后一个数据分片到达后交付完整消息。
- 双向单条 JSON 消息最多 **8192 字节**，不含传输协议头；分片重组后仍受此限制，超限由 Drogon 拒绝并关闭连接。
- 注册时显示名为必填字符串，按解码后的 UTF-8 计算 **1–16 字节**，允许重复并保留空白。缺失、类型错误或注册携带 token 返回 `invalid_request`，显示名长度越界返回 `invalid_display_name`。
- 服务端每次注册生成 32 个随机字节，编码为 64 个小写十六进制字符。随机源失败返回 `resource_error`。
- 重连的 `user_id` 必须是规范的无符号 64 位十进制字符串；数字类型、前导零、符号、空白或溢出返回 `invalid_request`。
  `"0"` 等格式合法但没有对应身份的 ID 返回 `invalid_credentials`；重连 token 格式错误返回 `invalid_token`。
- WebSocket 握手成功后，必须在默认 **30 秒**内完成注册或重连的身份认证。`SessionPolicy::authentication_timeout`
  是独立的固定期限，必须大于零；追加在配置结构末尾，原有三字段、四字段初始化继续使用该默认值。
  Pong、格式错误、错误凭据和认证请求入队都不延长期限。超过期限才处理的请求不能创建身份或替换原连接。
  所属 I/O 线程通过一次性定时任务强制关闭未认证连接，不等待客户端关闭握手，也不承诺发送超时 JSON 回执；
  实际关闭时间受 EventLoop 调度影响。客户端应先及时完成认证，需要重新连接时新建 WebSocket。
  认证成功以控制线程提交身份为准，不等待客户端读取回执或房间恢复完成；此后认证定时器不再关闭该连接。
- 已认证会话默认每 **10 秒** Ping，**30 秒**无有效响应标记超时，每 **256ms** 扫描。
  所有 WebSocket 均发送 Ping；合法 Pong 或经校验通过的请求刷新响应时间，错误输入不刷新，但不改变认证截止时间。
- 服务端到达时间通过原子最大值更新，防止异步处理导致时间倒退。扫描首次发现断线或心跳超时，启动默认 **60 秒**重连宽限期，
  由 `SessionPolicy::reconnect_grace_period` 配置，必须大于零。断线与超时之间切换、错误凭据和无效请求均不延长期限。
  宽限期内保留成员、房主与准备标记。心跳超时的座位在快照中显示离线，所有游玩席恢复在线后才能开局。连接正常且恢复有效响应，或成功重连，会取消倒计时。之后再次失联会启动新的宽限期。
- 到期仍未恢复时，控制线程撤销连接代次并删除身份、token 和待完成操作；房间 worker 随后移除成员、释放席位并更新房主。
  旧 `user_id/token` 返回 `invalid_credentials`，必须重新注册并取得新身份。该规则同样适用于 ADMIN 和 bot。
  尚存连接会尽力收到 `{"event":"session_expired"}` 并关闭；通知失败不影响回收。队列和回执的强引用在各自释放后完成对象存储回收。
  清理发生于状态扫描轮次；同轮先判断恢复与到期清理，再处理控制队列，因此排队重连不能恢复同轮已删除的身份。
- WebSocket Close 不等于 logout，Drogon 的通用空闲自动断连已关闭，由未认证连接期限和已认证会话宽限期分别管理生命周期；
  新连接代次屏蔽旧消息、迟到关闭和旧发送任务。
- 从登记起 **120 秒**内从未成功加入人类或 bot 的空房由 worker 关闭，使用固定 `INITIAL_EMPTY_ROOM_TIMEOUT{120000ms}`。
  首次加入后改为每 tick 开始时检查空房并关闭；创建者取消或注销不关闭别人仍可加入的空房。
- 所有身份和房间只存内存，服务重启后失效。房间保留上一局结果至下次成功开局。

### 线程与资源归属

网络 I/O 线程持有连接自己的选择与绑定；低频注册、重连、创建、加入和注销进入容量 1024 的 MPSC 控制队列，
主 EventLoop 每 10ms 最多处理 256 条，只有该消费者访问会话目录。每轮最多推进 256 条待办，状态扫描也分批轮转，重连先检查目标会话的恢复期限。加入请求捕获外部选择，恢复沿用成员 lease，均不查询目录。
普通房间请求直接投递目标队列；成员 vector、房主仅由所属 worker 修改。
主循环、房间 worker 和网络线程调用 `send_json`，将回执及绑定变更投递到目标端点的 64 条 MPSC 邮箱。单条上限为 8192 字节。
每个 I/O loop 每 5 ms 从上次检查位置接续，每轮最多检查 256 个连接、发送 256 帧，每连接最多 16 帧、32 KiB。连续 8 个普通消息组后给自动快照和校时发送机会，分页和显式补发在消息组边界调度。发送前再次检查连接代次并更新绑定。
三平台在握手回调取得底层 TCP 连接，统一设置 512 KiB 的 Trantor 发送缓冲高水位，超限关闭该连接。应用层另有每连接 512 KiB 待发载荷预算，预留普通消息及分页组的发送空间。长组按帧生成并跨轮续发。邮箱或应用层字节预算首次溢出即封闭，所属 I/O loop 在恢复轮询时丢弃积压并断开该连接。已提交的业务操作继续生效。替换旧连接的终止回执可在旧端点封闭前投递。

进程内客户端由一个指定消费者拉取回执。例如，下列代码在应用自己的消费线程上处理已发布的消息。

```cpp
game_def::Delivery delivery;
while (endpoint->try_pop_delivery(delivery)) {
    if (!delivery.terminal && delivery.session && !game_def::is_current(delivery.session, endpoint)) continue;
    consume(delivery);  // Apply binding and terminal effects in delivery order.
}
if (endpoint->outbox_closed()) endpoint->close_outbox();
```
身份 lease 只用一个原子连接代次：0 表示未绑定、已注销或宽限期到期；断线和超时仅在宽限期内保留代次，worker 根据代次清理已撤销成员。
认证状态是单向的 `pending → authenticated / expired`，控制线程与 I/O 超时、关闭回调通过 relaxed CAS 竞争唯一终态。
注册先准备身份和目录存储，竞争失败则删除尚未发布的临时记录；重连竞争成功后才替换旧连接。
固定认证截止时间在端点发布前设置，此后只读；可信进程内适配器可保留默认的无限期限。
认证原子只仲裁结果，不承担身份数据发布；新增逻辑不使用共享锁，也不据此宣称整条认证链无锁。
每个连接的认证定时任务只捕获端点和传输对象的弱引用，不保活连接，关闭后的迟到回调无副作用。
时钟转换导致过早触发时沿用原截止时间重新安排；已认证连接的定时任务到期后直接结束。
超时记录和重连宽限期截止时间仍仅由会话控制线程访问。成员状态、连接状态、就绪标志和响应时间使用 relaxed 标量观察，
身份和成员的不可变数据通过队列发布，连接绑定只在所属 I/O 线程处理通过代次检查的回执时建立。
完成标记和房间 closed 终态使用 release/acquire，快照发布由单生产者单消费者通道同步；控制初始化通过准入标志向 poll 发布时间策略。
目录通知使用 relaxed 读写。worker 先清除通知，再尝试读锁。读锁争用时重新设置通知，继续执行已接管房间的 tick。
Boost 负责队列发布与回收，共享所有权负责跨线程保活；停止标志只表示停止请求，资源回收仍依赖线程退出等待。
`UserConnection` 保存身份、成员和目标选择。所属 I/O loop 的轮询表保存传输弱引用，定时轮询会移除已关闭或过期的条目。

正式停机顺序为 **停止业务准入 → 清理会话 → 关闭房间并等待全部游戏 worker 退出（默认最多 30 秒）→ 系统 API 终止进程**。
`GameServer::request_stop(int exit_code = 0) noexcept` 只发布经过 `is_always_lock_free` 静态验证的原子请求，可从其他线程或信号处理器调用并返回，
不排队回调、不分配内存、不记录日志、不等待线程。请求位和退出码共同保存在一个原子值中，无额外待发布数据；
relaxed CAS 保留第一个非零退出码，后续正常或失败请求都不能覆盖它（POSIX 最终保留退出码低 8 位）。
请求状态与执行清理的 `stopping` 状态分开：主 EventLoop 每 10ms 的控制轮询观察请求，唯一一次设置 `stopping`，
停止业务准入，取消控制与房间快照定时器、发布空快照，依次执行 `SessionService::cleanup()` 和 `GameThreadMachine::cleanup()`。停机不等待 I/O loop 领取空快照或消费邮箱。

worker 的 `join` 仍在所有 AOP/锁之外，优先完成当前已经开始的执行及房间收尾，不保证处理完所有排队请求。
清理期间 Drogon 网络循环保持存活，worker 的异步输出仍有有效投递目标，但不等待发送、WebSocket 关闭握手或关闭回调。
worker 清理返回 `true` 时立即调用 `LYCANMASX_FORCE_EXIT(exit_code)`；超时兜底也使用同一宏。宏仅求值参数一次，转发至 SYS 模块的 `[[noreturn]] noexcept` 平台函数。
Windows 使用 `TerminateProcess(GetCurrentProcess(), exit_code)`，意外返回时调用 `RaiseFailFastException`；Linux/macOS 使用 libc `::_exit(exit_code)`。
不调用 `app().quit()`，不进入 Drogon 清理或静态析构流程，监听线程、I/O 线程和连接资源交给操作系统回收。
网络发送、最后一条业务回执和缓冲日志均不保证完成；没有输出队列排空或日志刷新等待。

worker 退出等待上限通过 `ServerOptions::worker_shutdown_timeout` 在启动时配置，类型为 `std::chrono::milliseconds`，默认 **30 秒**
（`DEFAULT_WORKER_SHUTDOWN_TIMEOUT`）。值必须大于零，否则启动回滚并返回非零；超出时钟可表示范围的截止时间饱和到时钟最大值，避免溢出。
例如 `options.worker_shutdown_timeout = std::chrono::seconds{10};` 可设置为 10 秒；启动时复制配置，运行期间不可动态更改。
在会话清理完成、调用 `GameThreadMachine::cleanup()` 前启动一次独立监控线程，
使用单调时钟保存固定截止时间；计时不依赖主 EventLoop 或 Drogon I/O 线程，重复停机请求不会延长期限。
到期进程仍存活时直接强退，默认退出码为 1；已有非零退出码则保留首个值。此时尚未退出的 worker 会被操作系统结束，
不再保证房间收尾、线程局部析构或当前业务执行完成。期限内成功退出的 worker 仍走原有 join 和房间收尾。
清理返回 `false` 时发布失败退出码，开启诊断日志时输出一次错误，仍在原截止时间强退。
监控线程只捕获截止时间的独立副本，不访问 worker、连接或 EventLoop 对象；成功停机时由进程终止一并回收，无需取消或等待监控线程。
若监控线程无法创建、分离或等待，则立即按失败强退，避免失去超时兜底后无限等待；超时线程不记录日志、不等待 I/O。
实际终止时刻仍受操作系统调度影响。启动前失败仍回滚并返回非零值；正常停机完成后 `GameServer::run()` 不返回。
Drogon 默认信号处理已禁用；Windows Ctrl+C/Ctrl+Break、Linux/macOS `SIGINT`/`SIGTERM` 都只发布上述请求，
信号处理器不做日志、加锁或 join。Windows 关闭控制台、注销和关机事件仅尽力发布请求：系统可在处理器返回或期限到达时终止进程，
这些外部终止方式无法提供 worker 必定收尾的保证，正常停机应使用 Ctrl+C/Ctrl+Break 或接口请求。
Windows 服务端在注册停机处理器后显式恢复 Ctrl+C 投递，以便从 Git Bash 等启动器继承“忽略 Ctrl+C”设置时仍能正常停机。
正常运行中的单连接关闭、未认证超时及会话过期处理保持原有语义。
平台行为依据：[TerminateProcess](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-terminateprocess)、
[Windows 控制台事件](https://learn.microsoft.com/en-us/windows/console/handlerroutine)、[libc _exit](https://man7.org/linux/man-pages/man2/_exit.2.html)。
设计源图为 [olroom_design.txt](src/GAME_RT/olroom_design.txt)，对应渲染图为 [olroom_design.png](src/GAME_RT/olroom_design.png)。
图中给出了 worker 结算后的事件、快照和连接发送路径。各 I/O loop 的快照通道及端点邮箱见上文“线程与资源归属”。

## 运行期阻塞检查

范围为服务启动成功后到收到停机请求前。房间关闭和槽位回收可以发生在服务正常运行期间。

| 调用位置 | 哪个线程会受影响 | 处理方式 |
| --- | --- | --- |
| `GameThreadMachine::create_room` | 主 EventLoop 建房时与目录读写竞争 | 已改为尝试写锁一次，争用返回 `busy`。 |
| `GameThreadMachine::get_room_list` | 主 EventLoop 每秒刷新列表时与目录写入竞争 | 已改为尝试读锁一次，失败保留旧快照，下个周期再刷新。 |
| `room_q_worker_` 接管新房间 | worker 读目录时，已接管的房间也可能延迟执行 | 已改为尝试读锁，争用时保留接管通知，继续本轮其余工作。 |
| `retire_room_` 释放槽位 | worker 关闭单个房间时与其他目录访问竞争 | 已改为运行期尝试写锁，争用时保留槽位和所有权，下轮只重试释放。 |
| Drogon/Trantor 诊断日志 | WebSocket 解析等框架路径在调用线程写标准输出，错误级别还会同步刷新 | `ServerOptions::enable_logging` 生产默认 `false`，在启动时关闭默认通道的输出和刷新。诊断时设置 `options.enable_logging = true` 并传给 `GameServer::run(options)`，沿用配置的日志输出。 |
| `GameContext::process_lobby(Start)` 抽取种子 | 过去房间 worker 每局同步访问系统熵源 | 启动线程在创建 worker 前为每个 worker 独立播种。开局只取本地生成器的 64 个随机位，显式种子仍可复现。 |
| 房间列表快照 | 过去主 EventLoop 和查询线程可能竞争同一个原子智能指针内部锁 | 主循环按 I/O loop 发布最新值，查询读取本地快照。 |
| `send_json` 投递 | 过去慢回调会停住调用方 | 使用固定容量邮箱，房间和控制线程只投递，由连接所属 I/O loop 消费。 |
| Drogon 静态文件回退 | 文件路由可能在 I/O 线程同步检查和读取文件 | 游戏监听端口在进入 Drogon 路由前拒绝普通 HTTP。 |
| Drogon 普通 HTTP 请求体 | 较大的请求体可能在 I/O 线程写入临时文件 | 官方 HTTP 请求流模式配合零正文上限，应用在同步请求回调中拒绝可见的正文声明。 |
| `room_q_worker_` 的 `sleep_until` | 活动 worker 按 64 ms 扫描，空闲 worker 按 128 ms 复查，期间新工作可能等到下一轮 | 这是当前 tick 调度。若需缩短首次接管延迟，可在登记房间时唤醒空闲 worker，并保留单调时钟的 tick 截止时间。 |

另有几处延迟来自排队或同线程计算。控制队列和房间队列采用 Boost `mpsc_weak_queue`，生产者暂停发布可能让本轮 `pop` 暂时失败，消费者在后续轮次重试。
`SessionService::poll` 每轮最多推进 256 条控制请求、256 个待办会话。到期扫描按会话 ID 轮转，每轮最多检查 256 个会话。游戏结算、JSON 编解码、聊天逐成员投递以及内存分配均占用对应工作线程。
连接 ID、游戏 ID、心跳时间和房间阶段使用的 CAS 循环在竞争时可能重试。AOP guard 的条件变量等待接口在生产运行路径没有调用点。

## 独立测试

测试仅依赖已有 C++/Boost/Drogon 环境，不需要浏览器或外部服务。先显式构建，再单独测试。
Release 默认最多并行运行 32 项测试。规则层逐一开局并推进 32 个预设，默认 WebSocket 整局覆盖标准场、6 人明牌场、动物梦境、云端探查。在 `src_backend/` 下运行 `ctest --preset release-full` 可执行包含全部 32 个 WebSocket 预设的套件。可用 `-j 4` 调整并行数。

随机对局分为 `templates`（随机牌组和房规）、`actions`（按私有快照选择操作）和 `disruptions`（错误请求、重连和离场）。默认每组从种子 7890 起运行 8 局。扩跑示例为 `src_backend/build/release/bin/random_match_tests actions --seed 12000 --cases 100`，Windows 可使用同名的 `.exe`。失败时按输出的组和种子以 `--cases 1` 重放。输出分别统计正常胜利及达到 160 个窗口采样上限的局数。
会话和网络场景对独立请求先批量投递，再按客户端与操作类型收集回执；
同一房间的顺序请求可共用一个消费周期，跨房间响应允许乱序。入房确认、重连、选主和关闭等必要依赖仍设置等待边界。
生产扫描周期和房间缓存刷新周期不变，不添加测试专用入口。
网络测试由父进程运行客户端并做最终断言，`game_network_fixture` 子进程运行真实服务端，使用系统分配的回环端口。
就绪、停机请求和暂停/放行命令通过测试端专属 stdin/stdout 管道传递，不增加生产协议或测试接口。
子进程成功退出后，父进程检查退出码和 TCP 断开，不要求收到 WebSocket Close 帧或最后的业务回执。
失败时父进程只终止并回收自己启动的测试子进程。

- `game_session`：同名用户的独立凭据、可信注册必填字段、错误凭据不改变连接或活跃时间、注销隔离、
  成员与权限、16/17 人边界、宽限期内离线占位、满员恢复、交换删除选主、force_abort 幂等、连续请求处理、
  force_kick、跨房弱引用、连接代次、背压恢复、满队列注销及关闭竞争。测试请求在 worker 释放最后一份引用时可以暂停该 worker。
- `game_network`：真实回环 WebSocket，覆盖缓存发现与目标选择、无 ID 操作、非法路由字段、已提交请求不重定向、
  失效缓存不回退、权限、8191/8192/8193 字节消息、显示名的 UTF-8/转义/分片边界、
  跨进程重启凭据隔离、完整 ID 与 token 重连认证及错误输入、注销和停机，超时 45 秒。
- `game_session_expiry`：通过公开接口与可控扫描时间验证断线/心跳超时宽限期、边界、恢复与再次失联、错误凭据不续期、
  同轮回收优先于排队重连、身份与端点释放、通知失败、ADMIN/bot 回收、满队列及已入队/未入队的入房与恢复回收、迟到回执隔离和选主。
- `game_session_zero_grace` / `game_session_negative_grace`：独立进程验证非正宽限期被拒绝且初始化失败被缓存。
- `game_session_authentication`：固定认证截止时间、有效活动与失败认证不续期、排队超时、过期重连不替换原连接、
  认证完成后继续恢复房间，以及注册/重连与超时并发竞争、失败临时身份回收。
- `game_session_zero_authentication_timeout` / `game_session_negative_authentication_timeout`：独立进程验证非正认证期限被拒绝且失败被缓存。
- `game_session_settlement_close_race` 在独立线程关闭有活动对局的房间，同时投递管理员中止，核验成员资格回收。
- `game_network_expiry`：真实回环连接验证心跳无响应与明确断线后的回收、终止通知与关闭、旧凭据失效、新身份登记和存活对照连接。
- `game_network_authentication`：真实回环连接验证静默、持续 Pong、错误凭据、格式错误均不能延长未认证期限，
  提前关闭后的迟到定时回调无害，正常注册及重连在认证期限之后仍能处理房间请求。
- `game_network_shutdown`：通过公开房间接口在全部 8 个 worker 正在执行的回执适配器中暂停，并保持真实业务积压；
  发起重复停机，确认清理已经开始而进程仍存活，再放行 worker，要求 5 秒内退出。
  测试端为每个 worker 注册线程局部析构标记，父进程核验执行结束及全部线程正常退出，防止强杀被误判为 join 成功。
  全部 Drogon I/O 回调同时暂停且永不放行，验证退出不依赖网络清理；覆盖已认证、未认证和 HTTP 握手未完成连接，
  普通退出、等待期间非零退出码优先、SIGINT/SIGTERM，以及 Windows 原生 Ctrl+C/Ctrl+Break。Windows 子进程在启动服务前设置“忽略 Ctrl+C”，验证服务能够恢复投递并正常清理。
  短暂暂停仍处于生产 30 秒等待期限内；整项测试有 45 秒的测试工具故障兜底。
- `game_network_shutdown_timeout`：通过公开启动配置将等待期限设为 **2 秒**，持续暂停全部 worker 和 Drogon I/O，不放行；
  验证不提前退出、到期后 1 秒内终止、退出码为 1 或保留先前错误码、连接断开且没有 worker 正常退出标记。
  等待到期限的 3/4 时再次请求停机，退出容差小于请求偏移，确保能发现错误的重新计时；两个子场景共约 4～5 秒，整项超时 25 秒。
  网络测试还会快速断言 `ServerOptions{}` 的默认等待时长仍为 30 秒，生产代码没有测试宏或测试专用分支。
- `game_network_startup_failure`、`game_network_zero_shutdown_timeout`、`game_network_negative_shutdown_timeout`：独立进程验证无效 I/O 线程数、
  非正 worker 等待时长均启动失败、停止接纳控制请求并丢弃待处理操作，每项超时 10 秒。
- `olroom_lifecycle`、`olroom_periodic`、`olroom_concurrent`、`olroom_shutdown`：弱引用列表、idle 生命周期、直接重复/并发关闭、
  启动与关闭竞争、终态幂等、精确队列容量、周期消费、多生产者进展、槽位复用及清理竞争，每项超时 30 秒。
- `aop_shared` 验证两类锁盒尝试获取锁时的互斥、共享与争用返回值，以及写 guard 的等待、通知、超时和异常释放。
- `game_network_logging_off` 和 `game_network_logging_on` 通过服务端事件循环验证默认静默和显式启用时的错误日志输出与刷新。
- `game_network_outbox` 暂停一个真实 I/O loop，验证另一个 loop 和房间继续工作、队满端点单独断开，以及恢复后的查询读取最新快照。
- `game_network_handshake` 在回环连接上验证合法升级、游戏帧、普通路由及不合法的握手，带正文的用例只发请求头并等待最终拒绝响应。

GitHub Actions 中的 **Native Release verification** 支持手动运行 Windows/MSVC、Linux/GCC 和 macOS/Apple Clang 三个任务。每个任务分别下载官方依赖、构建 Release、运行 CTest，并保存依赖版本与测试日志。
`game_network_watermark` 验证升级后实际 TCP 发送积压触发慢读连接关闭。`game_network_fragment_control` 验证分片注册请求插入 Pong 后仍能收到用户 ID，同一连接再次注册返回 `already_authenticated`，并覆盖 8192 字节边界。

房间测试通过公开接口验证模块，不提供生产测试开关，不实际等待两分钟初始空房期限。
房主或 ADMIN 通过 `game_request` 的 `start` 动作开局。WebSocket 对局测试覆盖准备、开局、终局及重新开局。
普通状态检查与入队不构成原子预约，关闭与已开始操作的竞争按上述生命周期契约处理。

Windows：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File ./src_backend/scripts/test-release.ps1
```

Linux / macOS：

```bash
bash ./src_backend/scripts/test-release.sh
```

两个脚本均可用第一个参数选择 CTest 测试预设，默认使用 `release`，传入 `release-full` 即运行完整套件。
CTest 已在 PATH 时也可在 `src_backend/` 下执行 `ctest --preset release`。缺少产物、测试失败或无可运行测试时返回非零退出码。
Windows 回环测试需要允许本机 TCP/WebSocket 连接，沙箱可能以套接字权限错误阻止执行。

真实 30 秒的 `shutdown_timeout_slow` 验证保留为手动模式，**不注册到默认 CTest**，也不由构建脚本运行。
它沿用相同断言，使用未覆盖的生产默认配置；两个子场景共约 60 秒，允许每次期限后 5 秒的调度容差。需要时在仓库根目录单独运行：

```powershell
# Windows
& "./src_backend/build/release/bin/game_network_tests.exe" "./src_backend/build/release/bin/game_network_fixture.exe" shutdown_timeout_slow
```

```bash
# Linux / macOS
./src_backend/build/release/bin/game_network_tests ./src_backend/build/release/bin/game_network_fixture shutdown_timeout_slow
```

此命令只使用已有构建产物，失败返回非零退出码，不隐式构建。

## 手动投递性能对比

Release 构建同时生成 `olroom_benchmark`，它不会由构建或 CTest 自动运行。Windows 手动执行：

```powershell
./src_backend/build/release/bin/olroom_benchmark.exe > ./src_backend/build/release/olroom-benchmark.csv
```

Linux / macOS 使用 `./src_backend/build/release/bin/olroom_benchmark`，输出同样可重定向到 `src_backend/build/release/` 下。
基准分别使用 1、4、8 个生产者，每个生产者尝试 100000 次投递，对比每次
`get_room_list + 外部查找 + lock + is_available + get_state + request_push`（`snapshot_each_push`）与缓存弱引用后
`lock + is_available + get_state + request_push`（`cached_weak_ptr`）。两组均包含临时强引用获取、执行层和房间状态查询以及引用释放成本；
前者故意每次分配并查询目录快照，用作未缓存基线；不是生产路径，也不能与历史 acquire_room 基线混同比较。基准在计时前有界等待异步创建的房间可用，启动等待不计入投递耗时。

CSV 包含预填充队列（`prefilled`）和初始空队列（`initially_empty`）两种负载，消费者在测量期间持续运行，
不再声称预填充队列全程保持满状态。报告调度配置、成功/拒绝数量、总耗时、每次尝试的平均线程耗时和抽样 p50/p99。
平均线程耗时包含测量循环和抽样开销；每 256 次抽样一次，分位数受时钟分辨率与线程调度影响。
投递尝试速率不能视为游戏消费吞吐，周期消费场景的成功比例也可能不同；不设置跨机器的性能通过阈值。

## 手动调度性能基准

同一程序的 `--scheduler` 模式只通过公开接口观测调度，不加入默认构建执行或 CTest。Windows 手动执行：

```powershell
1..3 | ForEach-Object {
    ./src_backend/build/release/bin/olroom_benchmark.exe --scheduler > "./src_backend/build/release/olroom-scheduler-64rooms-64ms-idle128ms-run$_.csv"
    if ($LASTEXITCODE -ne 0) { throw "Scheduler benchmark run $_ failed" }
}
```

Linux / macOS 使用相同参数调用无 `.exe` 后缀的程序。每个场景持续施加载荷 5 秒，统一使用 64ms 扫描 tick，
实际执行频率受业务耗时及操作系统调度影响。场景覆盖 0、1、8、32、64 个无请求房间；
1、64 个房间分别由 1、4、8 个生产者持续投递；以及 64 个房间中的一个热房间由 4 个生产者投递，
同时每 1ms 观察并补充同 worker 的其他 7 个探测房间。满队列生产者退避 1ms，避免只测失败尝试速度。
异步创建等待、线程准备、统计和输出均在测量窗口外；场景之间确认目录槽位已释放，保证探测房间的分配关系。

CSV 用 `scheduler`、`scan_ms`、`idle_ms`、`requests_per_tick` 明确记录调度模型、活动扫描、空闲复查和批次预算，
分别报告成功、拒绝、实际出队量及最终积压。测量开始时队列为空；结束加载后先停止并等待生产者，
关闭全部房间并等待 `closed`，再结束吞吐和 CPU 计时。随后利用保留的强引用填满队列，
由 `最终剩余请求数 = 房间数 × 1024 − 填充成功数` 和 `实际出队量 = 成功入队量 − 最终剩余请求数` 推导消费量。
填充计数在窗口外，吞吐分母 `wall_ms` 包含关闭收尾，`load_ms` 单独记录加载时间。
出队量包含回收阶段拒绝积压时的取出量，不等于成功执行的业务操作数。

CPU 使用整个进程的用户态与内核态时间之和，Windows 调用 `GetProcessTimes`，Linux/macOS 调用 `getrusage`；
采集失败直接报错。`process_cpu_pct = process_cpu_ms / wall_ms × 100`，按单核 100% 定义，包含 worker、生产者及观测线程。
CPU 原始计数仅作为辅助信息，低负载零读数不能解释为零开销，单次百分比不能用于判断优化效果。
公平性列记录探测队列从满到观察到可再次入队的容量恢复间隔 p50、p99、最大值及无进展房间数；
这些是观察到的调度进展指标，不是请求完成延迟。分位数只含完成的间隔；最大值也纳入加载结束时尚未恢复的等待时长，
此未完成部分是下界。无进展房间指加载窗口内没有观察到一次容量恢复的探测房间。

此前 128 间房配置的对比先构建 20ms 扫描、256 条预算的普通 tick 版本，并对完整场景顺序运行三轮，保存为
`src_backend/build/release/olroom-scheduler-20ms-256-run1.csv` 至 `run3.csv`；其房间请求周期为 1ms、空闲复查为 100ms。
当时 64ms 扫描、256ms 空闲复查的三轮保存为 `src_backend/build/release/olroom-scheduler-64ms-256-run1.csv` 至 `run3.csv`。
按相同负载、房间数和生产者数比较实际出队吞吐的中位数及最小/最大值，前后预算均为 256 条。
历史 `olroom-scheduler-before.csv` / `olroom-scheduler-after.csv` 保留原样，属于此前协程与普通 tick 的对照，不混用为本次基线。
基准仍使用无业务负载的请求，结果描述纯队列与调度成本，不代表 WebSocket、序列化或实际游戏吞吐，不设跨机器 CPU 或吞吐硬阈值。

## VS Code

1. 在 VS Code 中打开仓库根目录，安装工作区推荐扩展。
2. 首次通过“终端 → 运行任务”选择 **Dependencies: Download Environment**。
3. 按 **Ctrl+Shift+B**（macOS 为 **Cmd+Shift+B**）执行 Release 配置与编译。
4. 运行 **Run Game Server (Release)**；独立运行 **CMake: Test Release** 验证执行层及网络会话。

这三个阶段互不通过任务依赖自动触发。IntelliSense 使用 CMake Tools 和生成的编译数据库。
CMake Tools 选择 `release` 预设，并在打开项目时配置，刷新源文件及头文件所属目标的 IntelliSense 信息；
此步骤不下载依赖、不编译、不运行测试。首次缺少依赖环境时，先下载环境，再运行 **CMake: Configure** 或构建任务。

## 使用依赖

项目通过 `lycanmasx_dependencies` 接口目标传递以下 CMake 目标：
`Boost::headers`、`Boost::intrusive`、`Boost::lockfree`、`Boost::static_string`、`Threads::Threads`、`CURL::libcurl`、
`Drogon::Drogon`、`nlohmann_json::nlohmann_json`。
`boost-static-string` 由两套 download-env 入口通过同一清单安装；代码可直接包含 `<boost/static_string.hpp>`，
使用 `boost::static_string<N>`。它是头文件库，通过 `Boost::static_string` 传递所需依赖，无需手写头文件路径。
Drogon 使用 `find_package(Drogon CONFIG REQUIRED)` 查找，通过导出目标传递头文件、
编译定义及 Trantor、OpenSSL、JsonCpp 等链接依赖，不手写安装路径或额外链接 TLS 库。
新增 Boost 组件时，先将对应的 `boost-*` 端口加入 `src_backend/vcpkg.json`，再单独运行环境下载脚本。
需要链接或使用导出目标的组件还应在 `find_package(Boost ... COMPONENTS ...)` 中声明，
并将相应 `Boost::<component>` 加入目标链接列表；安装的常用组件不会自动全部链接进程序。

新增源文件须显式加入对应 CMake 目标。更新依赖时重新运行 download-env，再分别运行 build-release 和 test-release；
普通项目配置、构建和测试使用已经安装的依赖，不自动访问网络或升级版本。
依赖管理依据 [vcpkg 清单模式](https://learn.microsoft.com/en-us/vcpkg/concepts/manifest-mode) 和
[CMake 集成](https://learn.microsoft.com/en-us/vcpkg/users/buildsystems/cmake-integration)。
