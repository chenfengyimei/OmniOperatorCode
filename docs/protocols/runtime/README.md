# RT 独立协议 1.0.0

[版本化 Schema](../../../runtime/contracts/src/schemas/1.0.0/) 为数据权威，文件名为小写编号。进程内[端口](../../../runtime/contracts/src/ports.ts)定义行为。[运行状态边](../../../runtime/contracts/src/transitions.json)与 Schema、共享 P01 类型、端口和导出一起锁定。`pnpm run generate` 更新类型，`pnpm run check:runtime` 重算兼容摘要，`pnpm run test:runtime` 验证[逐协议样例](../../../tests/runtime/fixtures.ts)与行为。首版于 N19 登记，后续破坏性变更另开版本并存和评审迁移，旧锁不覆盖。

调用 `validate(kind, value, version)`，默认 1.0.0，返回独立副本。拒绝不支持版本 VERSION、非 JSON 数据、未知字段、超界或不合法关联 INVALID。统一抛 RuntimeFault，跨界仅传有限错误码与关联号，不暴露内部异常。时钟与时限用毫秒，价格为每百万 Token 的微货币单位，计费向上取整。

| 记录 | 正常行为 | 拒绝及边界 |
| --- | --- | --- |
| RT01 Identity | 宿主绑定空间与主体，沿用 P01 Id | 不接受模型身份或隐式跨空间查询 |
| RT02 AgentDefinition | 固定版本、系统要求、模型和唯一工具集 | 工具至多 64 个，销毁不可复用 |
| RT03 Session | 一个活动 Run，turn FIFO，steer 仅在步骤边界领取 | 相同键同内容幂等，冲突 CONFLICT |
| RT04 Message | 一条 assistant 调用列表跟随等量工具结果 | 拒绝孤立结果、重复 ID 和伪造系统角色 |
| RT05 RunView | queued 到 running，按状态表推进版本 | 终态无出边，拒绝过时代次 |
| RT06 ModelRequest | 已筛选上下文、限定工具及输出预留 | 必须有输入，每次至多 1024 条 |
| RT07 Frame | text/call 增量、end、可选 usage、done | index 从 0 连续，缺结束 INTERRUPTED，未知用量保留预留 |
| RT08 ToolSpec | 封闭参数对象，先落意图再提交，结果按 callId 投影 | 仅回传状态、效果、摘要和有限错误，未知先核查 |
| RT09 Summary | [from,to) 消息范围与原文摘要、模型和版本关联 | 空区间拒绝，摘要不可替换权威状态 |
| RT10 Limits | 预留、已知、拒绝和未知分账 | 输出小于窗口，并发不大于批次，超限 BUDGET |
| RT11 RuntimeEvent | 会话内 seq 单调递增，按持久游标订阅 | 增量不当作正式历史，慢消费者可重读 |
| RT12 Projection | 一次提交检查 revision、generation 和事件尾 | 持久化格式 v1，事务失败无部分结果 |
| RT13 Checkpoint | 绑定历史前缀、运行代次、序号和步骤 | 损坏拒用，原有外部效果不重发 |
| RT14 Assignment | 显式目标、能力、模型、工作域、判据和输出格式 | 截止期和配置上限不可扩大，不得再委派 |
| RT15 Audit | 记录模型尝试、工具操作、用量和核查 | 不允许原始响应、凭证或异常正文 |

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running
    running --> paused
    paused --> running
    running --> waiting_approval
    waiting_approval --> running
    running --> waiting_review
    waiting_review --> running
    running --> cancelling
    cancelling --> cancelled
    running --> completed
    running --> failed
```
图只示主要路径，所有合法迁移以状态边为准。
