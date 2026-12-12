# N01 跨协议走查

[规格索引](README.md) · [安全约束](../architecture/SECURITY.md) · [旧版经验](../legacy/CORE_MATRIX.md)

## 固定样例

下面是一份测试输入包。外层 subject、grantId 表示驱动器的装配数据，只有 frame 由边界适配器解码。宿主通过 P03 建立句柄，不能从业务参数取得身份。初始时钟 wallMs=1000、monoMs=200，句柄与授权到期均为 5000。P17 使用默认值，能力为第 1 代，effect=write，无需审批，隔离要求为 mock。

```json
{
  "subject": {"spaceId": "lab", "principalId": "alice"},
  "grantId": "g1",
  "frame": {
    "protocol": "p07",
    "version": "1.0.0",
    "kind": "request",
    "traceId": "tr1",
    "body": {
      "key": "k1",
      "capability": {"name": "test.count", "version": "1.0.0", "generation": 1},
      "targetId": "counter1",
      "args": {"label": "ok", "delta": 1},
      "isolation": "mock",
      "timeoutMs": 1000
    }
  }
}
```

测试后端只在独立于内核事务的测试记录中对 counter1 加 delta。每例初值为 0，记录 execute 实际进入次数、效果计数、停止证明和持久提交。delta 只允许 1 或 2，label 固定为 ok。回执 result 为一个含 count 的对象。除非明确表示连续操作，各行都从相同干净状态开始。

按 P01、P07 计算指纹，不包含传输键和追踪号。

| 向量 | 改动 | SHA-256 |
| --- | --- | --- |
| F01 | 基准输入 | `09ab2b6713aed311952849baf9c051c974bce51c667c32e2cf7ae0c7f3e5c703` |
| F02 | 交换 args 的两个键，替换 traceId | `09ab2b6713aed311952849baf9c051c974bce51c667c32e2cf7ae0c7f3e5c703` |
| F03 | delta 改为 2 | `1004daea35bd808490f0e32fb79be1c54b1bce590e2ad39094487a6f36e41378` |

F01 与 F02 在同键下共用一份受理记录，F03 在已有 F01 时必须 CONFLICT。替换 grantId 只能重新判定访问权，不能偷换原审批的授权绑定。

## 从正常调用到两次重启

1. P05 进入 ready。K16 绑定测试实现，P06 确认能力及输入摘要，P03、P04 检查当前主体和 g1。P15 只提供模拟级别的执行。
2. P07 在 A 提交唯一键，固定 deadline=2000 和本次启动内的单调截止 1200。P11 记录初始版本。若携带 taskId 则 P10 与 A 同时提交。
3. P12 的 B 在同一串行写入中复核授权、时限和后端，P13 取得目标租约，P19 记录许可。提交前 execute 次数必须为 0。
4. B 提交后，在事务外创建环境、执行并销毁。独立计数变为 1，可信回执与停止证明各一份。C 持久化 succeeded、applied 及结果，资源可回收。P08 仅在提交后通知，P09 只处理明确要求持久投递的消息。
5. 重启两次，每次使用新的启动代次。异常退出场景由受信宿主另行核对授权来源。重新绑定主体并查询 k1。原记录可见，execute 和效果的累计次数均为 1。

### 故障切点

每行在所列位置终止测试进程并连续启动两次。默认时钟在原期限内，授权经复核仍有效，恢复不会替失效主体重新授予权限。下列计数为基准请求跨进程累计值，不能用日志行数代替。

| 场景 | 终止位置或故障 | 预期受理与处置 | execute 次数 | 效果计数 |
| --- | --- | --- | --- | --- |
| C01 | A 提交前 | 无记录，重启不派发。这里不主动重提 | 0 | 0 |
| C02 | A 已提交，B 尚未开始 | 复核通过后按原键继续一次，第二次启动读取回执 | 1 | 1 |
| C03 | B 已提交，尚未进入后端，无法提供未启动证明 | review，保持阻塞，不能利用测试方知道的实际次数放行 | 0 | 0 |
| C04 | 效果已发生，C 尚未提交 | review，补交 applied 证据及停止证明后才能解锁 | 1 | 1 |
| C05 | C 已提交，响应未送达 | 原回执可查，只继续未完成清理或消息投递 | 1 | 1 |
| C06 | B 的审计写入失败并明确回滚，恢复前撤销 g1 | 没有许可，恢复后 DENIED、none | 0 | 0 |
| C07 | C 的审计写入失败并明确回滚 | 仍有 B，禁重放，转核查 | 1 | 1 |
| C08 | A 后仅有待审批记录，重启后未重新批准 | 旧审批作废，换号且不能晚于 2000，到期后结算 | 0 | 0 |

## 状态与安全场景

以下路径分属各协议自己的状态表。箭头只表示表中一次合法转移。操作被拒绝时不新增转移，以断言说明。检查脚本逐步比对所列路径与状态表，并检查每条允许边都有样例。

