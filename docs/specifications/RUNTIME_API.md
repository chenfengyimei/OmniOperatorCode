# Agent Runtime 1.0 公开接口清单

[装配手册](AGENT_RUNTIME.md) · [RT 数据协议](../protocols/runtime/README.md) · [运行期职责](../architecture/RUNTIME.md) · [公开声明指纹](../../runtime/contracts/baselines/public-1.0.0.json)

工作区私有包以 `@omnioperator/rt-` 开头。下面是受支持的跨系统入口。签名以源码导出的 TypeScript 声明为准。源码路径和 dist 文件只用于定位，不作导入路径。

| 包入口 | 导出与消费者 | 失败和恢复边界 |
| --- | --- | --- |
| [contracts](../../runtime/contracts/src/index.ts) | RT01–15 类型、错误、状态、校验、编码摘要及[进程内端口](../../runtime/contracts/src/ports.ts) | 首版本 1.0.0，拒绝未知协议版本、非法边和未声明属性 |
| [sdk](../../runtime/sdk/src/index.ts) | 普通 AgentClient、SessionClient、RunStatus、Delivery 和窄化转发 bindSession | 把已绑定会话交给普通用户，不交宿主和原始端口 |
| [composition](../../runtime/composition/src/index.ts) | 可信宿主 createRuntime → createAgent、createWorker、close | 仅接受已核实的主体和配置，同一实例的不同绑定冲突。持久库单写者 |
| [gateway](../../runtime/gateway/src/index.ts) | 可信端 gateway 绑定 ModelSource、模型、版本化外发策略和并发数 | 槽位排队可取消，未准予外发或模型不符拒绝 |
| [providers](../../runtime/providers/src/index.ts) | chat 生成 Chat Completions 适配器，go 提供可选测试配置 | 仅 HTTP 127.0.0.1 测试或 HTTPS，禁止跟随跳转 |
| [budget](../../runtime/budget/src/index.ts) | defaults、预留及计量。价格单独由可信端提供 | 保留未核销额度，推理和缓存属于总量的子集 |
| [tools](../../runtime/tools/src/index.ts) | Binding 与 Catalog。普通调用方不能创建或替换受信目录 | 仅批准的独立读并发，写入单独推进，按原调用序列回填 |
| [adapters](../../runtime/adapters/src/index.ts) | 可信端 bindKernel 绑定一项现有 K16 工作负载 | 普通 Client 执行，管理端独立审批。无任意程序、路径或输出直通 |
| [worker](../../runtime/worker/src/index.ts) | 宿主持有 Worker 的 assign、report、inspect、cancel 和 close | 每个 Worker 一份分配。过期只核查已有记录。报告不能作为授予权限的事实 |

## 调用顺序

1. 宿主按已核实的 Identity 与固定实例 ID 调用 createAgent，传入定义、预算、价格、网关、工具绑定。普通调用方按授权得到会话或只能访问自身会话的实例。跨所有者读取拒绝。
2. `submit(text, key)` 一次创建或命中原 Run。提交时的键由调用方保留，同键不同内容冲突。会话清除后原 Turn 键继续保留，不能用它重新执行。`steer(runId, text, key)` 用独立的输入键，在下一步骤领取。
3. `subscribe(listener, after, onError)` 重放游标之后的正式事件并接续推送。按 Session 独立计数。监听器失败只结束自身，返回函数可注销。模型临时片段有界合并、拥塞可丢弃，不能用于触发工具或核销效果。用 `getRun` 读取正式状态和用量。
4. `pause` 在步骤边界让出执行，`resume` 唤醒。`cancel` 向模型和工具传播。审批等待期间不占用模型并发槽。`inspect` 先按稳定键协调受理结果，再返回当前可观察状态。结果未知不作成功、失败或无效果推断，未核销时禁止清除。
5. `checkpoint` 记录有效历史区间、步骤和生成代次。`clearSession` 清除符合条件的本机内容。按会话、实例、运行时顺序关闭，重复关闭安全。需要停止外部效果时先 cancel 并检查清理证明。

## 兼容性

`pnpm run check:runtime` 对照 RT Schema、端口、状态表、导出、选定入口的 TypeScript 声明和阶段索引。生成内容与锁均纳入版本控制。旧字段移除、枚举扩大、状态边、公开签名与语义变化须评审消费者、历史持久记录、迁移及回滚。不得将兼容锁视为工具权限或真实后端证明。

## 调用事实、投影与预算

按 [ADR-242](../decisions/README.md#adr-242-runtime-工具投影版本与原调用事实)，受信装配持有活跃 SessionClient 或受管 Worker 时，可从 `rt-composition/facts-v1` 调用 `readRunFacts(handle, runId)`。只读已提交状态，调用不会激活 Worker。用 `attemptId + step + index` 区分模型请求，按 `key` 关联操作号及结果。无键的拒绝未提交，旧操作缺关联时列入 `unlinked`。无 cleanup 表示未观测。不能把占用解除、工具返回、测试成功和用户交付混为一项。句柄关闭或释放后须重新核实原绑定。

`assessBudget` 从本层剩余额度扣算必需步骤、额外必需请求和可选请求，返回缺口及能容纳的可选请求数。Token、费用和毫秒下界由调用方提供。上层仍须为实际模型逐次核准，不得把预算估算当成承诺。已知、未知、预留及拒绝用量分别查阅，禁止将父级预留同子级实耗相加计费。

旧 `projection-v2` 供单一完整批次使用。整轮模型输入走 `projection-v3`，只在工具可见、调用与结果完整匹配且授权仍有效时，临时加入不可信正文。重启后无回调则只读原回执。缺证据时不得按 ID 猜测配对或为了恢复正文而重做操作。
