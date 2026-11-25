# 项目约定

## 通用规则

### 工程配置与脚本

- 前后端各自使用项目内的 `build/` 保存生成文件、依赖和测试结果。保持 `/src_backend/build/` 和 `/src_frontend/build/` 被 Git 忽略。
- 共享配置中不得写死个人机器的编译器路径、盘符或 SDK 安装路径。
- `.vscode/` 中可共享的任务、扩展推荐和 IntelliSense 配置应纳入版本管理。VS Code 的默认构建快捷键 `Ctrl+Shift+B`（macOS 为 `Cmd+Shift+B`）只触发构建任务。
- Windows 使用 PowerShell 脚本，Linux / macOS 使用 Bash 脚本，两套脚本的职责和失败语义保持一致。脚本必须根据自身位置定位项目，正确处理含空格的路径，并将失败传递为非零退出码；测试脚本遇到缺少产物、测试失败或无可运行测试时也必须失败。
- 修改构建入口、产物路径或 VS Code 任务时，同步更新 `README.md` 中的使用说明。
- 文本格式遵循 `.editorconfig` 和 `.gitattributes`。Bash 脚本必须保持 LF 换行，避免 Windows 检出后无法执行。

### 测试与验证

- 依赖方向只能由测试端指向生产端：测试代码可以包含生产代码，生产代码不得包含或依赖测试代码。
- 不要为每个细分小函数或小功能分别编写独立测试。编写测试前应先明确模块的职责、输入输出及预期行为，再围绕模块编写整体测试。
- 整体测试应通过模块的公开接口，重点验证模块在各种异常输入（如空输入、格式错误、越界值和边界条件）下能否按约定工作，确保错误处理和模块状态符合预期。
- 修改源码后，先显式构建，再单独测试。根据改动范围验证实际行为、错误处理和受影响的边界条件。纯文档修改无需编译。
- 按是否访问真实 AI 厂商端点区分普通测试和实连测试。普通测试不得读取真实密钥或访问外部 AI API。真实 API 测试必须显式运行，构建、普通测试及其默认 CI 任务均不得间接调用实连入口。
- 汇报验证结果时说明实际使用的平台和工具链。Windows 上通过 Git Bash 执行脚本，只能证明该环境下的脚本行为，不能当作原生 Linux / macOS 验证。

## 后端约定

### 工程配置与跨平台

- 项目使用 C++20、CMake 3.21 及以上版本和 Ninja；保持 `CXX_STANDARD_REQUIRED ON`、`CXX_EXTENSIONS OFF`，避免依赖编译器专有语言扩展。
- 使用目标级的 `target_*` 命令配置编译选项、头文件路径和依赖；MSVC 与 GCC / Clang 的专属选项按工具链区分。新增源文件须显式加入对应 CMake 目标。
- 通过 `PATH`、工具发现机制、环境变量或个人 `src_backend/CMakeUserPresets.json` 选择工具链。保持 `/CMakeUserPresets.json` 和 `/src_backend/CMakeUserPresets.json` 被 Git 忽略。
- 平台专属 API 应集中封装并使用平台条件编译，公共接口和通用业务代码保持跨平台。文件名及 `#include` 路径必须大小写一致，兼容大小写敏感的文件系统。
- C++ 格式遵循 `src_backend/.clang-format`。IntelliSense 使用 CMake 提供的配置或编译数据库。

### 第三方依赖与环境下载

- 依赖通过 `src_backend/vcpkg.json` 声明，不设置 `builtin-baseline` 或版本覆盖。每次显式运行环境下载脚本时同步官方 vcpkg 最新 HEAD，并解析一次 Drogon 官方默认分支的 HEAD。Drogon 通过当次官方端口生成的 overlay 按完整提交 SHA 安装，其余依赖使用当次端口树中的版本。`environment.json` 记录 vcpkg 和 Drogon 的实际提交。Boost 只显式选择常用库和本项目用到的 `boost-*` 组件，由 vcpkg 补齐必要的传递依赖，不使用完整 `boost` 元包；其他依赖为 curl、支持 HTTPS 的 Drogon 和 nlohmann-json，Drogon 的 TLS 依赖由 Trantor 传递引入 OpenSSL。
- `src_backend/scripts/download-env.ps1` / `src_backend/scripts/download-env.sh` 独立下载、构建和安装第三方依赖，不配置或编译本项目，也不运行项目测试。环境文件、下载和默认缓存均置于 `src_backend/build/dependencies/`。
- 项目 CMake 使用 `src_backend/cmake/dependencies-toolchain.cmake`，保持 `VCPKG_MANIFEST_INSTALL=OFF`；不得让项目配置或默认构建隐式下载、安装依赖。
- 不默认安装 Boost.Python 等未使用组件；Windows 使用 MSVC。新增或升级依赖时，检查最新端口的平台支持，以及编译器、CRT 和 triplet 是否一致。
- 修改依赖清单后须单独重新运行环境下载脚本；使用导出的 CMake 目标传递头文件路径、链接库和编译定义，不手写库安装路径或全局链接目录。

