# 第二阶段接口清单

[依赖约束](../architecture/DEPENDENCIES.md) · [SB 1.0.0 规格](../protocols/sandbox/README.md) · [P15 2.0.0 行为](../protocols/P15-V2.md) · [V1 微内核基线](KERNEL_BASELINE.md)

## 调用边界

| 使用者 | 包入口 | 兼容范围 |
| --- | --- | --- |
| 普通调用方 | `@omnioperator/sdk` | 原 `bindClient` 与 K15 的 Client 声明保持不变。受信宿主绑定后才交给调用者。通过 `discover`、`submit`、`get`、`byKey`、`cancel` 使用受限能力 |
| 原可信宿主 | `@omnioperator/composition` | `createKernel` 沿用 V1 数据、六个执行端口和 Mock 上限 |
| 隔离宿主 | `@omnioperator/composition/isolated` | `createIsolatedKernel` 接收 IsolatedOptions 与 ExecutionPlan，返回 Kernel 和只读描述。详见[联调运行手册](ISOLATED_RUNTIME.md) |
| 独立宿主 | `@omnioperator/sb-sdk` | `createSandbox` 返回 Host，公开 `sandbox`、`fingerprint`、`occupancy`、`pending`、`close`。详见[独立运行手册](SANDBOX_RUNTIME.md) |
| 受信执行侧 | `@omnioperator/sb-contracts` | `Sandbox` 的 `describeCapabilities`、`probe`、`prepare`、`create`、`execute`、`cancel`、`destroy`、`inspect`、`health`。`Provider` 在私有装配侧直接接收已校验策略，不签发审批 |
| 跨边界数据 | `@omnioperator/sb-contracts` | `sandboxVersion`、`encode`、`decode`、`validate`、`transition`、`policyDigest`、`sameAttempt`，18 个生成类型与 12 个版本化 Schema |

## 装配依赖

表中入口仅供可信实现组合。对外分发对象的权限由前表确定。内部导出不授予调用者管理权。包名均以 `@omnioperator/` 开头。

| 包或子入口 | 运行时导出 | 职责 |
| --- | --- | --- |
| `sb-policy` | compilePolicy、matchCapabilities、recheck | 逐次约束及证明复核 |
| `sb-workspace` | WorkspaceRegistry | 登记物理身份、限制及别名处理 |
| `sb-process` | ProcessSupervisor | 运行归属、取消和停止 |
| `sb-resources` | ResourcePool | 实际预算准入和回收 |
| `sb-network` | openGateway | 受限读取及通道失效 |
| `sb-credentials` | CredentialBroker | 引用代用、轮换和撤销 |
| `sb-recovery` | RecoveryLog | 恢复与证据链 |
| `sb-recovery/settlement` | attachSettlementReader、pendingRecord | 核对旧启动中已停且经权威核销的尝试 |
| `sb-core` | Environments | 单次运行、释放收敛和宿主关停 |
| `sb-providers` | openNative、openContainer、directoryPort、containerInspector、bounded、openJournal、httpsTransport、substitutionPort | 平台差异、可信外部输入和物理隔离 |
| `protocols/isolation-v2` | sealProbe | 受信适配器的单次探测证明 |
| `execution` | capture、openExecution | K16 对 P15 与 Sandbox 的绑定和尝试核查 |

## 版本与回退

跨系统数据由 Schema 和状态表约束。进程内采用公开包名和允许的子入口，禁止导入其他包的内部路径。版本升级时保留原有锁、接口声明、反例和两个方向的消费者验证，先评估旧端如何拒绝新调用、如何保留既有待办。不得直接替换旧锁值。架构检查、声明和冻结源文件检查见[依赖反例](../../tests/architecture/dependencies.test.ts)、[独立声明](../../tests/architecture/sandbox-api.test.ts)和[冻结对照](../../tests/architecture/snapshot.test.ts)。

独立后端与微内核分别维护专用持久记录。未结案的操作必须保留两套事实、原后端身份和对应镜像。发生问题先暂停受理，按[冻结与回退规范](KERNEL_COMPATIBILITY.md)核对停止和效果。不得把失败的真实请求改走 Mock 或无约束宿主。
