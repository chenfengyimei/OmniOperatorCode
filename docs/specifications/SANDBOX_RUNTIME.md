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

## 受信负载装配

[ADR-241](../decisions/README.md#adr-241-独立-sandbox-受信负载装配) 在独立装配提供新入口。[SDK](../../sandbox/sdk/src/workload-v1.ts) 和[平台提供方](../../sandbox/providers/src/workload-v1.ts) 的包名都以 `/workload-v1` 结尾。见[真实用例](../../tests/isolation/workload.test.ts)。已有 V1 路径不需要迁移。

1. 任务使用独占的临时工作区、日志和宿主。需要依赖时，先按宿主受信清单核对镜像、工具链、信任域、平台和锁文件。把授权字节、每项预期 SHA-256 交给 `stageInputs`。WB 1.54 以上使用 0700 私有根内最多 65,536 份、单份 256 MiB、合计 2 GiB 的开发候选。旧 WB 版本继续按各自锁定的 16,384 份、64 MiB 和 512 MiB 边界。超过 128 份时按排序后的清单每 128 项分别计算摘要。256 页以内直接绑定全部页摘要，更大清单每 128 页一组，再绑定文件数与各组摘要。见 [ADR-482](../decisions/README.md#adr-482-密封清单的分层摘要)。可写 `out` 必须预建，输入文件为 0400。写入失败时丢弃该未启用的候选，禁止直接使用用户项目或包缓存。声明中填入返回的 manifestDigest 和 lockDigest，verify 在受理和派发时重新读取物理文件。
2. 在已核准的容量和强制能力范围内选用 check、build 或 service。宿主按任务实际需要提供 SB07 数值。check 禁用增量缓存，build 可启用，service 还要求登记探针。服务编号、检查响应的预期摘要、就绪和关闭时限均由宿主固定。一个进程树中的多个探针共享期限，以最短关闭时限为准。续期探针只确认现有通道仍可用。授权方必须在 `authorize` 复核撤权，运行中撤销须同时触发 Signal。
3. 调用 `createWorkloadHost`。先读 `preflight` 的拒绝码、所在步骤和资源项。快照只在受信侧读取，禁止把程序参数等原样返回用户。预检不消耗许可。核对 `prepare` 和 `fingerprint` 后按原规则取得 SB01，再以 `run(attempt, prepared, signal)` 执行一次。仅有退出码 0、成功回执、服务功能核验通过且独立停止证明落账才返回成功。失败用 `inspect`、`pending` 和 `occupancy` 核查，不能凭失败自动重新派发。
4. 可选 cachePort 由宿主提供内容散列和每次读写授权。仅本次装配成功返回的证明可用于 put，get 需要同一批准指纹下未消费的准备句柄。调用方拿到副本后仍需按授权物化为新输入。每任务缓存最多 256 MiB、256 项，宿主关闭即清空。禁止把缓存命中当成执行成功。宿主必须在关闭后再关闭独占日记。
5. macOS 的 `openDatabase` 仅接受指定摘要的 db.sqlite，在 Seatbelt 内使用固定只读 SQLite 程序。就绪、通道复核和 quick_check 只经标准流传输，预期功能响应为字符串 ok 的 SHA-256。没有自定义查询、端口转发或可执行路径参数。服务不接管旧进程，重启只核对原日记。Linux 容器仍按 [N11 限额](../development/CONTAINER.md) 单独判定。

## 专用开发容器的资格刷新

[受信装配](../../kernel/composition/src/qualification-v1.ts)仅用于专用开发客机。容器资格可能在模型推理期间到期。提交前用已登记的工作区绑定调用 prepareQualification，最长等待 15 秒。检查内核是否仍开放、绑定是否仍有效。资格刷新不签发许可，准备与提交时照常核验执行条件。缺少提供方、绑定不匹配、超时和关闭均停止本次派发。禁止回退到宿主执行。

手动验证在专用客机调用前设置 `OMNI_MODULE_IDLE=1 OMNI_MODULE_LANGUAGE=go`。脚本在读和编辑之间等待 62 秒，核对同一授权下的编辑、失败修复、独立检查与交付。运行方式见[工作台手册](WEB.md#离线模型实测)。
