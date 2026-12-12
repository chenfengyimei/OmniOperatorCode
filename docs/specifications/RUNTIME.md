# N04 通用微内核实现与运行手册

工程候选 1.0 · 协议 1.0.0 · SQLite 格式 1 · [模块责任](MICROKERNEL.md) · [协议规格](../protocols/README.md) · [节点验收](../acceptance/N04.md)

## 独立启动

按 [工程规范](../development/ENGINEERING.md) 安装后，在仓库根目录执行 `pnpm run kernel:smoke`。该命令构建工作区后启动 [独立驱动](../../testing/src/standalone.ts)。它使用内存存储、可控时钟和显式登记的测试计数器，验证 ready、单次成功、释放租约和无残留关闭。进程不需要模型、网络服务或产品进程。

可信宿主从 [K16](../../kernel/composition/src/index.ts) 导入 `createKernel`。以下示例可在构建后通过 Node 的 ESM 环境运行。示例授权和时钟来自测试包，范围限本机内存实验。

```js
import { createKernel } from '@omnioperator/composition';
import { fixtures, invokeGrant, nextTurn, testClient, testOptions, unwrap } from '@omnioperator/testing';

const host = createKernel(testOptions());
unwrap(await host.start());
try {
  const management = unwrap(host.management());
  const grants = unwrap(management.admin('grants', 'lab'));
  const grant = unwrap(await management.grant(grants, invokeGrant()));
  const client = await testClient(management);
  const { id } = unwrap(await client.submit(grant.id, fixtures().Request));
  await nextTurn();
  console.log(unwrap(await client.get(id)));
} finally {
  console.log(unwrap(await host.close()));
}
```

`nextTurn` 只适合这里立即完成的测试计数器。正常使用时 `submit` 返回已受理视图，按操作号或原键查询进度。收到 `review` 后保留原始键和回执，交给有核查权的宿主。`unwrap` 仅用于驱动与断言，调用方应处理每个 `Result` 的失败分支。

## 后端探测和存储边界

K06 在受理 A 和许可 B 的事务入口前检查后端证明年龄。遇到排队期间过期的证明，在事务外最多重新探测一次。进入事务仍需验证权限、摘要、证明代次及原有期限。未拿到合格证明时停止，不重放已执行的操作。

K09 在首次访问前请求独占模式，验证日志模式和 FULL 同步。已有 DELETE 库无需转换。新库若在建表完成和切换 WAL 之间异常退出，重启仍能打开合法的格式 1 DELETE 库。未支持 WAL 的旧构建不能直接接管 WAL 库。回退需停止受理并在支持 WAL 的版本上完整关闭，保留原件及其伴随文件，在独立副本验证日志转换、数据与恢复结果后再切换。

