# OW v1.0.0 数据与行为契约

[权威 Schema](../../../owa/contracts/src/schemas/1.0.0/) · [合法状态边](../../../owa/contracts/src/transitions.json) · [样例](../../../tests/owa/fixtures.ts)。每条边由受信服务核对前置条件。未知版本 VERSION，未声明字段、超界和非法引用 INVALID，旧修订或非法边 CONFLICT。时间为毫秒，摘要为 SHA-256，采用 P01 基本类型。跨项目拒绝。新版本单独登记旧锁不覆盖。

| 编号 | 对象 | 线格式字段（? 可选） | 约束 |
| --- | --- | --- | --- |
| OW01 | Command | projectId, key, expected | 键绑定主体和内容 |
| OW02 | Project | id, owner, revision, generation, createdAt | 独占代次递增 |
| OW03 | Requirement | id, goalId, text, author, at | 保留原始来源 |
| OW04 | Goal | id, revision, requirement, objective, criteria, priority, deadline, state, budget | 修订不可覆盖 |
| OW05 | MainInput | kind, text, target? | 控制和咨询分别受理 |
| OW06 | Plan | id, goalId, goalRevision, revision, tasks | 完整候选图原子校验 |
| OW07 | Workflow | id, goalId, milestones, tasks | 里程碑共同验收 |
| OW08 | Workstream | id, projectId, name, revision | 跨会话长期存在 |
| OW09 | Task | id, goalId, goalRevision, planId, revision, generation, local, workstream, objective, criteria, profile, priority, state, requires, inputs, contracts, createdAt, updatedAt, parent?, reason?, assignment? | 终态无出边 |
| OW10 | Dependency | consumer, provider, mode, required, alternatives | 硬依赖禁止成环 |
| OW11 | Profile | id, role, model, workspace, capabilities, concurrency, window, cost, canPropose | 角色不赋权 |
| OW12 | Allocation | id, taskId, generation, attempt, contract, state, runId?, parent? | 单一有效代次 |
| OW13 | ExecutionContract | projectId, goalId, goalRevision, planId, planRevision, taskId, taskRevision, assignmentId, attempt, generation, workstream, role, objective, inputs, artifacts, criteria, policies, contracts, relations, workspace, capabilities, model, budget, deadline, communication, interventions, digest | 冻结派发目标与预算 |
| OW14 | Schedule | taskId, action, reasons, at | 先处理停止 |
| OW15 | Policy | id, version, level, scope, state, allow?, deny, approval, review, checks, maxTokens, preference?, override? | 下层收紧 |
| OW16 | Governance | action, decision, rules, reasons | 拒绝优先 |
| OW17 | Domain | id, version, mode, state, triggers, capabilities, validators | 只启用可信包 |
| OW18 | Intervention | id, taskId, kind, initiator, state, depth, deadline, reason, target? | 有界升级 |
| OW19 | Handoff | taskId, generation, checkpoint?, previous, artifacts, operations, completed, remaining, risks, next, digest | 不得携带旧授权 |
| OW20 | Context | taskId, sources, constraints, objective, digest | 最小可见范围 |
| OW21 | Artifact | id, version, projectId, taskId, assignment, sources, digest, size, media, visibility, contracts, state | 内容摘要不可变 |
| OW22 | Evidence | id, projectId, artifact, digest, inputs, policy, contract, validator, version, environment, until, author, state | 复用前重新核对来源 |
| OW23 | Acceptance | id, taskId, evidence, checks, verdict, reviewer | 报告之外需要独立依据 |
| OW24 | Budget | tokens, costMicros, tools, steps | 未知消耗保留 |
| OW25 | ProjectEvent | projectId, seq, kind, objectId, revision, source, cause, at | 项目内连续序号 |
| OW26 | Notice | id, taskId, relationship, from, to, body, references, until, mode, state | 消费前复核授权和 4 KiB |
| OW27 | Autonomy | goalId, enabled, maxDepth, maxAttempts, deadline | 有界唤醒 |
| OW28 | Checkpoint | projectId, seq, generation, digest, pending | 先核查再激活 |
| OW29 | Projection | projectId, revision, seq, version, digest | 尾序与修订同时校验 |
| OW30 | Trace | id, action, objectId, result, at | 禁止敏感正文 |
