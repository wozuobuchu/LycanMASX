# 后端屎山排行榜与重构顺序

这是对 `a9adf00` 的静态审查记录，**当时的整体屎山指数为 6/10**。以下分数用于解释重构先后，保留为历史基线。文件链接指向当前代码，第一期已处理的内容见[进展](#第一期进展)。

## 重构前的模块排行

分数越高，修改和排查越困难。评分综合考虑一条规则需要同步修改多少处、模块之间共享多少状态、能否独立验证行为，以及出错后能否定位原因。分数不代表已知缺陷数量。

| 排名 | 模块 | 屎山指数 | 主要依据 |
| ---: | --- | ---: | --- |
| 1 | [死亡与胜负结算](src/GAME_LOGIC/rules/resolution.cpp) | **9/10** | 同一席的死因可能在登记后被跟随伤害改写，还要同步修正死亡技能和遗言资格，并保留判胜所需的死亡顺序。 |
| 2 | [Game 主体](src/GAME_LOGIC/game.hpp) | **8.5/10** | 68 个直接成员变量，123 个成员函数定义分布在 13 个 `.cpp` 文件中。单局、每夜、每窗和单次决策的状态混在一起。 |
| 3 | [阶段推进](src/GAME_LOGIC/rules/flow.cpp) | **8/10** | 正常完成、超时、离场和技能打断分别决定下一阶段。恢复发言时还要考虑警选、平票和延后到白天的救援。 |
| 4 | [状态投影](src/GAME_SYNC/projection.cpp) | **7.5/10** | 投影直接访问 `Game` 的 15 个私有成员，还要自行判断必选技能、退水资格和决策选项，容易与命令校验产生分歧。 |
| 5 | [GameContext 房间适配](src/GAME_LOGIC/game_context.cpp) | **7/10** | 同时处理请求解析、座位、准备、模板、开局、聊天和同步发布，与 [RoomContext](src/GAME_RT/olroom_model_roomcontext.hpp) 互为友元。 |
| 6 | [技能系统](src/GAME_LOGIC/skills/builtin_skill_rules.hpp) | **6.5/10** | 注册表集中管理触发、扣次和效果，但 当时的 `validate_skill()` 仍直接判断 21 种技能 ID。 |
| 6 | [消息发布与恢复](src/GAME_SYNC/publication.cpp) | **6.5/10** | `publish()` 同时处理快照、补发、校时、连接切换和游标更新。共享载荷和[有界事件日志](src/GAME_SYNC/event_log.hpp)值得保留。 |
| 8 | [网络与会话](src/GAME_NET/game_server.cpp) | **5.5/10** | 入房和重连横跨 I/O 线程、[会话服务](src/GAME_NET/session_service_impl.hpp)和房间 worker，需同时追踪连接、成员资格和最终回执。 |
| 9 | [模板系统](src/GAME_LOGIC/templates/template_catalog.cpp) | **4.5/10** | 牌组定义较重复。新增房规时需要同步检查默认值、定义校验和[配置编解码](src/GAME_LOGIC/templates/template_config.cpp)。 |
| 10 | [身份系统](src/GAME_LOGIC/roles/role_definition.cpp) | **4/10** | 原生技能组合直观。新增身份时还需核对可复制技能、狼队互认和刀权的特殊规则。 |
| 10 | [测试体系](tests/) | **4/10** | 可通过公开接口驱动整局并按种子重放。部分场景文件偏大，[随机对局](tests/random_match_tests.cpp)达到 160 个窗口只计为 `capped`，对最终能否结束还需专门验证。 |
| 12 | [聊天系统](src/GAME_LOGIC/chat.cpp) | **3.5/10** | 文本校验、频道选择和[房间投递](src/GAME_LOGIC/game_context_chat.cpp)分工清楚，主要维护成本在聊天资格与快照提示的一致性。 |
| 13 | [GAME_RT 房间执行层](src/GAME_RT/olroom_model_gamethreadmachine.hpp) | **3/10** | 房间有固定的状态写入者，目录锁与业务执行分离。主要复杂度集中在房间关闭、队列排空和回收时序。 |
| 14 | [GAME_DEF 用户定义](src/GAME_DEF/def_user.hpp) | **2.5/10** | 用户身份与连接状态已有区分，同一头文件还包含发送调度和房间选择等连接细节。 |
| 15 | [SYS 基础设施](src/SYS/aop_shared.hpp) | **2/10** | 锁盒的读写权限和[进程退出](src/SYS/process_exit.cpp)的职责明确，改动优先级低。 |

## 第一期进展

`2ccee6b` 完成原第 1–3 项，并提前拆除了第 4 项的阶段互调和技能队列重入。

| 原顺序 | 当前实现 |
| ---: | --- |
| 1 | [故障定位](src/GAME_LOGIC/ENGINE.md#故障定位)记录本局最近一次内部故障。[固定种子对照](src/GAME_LOGIC/ENGINE.md#对照固定种子对局)可比较重构前后的窗口、事件和快照。 |
| 2 | [ActionRules](src/GAME_LOGIC/rules/action_rules.hpp)统一提供可选行动、提交校验和是否仍需等待。投影直接使用规则生成的行动。 |
| 3 | [状态所有权](src/GAME_LOGIC/ENGINE.md#查状态时先看什么时候清理)明确了每局、跨夜、每夜、每窗与结算批次的边界。 |
| 4 | [主循环](src/GAME_LOGIC/rules/flow.cpp)按 `FlowStep` 调度。回调返回具名效果，后续处理与扣次由[技能队列](src/GAME_LOGIC/rules/skill_queue.cpp)和[效果处理](src/GAME_LOGIC/rules/skill_effects.cpp)接续。 |

## 建议重构顺序

沿用原编号。下一步优先拆分[死亡与胜负结算](src/GAME_LOGIC/rules/resolution.cpp)。涉及第 4 项的恢复逻辑随相应场景一起检查，尤其是自爆后提交黎明、决斗失败后续讲、平票重投和炼金救援。保持房间 worker 独占执行、[现有玩法](src/GAME_LOGIC/RULES.md)和[对外协议](BACKEND_PROTOCOL.md)稳定。

| 顺序 | 工作项 | 风险 | 收益 | 验收重点 |
| ---: | --- | --- | --- | --- |
| 5 | 独立死亡结算与胜负判定 | 高 | 极高 | 核对伤害归并、救援、替死、跟随、死亡技能和判胜顺序，确保同一席只登记一次实际出局。 |
| 6 | 完善技能注册与特殊规则扩展机制 | 中 | 高 | 把通用的目标、必选、超时和扣次策略纳入技能定义，复杂交互保留专用回调。 |
| 7 | 拆分 `GameContext`、协议解析和同步发布 | 中 | 高 | 请求解析、房间准备和消息发布可分别验证。保持公私可见性、快照版本及重连游标一致。 |
| 8 | 整理网络会话生命周期 | 中 | 中 | 明确入房、重连、连接替换和失败收尾的责任方。验证最终回执发送失败后，连接不会持续返回 `busy`。 |