存储目录只能由可信宿主管理。K16 在打开主文件前检查 `-journal`、`-wal`、`-shm` 路径，拒绝链接和非普通文件。异常退出后请保留**整个目录**，禁止删去日志或单独复制主文件来恢复。SQLite 的 [WAL 持久性与独占使用](https://www.sqlite.org/wal.html) 和 [FULL 同步](https://www.sqlite.org/pragma.html#pragma_synchronous) 是驱动假设。物理断电、网络文件系统与不可信目录替换未验证。

## 接口稳定性

[接口复核](KERNEL_BASELINE.md) 列出调用者、宿主和实现方各自的稳定边界及对照依据。[扩展示例](../../tests/integration/extension.test.ts) 不依赖内核内部模块。调用方从 SDK 取 `Client` 和 `MessageStatus`，可信宿主从装配入口取 `Kernel`、`Management`、`Options` 和注入接口。

`createKernel` 固定本次实例的策略输入、主体、能力声明、插件清单、校验方法及后端选择。时钟、适配器、插件函数等可信服务仍按引用协作。更换配置需要创建新实例。校验器只接受同步布尔值，返回其他类型时拒绝输入或隔离不可靠的结果。宿主将执行证明等级限定为 mock。插件并发卸载时每次检查权限，共用同一次清理，失败时返回残留项。再次激活会清除该插件本次启动内的已卸载记录。

## 宿主装配

| 输入 | 行为和信任边界 |
| --- | --- |
| `storage` | 显式选择内存、SQLite 或可信适配器。SQLite 指定 `{ kind: 'sqlite', directory }`。directory 为已存在、宿主独占管理的本地绝对目录。默认文件名 `kernel.db`。禁止把不可信输入拼入路径 |
| `principals` | 一项绑定一个管理角色与一个空间中的服务主体。同一角色、空间不可重复配置。省略的角色无法取令牌。宿主负责鉴别外部身份 |
| `host`、`instance` | 分层验证 P17，配置与来源入库，变动在下次启动生效。后端、管理身份与检查证据不属于普通配置 |
| `definitions` | 每项提供声明和匹配摘要的输入、输出校验器。宿主保证实现与版本一致。内置登记按单项声明恢复，插件另核对受信清单与工厂引用 |
| `backend` | 绑定唯一适配器、后端标识、配置代次和一次性许可签发器。只接入显式信任的测试后端。缺失返回 UNAVAILABLE，请求或声明要求 isolated 时返回 ISOLATION |
| `reconcile` | 异常退出后逐项复核现存有效授权，只有明确返回 true 的授权可能保留。缺省、异常及过期均失效。回调由可信宿主提供，不能直接信任库存记录 |
| `verify` | 按进程内证据句柄查询已验证的来源、绑定和结论。无来源时禁止追加人工证据。适配器只在同步核验阶段查询本地已备妥的证据，不得执行外部 I/O |
| `plugins` | 只接受预先配置的空间、清单、可信函数和校验器。工厂没有任意导入或动态装载入口 |
| `clock`、`ids`、`sink` | 可注入时钟、标识源和脱敏诊断接收器。默认使用平台双时钟、16 字节随机标识和空诊断接收器。审计独立持久化 |

[K01、K02](../../kernel/core/src/lifecycle.ts) 先取得存储，校验格式、时钟、检查点和关键关联，记录未正常关闭标记，恢复权限和登记，重建阻塞并处理消息，最后开放受理。启动失败逆序释放已持有的组件。关闭停止接单，取消未结工作，等待执行清理、插件、诊断和存储依次释放。零预算只触发关闭。再次调用 `close` 可继续等待或重试失败的清理器。只在 `complete` 为真时认为关闭完成。

## 普通调用与管理调用

只向上层或测试插件交付 [K15 Client](../../kernel/sdk/src/index.ts)。保留宿主、management、原始令牌、数据库和后端在可信边界内。独立的管理入口只供装配代码使用。主体句柄、事务、订阅和管理令牌校验对象身份，不能持久化或复制后重用。

| 调用方 | 入口 | 约束 |
| --- | --- | --- |
| 普通主体 | discover、submit、submitFrame、get、byKey、cancel | 精确匹配能力版本、代次和目标，P07 帧经版本及结构校验。只能查询自己的操作，原授权失效后隐藏结果正文 |
| 普通主体 | createTask、readTask、cancelTask、finishFailed | 按创建键去重，变更携带期望版本，手动重试必须换键并引用上次操作 |
| 普通主体 | send、receive、consume、ack、messageStatus | 双向授权，收件箱写入作为本期内部消费效果。普通调用方不能注入事务回调。重投复用收件证明，按当轮重新确认 |
| 普通主体 | subscribe、unsubscribe | 执行主题为 `execution`。每次只投影操作号、阶段与版本。gap 后重新订阅并查询状态，事件不用于恢复 |
| identity、grants | connect、invalidate、grant、revoke | 失效推进主体代次，撤销单个授权只处理其关联操作。绑定不自动创建授权 |
| approval | approval、decide | 审批人与请求者分离，审批号、指纹、授权和期限同时匹配，B 只消费一次 |
| review | review、inspect、appendEvidence、resolveReview | 核对原尝试的停止证明、证据全集与期望版本。已决后相反证据会重新封锁目标，需宿主调查 |
| plugin | activate、pluginClient、disable、unload | 登记整批提交。插件专属主体申请调用权限受 requested 限制。停用先撤权和断订阅，再排空、逆序清理、删除能力。重装增加代次 |
| audit、diagnostics | listAudit、metrics | 审计分页按首屏最高提交序号固定上界。诊断不含参数、结果和原始异常，接收器故障不影响回执 |

## 一致性与恢复

[事务适配器](../../infrastructure/storage/src/store.ts) 使用同步短工作单元，读写不能嵌套或跨越 await。内存实现分表暂存修改，SQLite 使用单连接、EXCLUSIVE 独占锁与 FULL 同步。新建空库在建表事务提交后启用 WAL，已有格式 1 库保留原有 DELETE 或 WAL 模式。初始迁移只支持空库原子建表至格式 1。已有未知结构、更新版本及损坏文件拒绝就绪。没有旧版用户数据升级链。跨层只经 [内部契约](../../kernel/contracts/src/index.ts) 传递能力，生产代码不引用测试包。

| 提交点 | 同事务保存 | 退出后的唯一安全动作 |
| --- | --- | --- |
| A | 主体与键、指纹、期限、任务关联、必要审批、检查点与受理审计 | 无 A 时无操作。只有 A 时先检查期限、授权、能力与配置。重启作废旧审批，再次批准不能延长期限 |
| B | 再验身份与后端，申请槽位及目标租约，消费审批，写入派发意图、检查点与许可审计 | 已有 B 后禁止重派。后端只可查询既有证据。缺少可信效果时进入 review |
| C | 原始回执、任务状态、核查记录、资源处理、检查点与结算审计 | 按原始回执查询。可信停止证明释放运行额度。目标写权还要求效果已经明确 |

[K06](../../kernel/core/src/execution.ts) 在提交 B 后才调用后端。停止理由按先提交者保留。即使结果已知，缺少匹配的停止证明仍占用资源。[K13](../../kernel/services/src/recovery.ts) 将迟到结果作为证据，核查决定另存，不覆盖 UNKNOWN。仅在效果确认未发生、清理完成、重试链和任务预算允许时，调用方可明确发起新尝试。

- 后端响应、停止证明、受信检查三者分别核对身份、目标和代次。缺证或结论冲突保留阻塞。健康检查中的 active 统计未证明停止的运行占用，blocked 统计冻结的目标数。
- 关键审计失败关闭准入。恢复前保留原数据库及相关日志文件，检查宿主授权来源和存储可用性。不得删除租约、手改回执、强写正常退出标记或通过替换键重放。
- 插件进程内实例不会跨启动复活。启动先排空旧登记，未解除的占用继续冻结。清理完成后由宿主显式卸载并重新激活。同进程插件只允许受信代码。
- 宿主目录必须防止并发替换。当前实现不防御同进程恶意代码、管理员修改存储或物理介质损坏。进程和 IPC 缺省不可用。本阶段没有真实隔离或实际命令执行。验证范围见 [风险登记](../risks/REGISTER.md)。
