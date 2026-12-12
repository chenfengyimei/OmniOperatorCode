# AR v1.0.0 数据与行为契约

[权威 Schema](../../../arcs/contracts/src/schemas/1.0.0/) · [合法状态边](../../../arcs/contracts/src/transitions.json) · [样例](../../../tests/arcs/fixtures.ts)。每条边由受信服务核对前置条件。未知版本 VERSION，未声明字段、超界和非法引用 INVALID，旧修订或非法边 CONFLICT。时间为毫秒，摘要为 SHA-256，采用 P01 基本类型。跨项目拒绝。新版本单独登记旧锁不覆盖。

| 编号 | 对象 | 线格式字段（? 可选） | 约束 |
| --- | --- | --- | --- |
| AR01 | Subject | id, projectId, kind, owner | 限定同项目 |
| AR02 | Relationship | id, projectId, source, target, types, direction, scope, obligations, contracts, topics, policy, from, until, state, revision | 关系不授予权限 |
| AR03 | RelationSpec | kind, obligations | 组合去重 |
| AR04 | Query | subject, direction, depth, limit, offset | 截断必须明示 |
| AR05 | Agreement | id, version, participants, sources, provider, consumer, shared, input, output, events, lifecycle, checks, migration, declaration | 双方义务独立 |
| AR06 | ContractVersion | contract, version, digest, agreement | 内容不可原位修改 |
| AR07 | Dependency | relationship, provider, consumer, object, version, readiness, required, mode, alternatives | Mock 不满足真实验收 |
| AR08 | Sync | id, relationship, topic, recipient, reference, deadline, state | 到期禁止新投递 |
| AR09 | Change | id, candidate, base?, impact, fingerprint, result, state, until | 冻结影响清单 |
| AR10 | Opinion | change, subject, author, fingerprint, decision, reason | 意见绑定候选摘要 |
| AR11 | Group | id, members, contracts, milestones, order, checks, revision | 退出不得删除义务 |
| AR12 | Integration | group, inputs, versions, evidence, accepted | 先验版本与证据 |
| AR13 | Validation | contract, version, validator, result, reasons | 不支持返回未知 |
| AR14 | Obligation | relationship, subject, reference, state | 关闭保留历史 |
| AR15 | Template | id, level, types, checks | 模板无实际授权 |
