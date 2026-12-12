# 可信联调运行手册

版本 2.0.0 · [P15 行为](../protocols/P15-V2.md) · [冻结边界](KERNEL_COMPATIBILITY.md) · [微内核手册](RUNTIME.md) · [独立后端手册](SANDBOX_RUNTIME.md)

## 接口和职责

默认工厂仍为 `@omnioperator/composition` 的 `createKernel`。在第二阶段，需要真实隔离的受信宿主从 `@omnioperator/composition/isolated` 导入 `createIsolatedKernel(options, plan)`。两个入口不自动互换。K01–K15、普通 Client、原 Schema 和 SQLite 格式不变。只有可信服务进程可以加载装配包。TypeScript 包边界不能替代进程隔离。

| 入口 | 可见数据 | 调用约束 |
| --- | --- | --- |
| `IsolatedOptions` | 原有存储、主体、时钟、配置、核查和诊断端口 | 禁传 backend、definitions 和 plugins |
| `ExecutionPlan` | 固定版本、明确后端及其身份、输入摘要、策略、目录登记、日记、预算与动态 limits | 每个装配绑定一个受控目标、一组程序参数和一个主体空间。受信宿主从独立上限提供 limits，不能采纳来访者自报的授权 |
| `IsolatedHost.kernel` | 既有 Kernel | 经 `start`、`management`、`close` 管理生命周期。原管理令牌仅在可信侧持有 |
| `IsolatedHost.descriptor()` | 能力名、版本、目标、隔离等级、单个绑定摘要 | 启动成功后读取，重启后重新取得。普通客户端只获绑定 Client 和这份惰性数据 |
| `@omnioperator/sdk` | 原 `Client.discover / submit / get / cancel` | 发现返回当前能力代次。审批引用原 P07 指纹。不得下发沙盒、引擎、文件、网关、管理或许可句柄 |

真实程序为 `sandbox.run@2.0.0` 预登记的单项工作负载。首版不接受任意命令行。切换工作负载时先结束现有实例，核查遗留操作，重新装配并取得新审批。每组物理写目标只能有一个独占日记和租约所有者。禁止将同一物理目标分给互不知情的独立数据库。

## 装配与调用

1. 按[容器手册](../development/CONTAINER.md)准备受信运行时、不可变镜像和专用工作目录。记录候选的 `identity`、`inputDigest`、允许输入清单、唯一目标及工作区物理身份。Linux 正式候选使用 `linux-container`。macOS 原生的 `macos-seatbelt` 仅用于受信固定程序、有界目录及禁派生场景，不接受一般脚本。以[矩阵](../architecture/PROVIDERS.md)为准。
2. 可信宿主分别创建内核库和独立登记库，目录私有、相互隔离，两者都放在工作区外。将工作目录登记、仅含必要维度的预算及批准策略交给装配器。程序、凭证引用、目标限制和配置来源在宿主核对。受控网关只能走本地模拟 HTTPS 和测试引用。日志与数据库只收录摘要、引用及必要状态。
3. 传入 `version: '2.0.0'`。K16 提供真实启动代次和已解析的配置摘要。适配器自己选择早已固定的 Provider 工厂并重新探测。能力缺失、程序摘要不符、输入变化或主动探测失败时停止。观察变陈旧或授权上限变化时旧请求不能继续派发。
4. 由有权的身份管理员绑定 Client。按发现和授权流程取得精确目标、能力版本和代次的 invoke 授权。写入和读取均要求审批。普通调用示例假定 `unwrap` 在失败时停止，`d` 来自可信宿主，`grant`、`key`、`timeoutMs` 由调用上下文给定。

```ts
const matches = unwrap(await client.discover(d.name, d.targetId))
const selected = matches.find(c => c.ref.version === d.version)
if (!selected) throw Error('no authorized capability')
const view = unwrap(await client.submit(grant.id, {
  key, capability: selected.ref, targetId: d.targetId, args: { ...d.args },
  isolation: d.isolation, timeoutMs
}))
const latest = unwrap(await client.get(view.id))
```

5. 受信审批方核对 `approvalId`、指纹、目标、实际策略及外部影响后才通过 `decide` 表态。重试同一请求使用原 key 查询，不能以新 key 重放效果未知的动作。结果为内容摘要。用 `receipt.effect` 判断效果，用 `cleanup` 和环境证据判断是否已释放。
6. 等待 `kernel.close()` 给出 `complete` 后，由宿主关闭单独持有的日记连接。不要因定时器触发、子进程关闭或主机重启而自行写入释放记录。

## 恢复与运维

- 启动时使用原两份数据库及原工作区。核对主机和镜像身份。先由 Sandbox 检查上个启动的环境并按物理 ID 回收，再由 K13 核验原租约和停止证明。K16 无权自行删除核查单或恢复外部操作。
- 即使进程已停止，外部写结果未知时也要留在 `review` 和 `held`。由核查方收集可信外部证据，通过 `verify` 解析只能使用的证明句柄，经管理端 `appendEvidence`、`resolveReview` 提交。原 SB11 仍保留未知结果。新的装配从 K12、K13 的已释放租约、关闭的操作和一致决议核对既有结论，新的操作必须使用更高代次。无可信结论、原环境未停止或跨库不符均继续阻塞。
- P15 已发出的租约不会随 K12 的自动续期延长。长任务应在启动前设置合适的宿主上限，执行不得突破首次租约。撤权传播至进程和网络通道。已经到达外部服务的动作必须另核对。
- 回退前停接、核清并保留两库，重新启用旧入口不会恢复真实执行。严禁以空白库绕过旧记录。若未知结果或执行残留无法核清，保留原环境及证据并暂停该写目标。

## 验证

`pnpm run test:integration` 构建后运行正式装配、旧消费者和隔离联调，需要合格后端。Linux 必须设置 `OMNI_CONTAINER_FIXTURE`。`pnpm run verify` 同时输出按平台跳过项，普通 CI 没有专用容器引擎。对照[真实调用](../../tests/integration/isolated.test.ts)、[可信配置](../../tests/integration/isolated-fixture.ts)、[网络撤权](../../tests/integration/isolated-gateway.test.ts)及[联调故障子进程](../../tests/integration/isolated-crash.mjs)。
