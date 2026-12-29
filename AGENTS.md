# 项目约定

[构建与运行](docs/README.zh-Hans.md#build) · [测试入口](docs/README.zh-Hans.md#development) · [后端开发](src_backend/DEVELOPMENT.md) · [前端开发](src_frontend/DEVELOPMENT.md) · [对局引擎](src_backend/src/GAME_LOGIC/ENGINE.md)

## 构建与验证

- 修改源码后，在受影响工程的 `scripts/` 下先运行 `build-release`，再单独运行 `test-release`。纯文档改动无需编译。汇报实际验证的平台、工具链和范围。
- `download-env`、构建、测试各自独立，VS Code 任务也一样。构建不自动下载依赖或运行测试，测试只使用已有产物。生成物、依赖和测试结果放在各自工程的 `build/` 下。
- 修改依赖清单后单独运行 `download-env`。沿用[后端依赖更新策略](src_backend/DEVELOPMENT.md#哪些操作会改变依赖)，`vcpkg.json` 不设置 `builtin-baseline` 或版本覆盖。
- Windows 用 PowerShell，Linux 和 macOS 用 Bash。两套脚本从自身位置定位项目，支持含空格的路径。失败返回非零，缺少测试产物或无可运行测试也算失败。
- 优先通过模块公开接口验证完整场景、错误和边界。生产代码不依赖测试代码，也不加测试专用宏或分支。
- 普通测试使用虚构凭据，在本机模拟 AI 响应。构建、普通测试和默认 CI 不读取真实密钥、不访问厂商端点。[付费实连](src_frontend/DEVELOPMENT.md#可选的厂商实连)单独显式运行。

## 游戏逻辑与客户端

- 对局状态只由房间所属的 worker 修改。保持 Drogon 日志默认关闭，内部故障通过 `Game::last_failure()` 在内存中诊断。
- `ActionRules` 统一生成合法行动、校验命令、判断是否仍需等待。例如警选报名允许改选，但已表态的席位无需继续等待。`Projection` 直接编码规则结果。
- 阶段函数返回下一步，由 `run_until_waiting()` 统一调度。技能回调通过 `SkillResult` 返回后续效果，禁止递归推进阶段或重入技能队列。
- 服务端负责裁定。候选项、快照、事件和 AI 上下文只能包含该席有权获知的信息。真人与各 AI 席分别维护连接、历史和行动队列，同席串行提交。
- 修改玩法或消息格式时同步更新[规则](src_backend/src/GAME_LOGIC/RULES.md)或[协议](src_backend/BACKEND_PROTOCOL.md)。[图鉴测试](src_frontend/tests/guide-catalog.mjs)直接解析这两份文档的表格。

## C++ 与并发

- 使用标准 C++20，Windows 用 MSVC。新增源文件显式加入对应 CMake 目标，编译选项和依赖按目标配置。平台 API 集中封装，共享配置不写个人路径。
- 遵循 [clang-format](src_backend/.clang-format)。函数和变量用 `snake_case`，配置常量用 `constexpr` 和 `UPPER_SNAKE_CASE`。
- 大型 `enum class`（4 项及以上）和用于索引、计数或遍历的连续枚举，末尾统一加大写 `SIZE`。保留已有编号，`SIZE` 只作上界，不作为业务值或协议值。
- 公开接口用英文 Doxygen 注释说明用途、参数、返回值及失败语义。关键约束用英文 `//` 说明原因。
- 无需实例的类用 `inline static` 成员，避免单例。一次性初始化在锁外用函数局部静态值，明确失败是否允许重试。需清理的资源提供幂等退出入口。
- 可恢复错误用错误码或 `std::optional` 表达。标记 `noexcept` 前检查整条调用链，在合适边界处理异常，失败后保持状态有效。
- 跨线程传递优先复用现有无锁队列，明确生产者、消费者、发布方式与对象寿命。自定义原子内存序或节点回收时说明正确性依据。
- 确需加锁时，将共同保护的数据放进同一结构体，使用 [LockBox](src_backend/src/SYS/aop.hpp) 或 [LockBoxShared](src_backend/src/SYS/aop_shared.hpp) 和对应的显式 guard。业务代码禁用裸锁和自行封装的平台锁。
- 用独立的花括号限定 guard 的生命周期，前一行用英文注释说明保护对象、目的和禁止嵌套。持锁期间整条调用链不得再加锁，包括回调和析构。条件等待复用当前独占或写 guard。
- guard 和盒内数据的引用、指针、迭代器不得逃出作用域。阻塞 I/O、等待线程退出和资源回收放在锁外。

## 维护文档

根目录 README 保留双语简介、截图和四语入口。使用说明同步维护在 docs/ 下的四份 README 中，工程细节写入对应开发指南。改动脚本入口、产物路径或 IDE 任务时同步更新相关说明。
