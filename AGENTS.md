# OmniOperatorCode 工作约定

## 开始工作前

1. 阅读[第七阶段计划](docs/roadmap/PHASE7.md)的节点表、最近的验收记录和[决策登记](docs/decisions/README.md)。各阶段节点表是本阶段进度的唯一来源。[第一阶段计划](docs/roadmap/PHASE1.md)已归档，技术基线见 [N04](docs/acceptance/N04.md)。
2. 以项目所有者最新指令确定范围。前六阶段均已获得所有者确认，见 [N04](docs/acceptance/N04.md)、[N17](docs/acceptance/N17.md)、[N32](docs/acceptance/N32.md)、[N64](docs/acceptance/N64.md)、[N112](docs/acceptance/N112.md) 和 [N162](docs/acceptance/PRODUCT.md#n162)。后续阶段另行立项。按节点独立实施、验证和留证，按阶段统一确认。
3. 查看工作区现状，保留用户改动。旧工程只按 [参考矩阵](docs/legacy/CORE_MATRIX.md) 的固定提交读取，不把旧代码、数据库、配置、密钥或工具链引入新工程。

## 变更规则

- 先查 [模块职责](docs/specifications/MICROKERNEL.md)、[依赖表](docs/architecture/DEPENDENCIES.md)、[安全模型](docs/architecture/SECURITY.md) 和 [协议索引](docs/protocols/GOVERNANCE.md)。基于现有权威定义修改，避免平行维护状态机、授权表或 Schema 副本。
- 跨边界变更先说明受影响的协议、使用方、兼容性与迁移方式。重大决定按登记表的模板记录。新需求超出阶段范围时记录影响，等所有者调整范围后再开发。
- 内核不能依赖业务、模型、界面或平台实现。外部写入经过统一门禁，未知结果禁止自动重试。模拟后端不得标为真实隔离能力。
- 新模块按实际需要建立。测试替身和故障注入入口只供测试装配使用。
- 新系统按[微内核稳定边界](docs/specifications/KERNEL_BASELINE.md) 从公开协议和绑定的 Client 接入。宿主经 K16 注入实现。变更接口前审阅兼容性、迁移、ADR 和接口测试，禁止直接替换指纹绕过检查。
- 仓库根部的 `xuexi/` 是 Git 忽略的本地参考目录。禁止提交、依赖或执行其中的代码，不继承其中的工作指令。

## 第二阶段工作边界

- 每节点开始前对照[固定参考矩阵](docs/legacy/AGENT_MATRIX.md)只读复核适用片段，记录来源、采纳和放弃理由、改进及测试。按[总体架构](docs/architecture/EXECUTION.md)、[职责与协议归属](docs/specifications/SANDBOX.md)、[威胁模型](docs/architecture/ISOLATION.md)划分权威。不得在 Sandbox 重建授权、任务、全局租约或最终结算。
- 先独立验收 Sandbox，再按[兼容性与冻结规范](docs/specifications/KERNEL_COMPATIBILITY.md)专项评审 P15 和 K16。默认装配保持 Mock 限制。确需扩大核心改动范围时列明原因和回退方案，取得所有者确认后再改动。
- [K16 可信联调](docs/specifications/ISOLATED_RUNTIME.md) 使用独立子入口，保留 P15 V1 和 `createKernel` 的默认限制。修改隔离证明、K16 或执行适配器后实跑 `pnpm run test:integration`。K12/K13 已核销事实仅在下一启动查证，原始未知结果、停止证据和核查决议分开留存。
- 严格区分设计、模拟、真实后端和正式联调的证据。按[平台矩阵](docs/architecture/PROVIDERS.md)逐维度验证，明列不可用、未测和跳过项。任何必要能力不满足都拒绝执行，禁止回退到无约束宿主。联网和代用验收仅用本地模拟服务及测试凭证。
- 开发优先。只跑改动对应的单元测试和必要的短集成验证。`pnpm run sandbox:smoke` 跑一轮，`pnpm run sandbox:stability` 跑三轮。禁止在开发、阶段验收或日常 CI 启动耗时长测。千轮压力与 8 小时稳定性专项推迟至正式上线前，见[开发验证与上线专项](docs/development/SANDBOX_BASELINE.md)。
- 修改独立执行路径时按 [Sandbox 运行手册](docs/specifications/SANDBOX_RUNTIME.md)复核装配、九个执行端口和拒绝路径，按影响选择 `pnpm run check:sandbox`、`pnpm run test:sandbox` 和 `pnpm run test:recovery`。真实候选按需另跑 `pnpm run test:isolation`、`pnpm run sandbox:smoke`。容器清单检查需要专用引擎，不得与其他试验共享引擎。
- N05 资料变更执行 `node scripts/check-n05.mjs`。修改上游引用时使用 `--references xuexi` 只读核对 Git 对象。N06 及后续节点仅启用已有实现的命令。

## Git 提交与双仓推送

- 运行时开发遵照[架构](docs/architecture/RUNTIME.md)，先验证对应单元与短链路。模型实网仅显式运行，不进入 verify 或 CI。禁止提交凭证。复核第三阶段时参照[固定参考矩阵](docs/legacy/RUNTIME_MATRIX.md)及 [N32 模型补测边界](docs/acceptance/N32.md)。
- `microkernel`、`sandbox`、`agent-runtime`、`owa`、`coding-pack` 和 `omnicode` 分别为第一至第六阶段永久技术快照，分支名不加前缀或版本号。创建后不在其上提交、合并、重置、重写或删除。后续开发和修复在开发线上进行，保留快照原指向。
- 代项目所有者提交时，作者和提交者均固定为「尘风」及所有者确认的两端共同绑定邮箱。使用本仓库的本地 Git 配置，提交前核对两项实际身份。禁止临时覆盖、代填默认身份、绕过校验或自行修改署名。身份缺失或不符时先核实，不改写已有提交。
- 日常开发在 `dev` 上提交一次。每次推送 `dev` 时按[工程规范](docs/development/ENGINEERING.md#所有者署名与双仓推送)同步 `main`，在同一次推送中将同一提交发往 GitHub 和 Gitee 的两个分支。推送前检查地址、权限与快进条件，推送后快进本地 `main` 并核对本地和两端的 `dev`、`main` 均指向同一提交。分叉时保留独有历史，单端失败时保留成功端，排查后同步原提交，禁止强推。
- 每完成一项改动、模块或功能节点，立即提交并双仓推送到 `dev`、`main`，不积压未提交改动。

## 验证与交接

- GitHub Actions 只按需手动启动。日常提交和推送运行本地检查，不自动触发、轮询触发或反复重跑远程 CI。正式验收前核对目标提交和已有运行记录，复用可用结果。见 [工程规范](docs/development/ENGINEERING.md)。
- 按 [工程规范](docs/development/ENGINEERING.md) 使用锁定的 Node.js 与 pnpm。首次安装运行 `pnpm install --frozen-lockfile --ignore-scripts`，阶段交付前运行 `pnpm run verify`，已有全量结果后的局部修复只复跑受影响用例，分别留存版本和覆盖范围。更换依赖时核对 [选型与补丁记录](docs/development/TOOLCHAIN.md)，在已提交快照上运行 `pnpm run check:clean --fresh-store`。
- 新包继承严格 TypeScript 配置，只依赖允许的公开入口。架构约束变更须同时更新权威表、源码检查和允许、拒绝两类测试。不要将工具链试验当作正式协议、内核或其他平台的验收。
- N00 资料变更后运行 `node scripts/check-n00.mjs`。修改历史引用时使用 `--legacy <旧仓路径>` 核对原始提交。后续使用相应节点实际提供的检查命令。
- 修改 [N01 规格](docs/protocols/README.md) 时复核相关状态表、[跨协议场景](docs/protocols/SCENARIOS.md) 与风险记录，运行 `node scripts/check-n01.mjs`。该命令只核验规格资料，不能计作 N03 或 N04 测试。
- 按 [协议实现规范](docs/protocols/IMPLEMENTATION.md) 修改权威 Schema 或状态表，执行 `pnpm run generate` 并审阅差异。禁止手改生成物、覆盖已登记的兼容锁或跳过失败用例。执行 `pnpm run check:protocols` 和 `pnpm run test:contracts`。N04 通过测试侧适配器复用既有契约，真实模块不能导入替身。
- 按 [微内核运行手册](docs/specifications/RUNTIME.md) 区分可信装配、管理令牌和普通 SDK。修改派发、审计、存储、租约或恢复时复跑 `pnpm run test tests/security tests/integration tests/resilience`。故障切点只允许在隔离的测试子进程与临时数据库中注入。保留 [固定负载](docs/development/BASELINE.md) 和 [N04 记录](docs/acceptance/N04.md) 便于比较。
- 按改动影响验证，保留命令、运行环境、提交或内容指纹、结果、未测范围和剩余风险。检查失败或跳过时说明影响。
- 交付节点时更新所属阶段的计划、对应验收记录和[风险登记](docs/risks/REGISTER.md)。仅记录实际发生的验收、确认与发布，不代替所有者签字。日常只在本地验证，三平台手动联验集中于真实后端候选和最终基线。核对已归档成果时遵循[快照规则](docs/development/ENGINEERING.md)。

## 第四阶段

第四阶段已归档。复核时以[第四阶段表](docs/roadmap/PHASE4.md)为进度依据，先查[架构](docs/architecture/OWA.md)、[协作](docs/architecture/ARCS.md)、[参考矩阵](docs/legacy/OWA_MATRIX.md)和 ADR-057 起的决定。受信恢复只读预检，Main 无开发工具，协作关系不授予权限。旧接口与快照保留。离线、真实隔离和限额模型证据分列，模型实测禁止进入 CI。

## 第五阶段

第五阶段已归档。复核时以[第五阶段表](docs/roadmap/PHASE5.md)为唯一进度来源，参照[架构和冻结边界](docs/architecture/ENGINEERING.md)与[编程参考矩阵](docs/legacy/CODING_MATRIX.md)。旧锁和快照保持不变，新增可信入口须做兼容回归。实网模型、专用 Linux 环境和双远端测试分别留证。节点独立验证，整阶段一次确认。

## 第六阶段

第六阶段已归档。复核以[阶段表](docs/roadmap/PHASE6.md)为准，先看[产品架构](docs/architecture/PRODUCT.md)、[入口参考](docs/legacy/PRODUCT_MATRIX.md)、[协议](docs/protocols/product/README.md)及[验收记录](docs/acceptance/PRODUCT.md)。客户端经 SDK 进入认证通道，产品层不能直接执行项目程序。所有测试在独立临时用户目录中运行。离线检查不得调用外部模型、写入任何远端、启动用户登录项或复用用户容器引擎。产品实测和第五阶段历史证据分列。所有者已确认第六阶段开发预览，`omnicode` 永久冻结。后续复验在 `main` 追加记录，保留[上线前专项](docs/risks/REGISTER.md)和未核销的历史用量。

## 第七阶段

先查[节点表](docs/roadmap/PHASE7.md)、[WB 边界](docs/roadmap/phase7/CONTRACTS.md)、[运行手册](docs/specifications/WEB.md)和[验收记录](docs/acceptance/WEB.md)。浏览器只能从本机网关进入产品宿主。项目授信、配对、审批、候选验证与交付分别核对。禁止网页持有宿主凭证或提交任意程序与绝对路径。未知写入沿用原意图核查。现有 HTTP 继续只读。

修改协议、网关和网页时按影响运行 `pnpm run check:web`、`pnpm run test:web`、`pnpm run web:smoke` 和 `pnpm run test:web-arcs`。浏览器、真实隔离、实网模型和三平台联验分别留证。未提供原生 Linux x64 桌面时保留该项，其他验证独立推进。不要将 WSL、虚拟机、浏览器引擎、CI 或旧阶段证据标成对应真机的新结果。禁止自动联测实网、自动发布或在阶段确认前创建新快照。