### 构建与测试

- 后端 Release 产物放在 `src_backend/build/release/`。
- `src_backend/scripts/build-release.ps1` 和 `src_backend/scripts/build-release.sh` 只负责 CMake 配置、工程生成与 Release 编译，不运行测试。
- `src_backend/scripts/test-release.ps1` 和 `src_backend/scripts/test-release.sh` 只对已有 Release 构建产物运行 CTest，不隐式配置、编译或调用构建脚本。
- WebSocket 退出测试依赖本机回环 TCP 连接和进程退出信号，在限制这些操作的沙箱中可能失败。
- 可以在 CMake 配置阶段通过 `add_test` 注册测试，但不得通过构建后的命令或默认构建目标自动执行测试。
- VS Code 的 `CMake: Test Release` 是独立测试任务，不得添加构建任务依赖。
- 生产代码文件（包括源文件和头文件）中不得出现测试相关宏、测试函数、测试专用条件编译分支，也不得引入测试头文件或其他测试相关内容。

### 锁设计与 AOP

多线程数据交换设计过程中，如果可以，优先使用无锁数据结构，允许引入boost，确保高性能和正确性，而不是直接想着加锁。

使用无锁结构时，应明确生产者 / 消费者模型、数据发布方式及对象生命周期；涉及自定义原子内存序或节点回收时，需要说明其正确性依据。不得用 `volatile` 代替线程同步，也不得仅因使用了 `std::atomic` 就宣称实现一定无锁。

如果有使用锁的必要，使用面向切面编程的锁盒保护数据安全，不要直接使用裸的互斥锁或标准库对互斥锁的简单RAII封装。

- 多线程业务代码禁止使用裸 `mutex`、`std::lock_guard`、`std::unique_lock`、其他标准锁 guard，或自行封装 `SRWLOCK` 等平台锁。
- 需要共同保护的数据集合必须集中到一个结构体中，整体使用 `src_backend/src/SYS/aop.hpp` 的 `aop::LockBox<T>` 或 `src_backend/src/SYS/aop_shared.hpp` 的 `aop::LockBoxShared<T>` 保护；不得把锁与受保护数据分散存放。前者通过显式的 `aop::LockGuard<T>` 访问；后者根据访问目的使用显式的 `aop::ReadLockGuard<T>` / `aop::WriteLockGuard<T>` 和 `acquire_read_lock()` / `acquire_write_lock()`。
- 读 guard 只提供 `const T` 访问；指针指向的对象和 `mutable` 成员并不因此受到深层只读保护，修改它们必须有独立且明确的同步依据。共享锁不保证读写公平性或有界获取延迟，不提供锁升级或降级接口。
- 唯一底层实现例外是上述两个头文件内部实现锁盒及其 guard 所需的私有同步原语；该例外不允许在业务代码中绕开锁盒。
- 条件变量等待必须复用当前 guard 的 `wait` / `wait_for` / `wait_until`，不得额外创建锁，也不得手动解锁后继续访问盒内数据。
- `LockBoxShared` 仅写 guard 支持条件变量等待，使用 `std::condition_variable_any`；谓词在写锁内执行，仍禁止嵌套其他 AOP/锁。
- 禁止任何 AOP 或锁作用域相互嵌套，无论获取的是同一个锁盒还是不同锁盒。
- 每个 AOP / 锁作用范围必须包裹在独立的一对花括号内；在左花括号前一行注释说明保护对象、操作目的，并明确说明内部及调用链禁止嵌套其他锁。例如：

```cpp
// AOP：更新 State 中的命令队列；作用域内部及调用链禁止嵌套其他 AOP/锁。
{
    aop::LockGuard<State> guard = state.acquire_lock();
    guard->commands.push_back(command);
}
```