| 编号 | 协议 | 状态路径 | 操作与可观察断言 | 安全场景 |
| --- | --- | --- | --- | --- |
| T01 | P04 | 未申请 → pending → approved → consumed | 宿主核对原指纹，B 只消费一次，重投决定不产生第二次派发 | S03 |
| T02 | P04 | 未申请 → pending → denied | 审批拒绝，execute 为 0；其他目标仍可工作 | S02, S10 |
| T03 | P04 | pending → invalid | 换主体或旧句柄操作先被拒绝，原批准窗口到期，申请作废 | S01, S03 |
| T04 | P04 | approved → invalid | B 前撤销，旧批准不再可用，审计留痕 | S05 |
| T05 | P05 | new → opening → recovering → ready → draining → draining → closed | 清理暂停、关闭超时、再次调用，清理器只启动一次 | S11, S12 |
| T06 | P05 | new → draining → closed | 从未启动即关闭，无残留，无派发 | S12 |
| T07 | P05 | opening → draining → closed | 第二实例竞争失败，仅释放自己已取得的资源 | S12 |
| T08 | P05 | recovering → draining → closed | 恢复范围无法确定，未就绪时零派发 | S12 |
| T09 | P06 | absent → active → draining → removed | 同版本重装须用新代次，旧句柄失效 | S02, S11 |
| T10 | P07 | 未受理 → ready → intent → settled | 基准请求及同键重投，只有一份回执 | S07, S08 |
| T11 | P07 | 未受理 → waiting → ready → waiting → settled | 批准后、B 前重启，原审批作废；未重新批准，到 2000 即超时 | S03, S12 |
| T12 | P07 | ready → settled | B 前撤权或注入后端证明失效，零派发。另测 A 前请求 isolated，直接拒绝且无受理记录 | S04, S05 |
| T13 | P07 | intent → review → settled | B 后取消，效果未知；补证据后解除核查，原 UNKNOWN 回执不变 | S05, S07 |
| T14 | P08 | 未订阅 → active → closed | 撤权后队列不再送达任何新内容 | S09 |
| T15 | P08 | active → gap | eventDepth=1，慢消费者溢出，不阻塞正常订阅 | S10 |
| T16 | P09 | 未入队 → pending → inflight → pending → inflight → acked | 丢失首轮确认，下一轮只补确认，收件效果一次 | S07 |
| T17 | P09 | pending → failed | 发送授权过期，未交付正文 | S09 |
| T18 | P09 | inflight → failed | 最后一轮在确认截止时超时，不发起无限重试 | S10 |
| T19 | P10 | 未创建 → open → active → retryable → active → succeeded | 确认无效果后请求新的授权尝试，保留两次关联 | S07 |
| T20 | P10 | open → cancelled | 未受理尝试时取消，无占用 | S05 |
| T21 | P10 | retryable → cancelled | 重试前主动取消，不再重新受理 | S05 |
| T22 | P10 | active → review → cancelled | 取消先提交，核查发现效果已生效，保留回执 | S05, S07 |
| T23 | P10 | active → cancelled | 等待期间主动取消，effect 为 none | S05 |
| T24 | P10 | active → failed | 权限被撤销且未派发，无新尝试 | S05 |
| T25 | P10 | review → failed | 未请求取消，核查发现效果已生效但没有原始成功结果 | S07 |
| T26 | P10 | review → retryable → failed | 超时后核实无效果且仍有预算，所有者明确放弃重试 | S07 |
| T27 | P13 | 未持有 → held → released | 正常结算且停止证明匹配，恢复槽位 | S06 |
| T28 | P13 | held → fenced → released | 过期后旧提交失败，两类证据齐备才回收 | S06 |
| T29 | P14 | 未立项 → open → resolved | 缺证据或意见矛盾时保持 open，一致证据与审计提交后才完成 | S07, S08 |
| T30 | P16 | absent → staging → active → draining → disabled → absent | 关停先禁止新调用，资源清理后才卸载 | S11 |
| T31 | P16 | staging → draining → disabled | 初始化中途抛错，逆序回滚，无能力可见 | S11 |

### 必须拒绝的路径

| 编号 | 协议 | 禁止直接转移 | 理由 |
| --- | --- | --- | --- |
| X01 | P04 | invalid → consumed | 旧审批不能复用 |
| X02 | P05 | closed → ready | 关闭后必须新建实例 |
| X03 | P06 | removed → active | 原代次不能复活 |
| X04 | P07 | review → intent | 禁止未知效果自动重派 |
| X05 | P08 | gap → active | 必须建立新订阅 |
| X06 | P09 | acked → pending | 已确认不可重新入队 |
| X07 | P10 | succeeded → active | 已完成任务不可覆盖 |
| X08 | P13 | released → held | 新写权必须发放新代次 |
| X09 | P14 | resolved → open | 历史决定不能翻转 |
| X10 | P16 | active → absent | 禁止跳过排空与清理 |

路径表覆盖状态可达性。条件竞争、后端真实性、消息顺序、存储原子性与安全拒绝仍需 N03、N04 实际执行用例。
