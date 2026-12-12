# 独立 Sandbox 运行手册与公开接口 V1.0

适用可信宿主。接口见 [SB01–SB12](../protocols/sandbox/README.md)、[调用端口](../../sandbox/contracts/src/ports.ts)和 [SDK](../../sandbox/sdk/src/index.ts)。运行时仅需公共协议、Sandbox 包和宿主提供的基础设施。程序集不得装载微内核、模型、测试替身或上层产品。普通业务代码只应持有微内核的绑定 Client。

## 从干净检出复现

使用 Node 24.16.0 和 pnpm 11.25.0。在仓库根目录运行前四行可检查独立协议及行为。真实路径另需一台符合[容器运行条件](../development/CONTAINER.md)的 Linux 主机或具备完整开发工具的 macOS。先在 Linux 按容器手册构建本地镜像并设置 `OMNI_CONTAINER_FIXTURE`。不要从用户工作区加载镜像配置、宿主代码或密钥。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run check:sandbox
pnpm run test:sandbox
pnpm run test:recovery
pnpm run test:isolation
pnpm run sandbox:smoke
```

[独立驱动](../../scripts/sandbox-smoke.mjs)限制实际模块解析路径，以临时目录、独立 SQLite 和单次许可完成全链路。核对最后一条 `complete`、`completed=1`、`residual=0` 和进程退出码。异常保留现场，查看 `incomplete` 的目录，由可信管理员按下文核查。禁止根据输出状态自行重放。真实验收需同一候选通过进程、预算、联网、凭证和恢复套件，仅冒烟成功无法证明全部能力。

## 最小装配

1. 可信启动器分配全新 bootId，建立互不包含的私有 pool、scratch、journal 三个目录，权限仅限当前执行宿主。工作根在 pool 下。禁止复用其他项目目录、内核数据库、个人配置和凭证目录。登记根与保护区的物理身份，Linux 单独建立受限可写的 `out`。
2. 从 `@omnioperator/sb-providers` 取得目录端口、`openJournal`、超时端口 `bounded` 和明确选定的 `openContainer` 或 `openNative`。固定后端身份、输入摘要、可执行摘要、程序与参数。通过 `WorkspaceRegistry.register` 登记目标。原始路径及引擎控制权只留在装配侧。
3. Linux 使用 `containerInspector` 与候选返回的 `resourceId`。按实测能力填充 `capacity` 和 `enforcement`，只接受 `enforced`。macOS 仅运行[有限原生实验](../acceptance/N07.md)，没有可靠旧环境归属时返回 `BLOCKED`。Windows 缺合格执行后端时拒绝。
4. 调用 `@omnioperator/sb-sdk` 的唯一运行时导出 `createSandbox(assembly)`，传入上述依赖、时钟、`authority` 和 `permit`。前者从可信侧取得主机上限、已核准范围、有效期和输入绑定，后者逐次校验尝试全字段、审批指纹和许可阶段。永不从来访请求构造授权上限。该函数先核查既有登记，成功后才返回冻结的 Host。
5. 可选的本地网关由受信宿主装配。只接收编制好的路由编号，将执行中的网关事件交给 `JournalDriver.record`。资格探测使用独立测试引用及专用诊断接收端。受控代码不能取得 TLS 传输、代理管理、测试证书私钥或凭证引用到明文的映射。可运行例见 [I08](../../tests/isolation/container.test.ts)。

## 调用和回收

| 使用者 | 接口 | 约束 |
| --- | --- | --- |
| Host | `sandbox`、`fingerprint` | 只在单次准备句柄仍有效时读取审批指纹。包含原始请求、收窄结果和可信绑定，不能用策略摘要替代 |
| Host | `pending`、`occupancy`、`close` | 独立核对未清记录和实际占用。关闭先停止新受理，等创建结束并清理未归还环境，失败保留阻塞 |
| Sandbox | `describeCapabilities`、`health`、`probe` | 静态声明只能帮助筛选。核验本次启动的后端、版本、证明和有效期，缺任何必要项即拒绝 |
| Sandbox | `prepare`、`create` | 返回不可重建的 Prepared 和有效策略摘要。使用 SB01 精确绑定尝试，句柄在创建时消费，错误也不能重用 |
| Sandbox | `execute`、`cancel` | 同一 Handle 只派发一次。运行前重新检查授权和登记，取消传播到执行单元。取消返回不代表已停止 |
| Sandbox | `destroy`、`inspect` | 先取消并排空，再取独立停止证明。按完整尝试核查历史，单独处理效果未知与环境未停止 |

可信调用方的最小顺序如下。`unwrap` 仅用于示例，真实宿主应保留 `Result` 错误码。`issueOnce` 代表宿主已有授权机制。完整可复现代码见独立驱动。

```ts
const s = host.sandbox
const prepared = unwrap(s.prepare(request))
const fingerprint = unwrap(host.fingerprint(prepared))
const attempt = issueOnce(fingerprint, prepared.digest)
const handle = unwrap(await s.create(attempt, prepared))
try {
  const report = await s.execute(handle, signal)
  await observeResult(report)
} finally {
  const proof = await s.destroy(handle)
  await observeStop(proof)
}
```

## 故障与维护

- 权限或摘要变化后丢弃旧审批，重新登记并审核。超时、异常或日志失败时禁止自行释放写入权。不得将业务退出码等同于效果证明。
- 重启时使用原日记库和新启动代次。先验证版本、追加链、物理身份和独占性，再按原环境的归属核查。检查 `pending()`、实际容器清单及完整尝试的 `inspect` 结果。未证实归属时保留隔离并升级人工复核。禁止按 PID、名称或标签批量终止。停止证明仅结清物理占用，未知效果仍阻塞相关目标。
- 等待 `host.close()` 后由装配者关闭独占日记连接。失败时保留库、受控输出和最小诊断，核对外部效果后再按授权处置。不要把包含原始请求或环境的调试信息写入公共日志。
- 日记按执行追加。V1 不自动压缩历史，启动前预留磁盘及回放内存，维护前停止接单、核对待核查条目并保留一致备份。存储耗尽后拒绝新的副作用。
- [接口检查](../../tests/architecture/sandbox-api.test.ts)固定 SDK 声明、直接引用的类型包及运行时导出。既有 SB 兼容锁仍独立检查 Schema、端口和状态表。演进按[协议规范](../protocols/sandbox/README.md)新增版本，不能覆盖既有基线。
