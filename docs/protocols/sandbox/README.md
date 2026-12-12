# SB01–SB12 独立执行协议

N06 · 1.0.0 · [架构边界](../../specifications/SANDBOX.md) · [主验用例](../../../tests/sandbox/contracts.test.ts) · [端口](../../../sandbox/contracts/src/ports.ts)

## 编码与信任边界

`@omnioperator/sb-contracts` 只依赖公共协议和固定版本的 Ajv。每行链接指向权威 JSON Schema 2020-12，`RecordsByProtocol` 从这些文件生成，额外语义见[组合校验](../../../sandbox/contracts/src/semantics.ts)。P01 的标识、摘要、计时、整数和 P02 的错误码直接引用原定义。SB 有独立版本和帧，不新增 P01 的协议编号。

- `validate(kind, input)` 在 P01 规范化后返回分离副本。`encode` 输出唯一规范 UTF-8，`decode` 要求字节完全匹配规范表示，帧仅含 `body`、`kind`、`version`，上限 65,536 字节。未知版本或类型不符返回 VERSION，非法数据、重复键、非规范编码返回 INVALID，越界按 P01 返回 LIMIT。禁止多余字段、自动类型转换和默认值。
- `policyDigest` 在 `sb.policy.v1` 域对完整 SB03 计算摘要，包含有序列表、版本和目标。`sameAttempt` 对两个合法 SB01 在 `sb.attempt.v1` 域做全值比较。相同摘要只证明内容匹配。约束是否获准、平台能力是否真实由可信宿主独立复验。
- 以下结构由可信宿主、环境监管器或已绑定后端提交。工作负载可提出需求，不能签发许可、提供有效证明或直接修改记录。时限沿用 P20 毫秒，截止点拒绝。历史证据可在过期后校验，不授予继续执行的权限。

## 逐项约束和用例

| 协议与主记录 | 数据来源与使用方 | 正常与边界 | 拒绝或后续处理 |
| --- | --- | --- | --- |
| [SB01 Attempt](../../../sandbox/contracts/src/schemas/1.0.0/sb01.json) | 宿主绑定操作、启动、空间、目标、环境、后端代次、租约及策略摘要 | 单次尝试，`0 < until ≤ deadline` | 旧代次不可解除新阻塞，任一绑定不同均不匹配 |
| [SB02 Requirements](../../../sandbox/contracts/src/schemas/1.0.0/sb02.json) | 策略要求，供探测匹配 | 至少一项，逐项满足，允许声明更强要求 | 未知或重复能力拒绝。缺少实测硬限制不得启动 |
| [SB03 Policy](../../../sandbox/contracts/src/schemas/1.0.0/sb03.json) | 策略引擎交给宿主与后端 | 只读无写根，工作区写必须有写根。仅自定义模式可开网关 | 引用与路由须一一对应，修改参数或代次使摘要改变，禁止复用旧批准 |
| [SB04 Workspace](../../../sandbox/contracts/src/schemas/1.0.0/sb04.json) | 工作区登记的标识、修订、身份摘要和相对路径 | `.` 表示登记根，读根非空，拒绝优先 | 禁止绝对路径、父目录、空段等。N09 另核实物理身份、别名与访问时变化 |
| [SB05 Environment](../../../sandbox/contracts/src/schemas/1.0.0/sb05.json) | 核心唯一持有当前状态及递增修订 | 每次合法迁移加一，销毁终态 | 非法边 CONFLICT，旧版本 STALE，溢出 LIMIT，失败不修改原值 |
| [SB06 Program](../../../sandbox/contracts/src/schemas/1.0.0/sb06.json) | 宿主固定程序引用与摘要，进程监管器解析 | 结构化参数允许空字符串与重复值，环境只传名称清单 | 参数最多 128 项，拒绝 NUL，禁止工作负载指定任意宿主二进制或继承宿主环境 |
| [SB07 Budget](../../../sandbox/contracts/src/schemas/1.0.0/sb07.json) | 资源控制器的上限 | 必有墙钟时长、并发、输出字节。CPU 配额（每秒毫秒数）、内存字节、进程和临时字节数按需指定。SB11 CPU 用量为累计采样。见[资源口径](../../development/CONTAINER.md) | 预算必须为正。已指定的项目都需要强制执行，监测不能替代限制 |
| [SB08 NetworkPolicy](../../../sandbox/contracts/src/schemas/1.0.0/sb08.json) | 网关的只读 HTTPS 目标清单 | 断网时零路由，网关 1–16 个独立路由，端口明确，GET 或 HEAD | 路由不能重复，主机与路径分开，禁止用户信息、父路径。解析和重定向每次复核 |
| [SB09 CredentialRef](../../../sandbox/contracts/src/schemas/1.0.0/sb09.json) | 可信代理的引用与版本 | 绑定单一路由及有效期。轮换必须改变版本 | 无明文字段，失效后拒绝，过期引用不得代用 |
| [SB10 Observation](../../../sandbox/contracts/src/schemas/1.0.0/sb10.json) | 后端报告平台身份、时间窗和分项结果 | 有效期必须晚于观测，已验证和部分支持需证据摘要 | 不可用或 Mock 不能声称验证，重复项拒绝。平台配置和时效由宿主复核 |
| [SB11 Evidence](../../../sandbox/contracts/src/schemas/1.0.0/sb11.json) | 监管器交给核查器 | 成功须结果摘要及已知效果。失败可已生效。未决只能为未知效果 | 不确定的失败须 UNKNOWN。停止为真当且仅当携带停止摘要，效果与停止独立 |
| [SB12 Registration](../../../sandbox/contracts/src/schemas/1.0.0/sb12.json) | 恢复组件保存环境、后端身份及可选证据 | 创建时可以无资源号。销毁时必须有同一尝试的停止证据 | 拒绝错配证据及未止即销毁。重启只核查，禁止恢复执行权 |

## 生命周期与测试替身

[唯一状态表](../../../sandbox/contracts/src/transitions.json) 约束 `transition`。正常时创建、就绪、执行、停止、销毁。中断进入清理，证据不足保留 held，只能继续清理或核实销毁。停止后不能重新执行。`transition` 检查迁移与修订，写入方还须按同一修订提交 SB12，不能仅凭状态值认定停止。

`Sandbox.prepare` 产生仅签发方承认的策略句柄，`create` 在通过可信门禁后创建私有环境，`execute` 至多一次，取消与销毁幂等，`inspect` 不能触发执行。`Provider` 接收已核准的策略，`Report` 只向上返回证据和可选退出码。句柄、信号和凭证源永不编码。[Mock](../../../tests/sandbox/fixtures.ts) 只在测试侧计数并检查对象归属，能力列表为空，无真实隔离。

## 构建和演进

`pnpm run generate` 从本地封闭引用生成类型，`pnpm run check:sandbox` 复算类型和[兼容指纹](../../../sandbox/contracts/baselines/1.0.0.json)，`pnpm run test:sandbox` 运行独立套件。首次登记使用 `node scripts/sandbox-contracts.mjs --initialize`，目标文件已存在即失败。保留旧基线，按[公共治理规则](../GOVERNANCE.md)评审字段、端口、状态、行为和消费者。1.0.0 为首版，变更反例只验证工具有效性，不代表跨真实历史版本已验证。