- 禁令包含经辅助函数、回调、异常处理、构造或析构间接获取其他锁；不能只检查源码中可见的花括号嵌套。
- 辅助函数可以接收现有 guard 或当前受保护状态的引用，但不得自行再次加锁，也不得保存这些引用供作用域外使用。
- guard 必须在该花括号内创建并销毁，不得移出或返回。禁止将盒内数据的指针、引用、迭代器带出 guard 生命周期；锁外使用独立副本或已移出的独占资源。句柄值快照必须有明确的资源存活保证。
- 依靠退出花括号作用域释放锁。阻塞 I/O、进程/线程退出等待和资源回收应分阶段执行，避免持锁等待另一个需要该锁的线程。
- 不持锁的操作生命周期标记必须在 guard 作用域之外创建、销毁；其清理若要获取锁，必须先确保原 guard 已销毁。

### 类的设计

我不喜欢单例模式。如果一个类只用到一次，并且它没有显然被实例化的必要，那么应该把那个类当成有private和public的命名空间来用，里面的函数和变量都保持inline static。
那个只用一次的类直接使用命名空间解析的方法调用内部公开函数就可以了，实例化它是多此一举的。

如果一个类需要全局初始化一次，应在类内静态函数中使用函数局部静态标志，初始化逻辑放在立即调用的 lambda 中，例如：

```cpp
inline static bool initialize() noexcept {
    static const bool initialized = []() noexcept -> bool {
        // 执行初始化；可恢复的失败在这里处理并返回 false。
        return true;
    }();
    return initialized;
}
```

- 函数局部静态变量保证其初始化的线程安全，但不保护初始化后的共享数据读写；这些读写仍须遵守前文的无锁设计或锁盒规范。首次初始化必须在 AOP / 锁作用域之外完成；初始化调用链不得递归进入同一静态变量的初始化。
- 上述写法会缓存初始化结果；返回 `false` 后不会在后续调用中自动重试。需要重试时应明确设计状态和并发行为。
- 静态布尔标志不会自动执行资源清理。需要一次性清理时应提供明确且幂等的清理入口，先停止资源使用并等待相关线程结束，再回收资源；不得持锁等待线程退出，也不得依赖不同翻译单元静态对象的析构顺序。

类的函数设计应尽量保持 `noexcept`，在内部处理可恢复错误，并通过错误码或 `std::optional` 表达失败。`noexcept` 必须与实际调用链一致：可能抛出的操作应在合适边界处理，避免异常越过 `noexcept` 边界导致进程终止。失败后应保持状态有效，不得吞掉错误后返回成功。

类内辅助计算函数设计尽量保持 `constexpr` 。

### 变量命名规范

- 函数和变量统一使用小写下划线命名法（`snake_case`），包括函数参数、局部变量和成员变量，例如 `process_request`、`request_count`、`buffer_size`。
- 参数常量（如容量上限、重试次数等固定配置值）使用 `constexpr` 声明，名称采用全大写下划线命名法（`UPPER_SNAKE_CASE`），例如 `constexpr int MAX_RETRY_COUNT = 3;`。

### 注释规范

- 类的公开接口应使用清晰、简洁的英文文档注释，说明接口用途、每个参数的作用和返回值的含义；存在错误码、空值等失败返回情况时，应说明其含义。
- 文档注释使用 `/** ... */` 形式，并通过 `@param`、`@return` 描述参数和返回值。无参数或无返回值的接口无需编写对应条目，但是仍需要编写 `@brief` 。
- 代码中的关键位置应使用简洁的双斜杠英文注释（`//`），说明这样实现的用意、关键约束或设计取舍。修改实现时应同步更新相关注释。

## 前端约定

### 构建与发布

- 前端静态发布文件放在 `src_frontend/build/dist/`。

### 普通测试与 AI 实连测试

- 普通测试统一通过 `src_frontend/scripts/test-release.ps1` 或 `src_frontend/scripts/test-release.sh` 运行。对已有 Release 产物检查入口、浏览器交互和图鉴。AI 适配器的模拟回归使用虚构凭据，在本机拦截请求并模拟响应。
- 真实 AI API 测试通过 `src_frontend/scripts/test-ai-live.ps1`、`src_frontend/scripts/test-ai-live.sh` 或在 `src_frontend/` 下运行 `node --run test:live` 单独执行。
