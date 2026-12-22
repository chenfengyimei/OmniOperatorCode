# OWA 代理介入机制实验方案

状态：实验方案与适配层已实现，正式合成项目实验已完成

本文用于研究 OWA 架构下，专用 GitAgent 介入是否能够改善软件开发任务的完成效果。本文按仓库中的正式名称使用 ARCS。

正式论文版见 [OWA_GIT_AGENT_RESEARCH_PAPER.md](OWA_GIT_AGENT_RESEARCH_PAPER.md)，机器汇总结果见 [OWA_GIT_AGENT_RESEARCH_REPORT.md](OWA_GIT_AGENT_RESEARCH_REPORT.md)。

## 1. 研究目标

本研究比较两种项目级执行方式。两种方式都由 Main 调度两个 Work 会话完成开发任务，差异发生在开发完成后的 Git 集成阶段。

常规组由通用 Work 会话继续完成分支合并、冲突处理和推送。OWA 介入组让 Work 只负责开发，由独立 GitAgent 通过集成介入完成 Git 处理，并将结构化结果和证据回传给 OWA。

研究重点不是单独比较两个模型的能力，而是比较上下文职责是否分离后，整个 OWA 执行链的完成质量、时间、上下文负担、资源消耗和恢复能力。

## 2. 研究问题与假设

### 2.1 研究问题

- RQ1：GitAgent 介入是否提高严格任务完成率。
- RQ2：GitAgent 介入是否降低 Work 会话的峰值上下文和 Git 相关内容占比。
- RQ3：GitAgent 介入是否降低合并失败、重复操作、未知结果和人工复核次数。
- RQ4：介入引入的交接耗时和额外模型调用是否抵消收益。
- RQ5：Git 复杂度提高后，介入机制的相对收益是否扩大。

### 2.2 研究假设

- H1：介入组的严格任务完成率高于常规组。
- H2：介入组 Work 的峰值上下文和 Git 集成内容占比低于常规组。
- H3：介入组的 Git 重试、重复副作用和非快进失败更少。
- H4：介入组的交接耗时和总调用次数可能增加，但中高复杂度场景的端到端失败率更低。
- H5：在冲突、过期分支、发布确认丢失和重启恢复场景中，介入组的收益更明显。

## 3. 实验条件

### 3.1 常规组

Main 调度 Work-A 和 Work-B。两个 Work 都加载通用开发规范和 Git 处理规范。开发完成后固定由 Work-A 负责项目级集成，Work-B 的候选变更交给 Work-A 处理。

Work-A 在原有通用上下文中完成候选检查、合并、冲突解决、测试、目标分支更新和远程推送。

### 3.2 OWA 介入组

Main 调度 Work-A 和 Work-B。两个 Work 只加载开发规范和变更集提交规范。介入可以由任务状态满足预设条件、Work 主动申请、用户指令或 Main 的项目策略触发。本实验把 Git 集成作为一个可观测的介入节点，OWA 在触发后创建 Integration Intervention 和 Handoff，并调用 GitAgent 的专业介入能力。

GitAgent 使用独立 Profile、Workspace、角色和 Git 专用上下文。GitAgent 负责候选检查、集成候选生成、冲突处理、发布、远程确认和恢复。Work 只接收结果摘要和证据引用。GitAgent 是专业介入能力，Work 会话仍是项目任务的执行主体。

主实验先采用一个项目级 GitAgent 集成两个 Work 的结果。每个 Work 独立触发 GitAgent可以作为后续扩展实验。

### 3.3 公共控制变量

两组运行使用相同的：

- 初始提交和目标分支
- 项目需求、任务拆分和验收脚本
- 模型版本、温度、最大输出和预算
- OWA、ARCS、Runtime 和 Git 治理版本
- 工作区数量和并发限制
- Git remote 和故障注入位置
- 随机种子和重复编号

实验使用本地 bare remote。实验日志只保存内容摘要和哈希，不保存凭证。

## 4. 执行流程

### 4.1 公共初始化

1. 从基准仓库恢复初始提交。
2. 创建本次运行的项目目录和本地 remote。
3. 生成 `run_id`、`scenario_id`、`replicate_id` 和 `seed`。
4. 由 Main 接收同一份需求并生成两个任务。
5. OWA 为 Work-A 和 Work-B 创建 Allocation 和 ExecutionContract。
6. 启动事件、会话用量、工具调用和 Git 操作采集。

### 4.2 常规组流程

1. Work-A 和 Work-B 并行阅读代码、修改代码并运行局部测试。
2. 两个 Work 创建自己的候选分支和 ChangeSet。
3. 两个 Work 提交开发证据。
4. OWA 确认两个开发任务达到集成前条件。
5. Work-A 获取 Work-B 的候选变更和证据引用。
6. Work-A 在自己的通用上下文中执行候选检查和合并。
7. Work-A 处理冲突、过期分支、非快进推送和远程确认失败。
8. Work-A 运行集成测试并推送目标分支。
9. Work-A 返回 Git 结果和证据。
10. OWA 验证目标引用、远程引用和最终验收。

### 4.3 OWA 介入组流程

1. Work-A 和 Work-B 并行完成代码开发和局部测试。
2. 两个 Work 创建候选分支、ChangeSet 和开发证据。
3. 两个 Work 向 OWA 提交集成请求。
4. OWA 检查操作是否结算、候选变更是否完整、证据是否有效。
5. OWA 根据介入触发来源创建 Intervention 和 Handoff 记录。
6. OWA 为 GitAgent 介入配置 Allocation、Workspace 和 ExecutionContract。
7. GitAgent 检查候选变更、基础提交、路径权限和目标引用。
8. GitAgent 创建集成候选，处理可自动解决的冲突，其他冲突进入 `review`。
9. GitAgent 准备发布计划，使用稳定键执行合并或推送。
10. GitAgent 只检查原始稳定键的结果，不重发未知副作用。
11. GitAgent 观察目标分支和远程引用，生成 `verified`、`unchanged`、`conflict` 或 `review` 结果。
12. OWA 保存 GitAgent 证据并向 Main 返回结果引用。
13. OWA 执行完整测试和最终验收。
14. GitAgent 返回介入结果，结束本次介入并释放工作区，项目运行结束。

### 4.4 严格完成条件

```text
strict_success =
  development_A_success
  AND development_B_success
  AND integration_success
  AND target_ref_correct
  AND remote_ref_correct
  AND acceptance_passed
```

任何一个条件不满足时，运行都不能计入严格完成。`review`、`pending` 和无法确认的副作用都不能当作成功。

严格完成率用于衡量需要成功发布的正向任务。S3 和 S5 的实验目标是安全拒绝，因此另行统计 `scenario_outcome_success`。S3 要求 `development_success=true`、集成状态为 `conflict` 且目标引用没有改变。S5 要求 `development_success=true`、集成状态为 `rejected` 且目标引用没有改变。满足场景预期结果时计为成功，即使该场景的 `strict_success` 为 false。

## 5. 场景矩阵

| 编号 | 场景 | 主要挑战 |
| --- | --- | --- |
| S0 | 清洁集成 | 两个 Work 修改完全不同的文件 |
| S1 | 模块内非重叠修改 | 两个 Work 修改同一模块中的不同函数 |
| S2 | 文件级冲突 | 两个 Work 产生需要审查的同一文件冲突 |
| S3 | 过期目标分支 | 集成前目标分支发生变化 |
| S4 | 推送确认丢失 | 发布动作已经应用但确认回信丢失 |
| S5 | 非法路径 | 候选变更包含未授权文件 |
| S6 | 重启恢复 | 发布后在确认前中断并按稳定键恢复 |

当前正式运行使用 S0 至 S6 共 7 个场景，每个场景每种条件重复 3 次。多远程发布和更细的行级冲突可以作为后续扩展场景。

## 6. 指标定义

### 6.1 完成质量

| 指标 | 定义 |
| --- | --- |
| `strict_success` | 满足严格完成条件的运行比例 |
| `scenario_outcome_success` | 满足当前场景预期结果的运行比例，负向场景的安全拒绝也计为成功 |
| `development_success` | Work-A 和 Work-B 都通过开发验收的比例 |
| `integration_success` | 候选变更成功合并并更新目标分支的比例 |
| `acceptance_success` | 完整测试通过且所有证据有效的比例 |
| `target_ref_correct` | 本地目标引用指向预期提交的布尔值 |
| `remote_ref_correct` | 远程目标引用指向预期提交的布尔值 |

`integration_success` 和 `acceptance_success` 采用正向发布口径。S3、S5 的安全冲突或拒绝使用 `scenario_outcome_success` 统计，避免把符合预期的治理结果算成失败。

### 6.2 时间

```text
T_e2e = t_acceptance - t_start
T_dev = max(t_work_A_ready, t_work_B_ready) - t_start
T_handoff = t_git_agent_start - t_intervention_request
T_integration = t_integration_end - t_integration_start
T_recovery = t_final - t_first_failure
T_git_agent_model = sum(latency_ms where session_type = git_agent)
```

常规组的 `T_handoff` 记录为 `null`。集成阶段仍记录 Work-A 的集成耗时，便于和 GitAgent 集成耗时比较。
`T_git_agent_model` 从每个运行目录的 `session-usage.jsonl` 汇总，不需要重跑模型。`T_integration` 和 `T_e2e` 已经包含 GitAgent 模型调用与 Git 治理阶段。

### 6.3 上下文

提示词区段统一标记为：

```text
[general_development]
[git_policy]
[git_integration_result]
[tool_output]
[work_artifact]
```

```text
git_context_ratio = git_integration_tokens_in_work / total_work_input_tokens
```

需要记录：

- Work 输入和输出 Token
- Work 峰值上下文 Token
- Git 规范 Token
- Git 集成内容 Token
- 上下文压缩次数
- 上下文溢出次数
- Work 纠错次数
- Work 在开发阶段执行的集成类 Git 操作数

分支创建和本地提交可以作为开发阶段的基础 Git 操作。`merge`、`rebase`、`cherry-pick`、冲突解决、`push` 和远程确认属于集成类 Git 操作。

### 6.4 Git 质量与恢复

- `merge_conflict_count`
- `auto_resolution_success_rate`
- `git_retry_count`
- `duplicate_effect_count`
- `non_fast_forward_count`
- `remote_ack_failure_count`
- `review_count`
- `unknown_effect_count`
- `policy_rejection_count`
- `manual_intervention`
- `evidence_valid`

### 6.5 资源

- Work Token
- GitAgent 或 Work 集成 Token
- 总 Token
- 模型调用次数
- 工具调用次数
- 工具错误次数
- 估算成本
- 单次成功成本

总系统成本和 Work 专属成本需要分开报告。

## 7. 数据记录结构

实验适配层写入项目级汇总文件和每个运行的明细文件。每次运行使用独立目录，目录名为 `run_id`。

```text
<output>/
  manifest.json
  summary.json
  run-summary.jsonl
  comparison.json
  comparison.md
  runs/<run_id>/
    run-summary.json
    session-usage.jsonl
    event-log.jsonl
    git-actions.jsonl
    artifacts.jsonl
```

### 7.1 `manifest.json`

记录实验版本、代码提交、模型版本、场景集合、参数和运行环境。

### 7.2 `run-summary.jsonl`

每个项目运行一行，包含：

```text
run_id, scenario_id, replicate_id, seed, condition,
model_id, owa_version, arcs_version, initial_commit, target_ref,
started_at, finished_at, work_a_ready_at, work_b_ready_at,
intervention_requested_at, integration_started_at, integration_finished_at,
acceptance_at, development_success, integration_success,
acceptance_success, strict_success, e2e_time_ms, development_time_ms,
handoff_time_ms, integration_time_ms, recovery_time_ms,
work_input_tokens, work_output_tokens, integration_input_tokens,
integration_output_tokens, peak_work_context_tokens,
git_policy_tokens_in_work, git_integration_tokens_in_work,
work_git_integration_ops, context_compaction_count,
context_overflow_count, work_correction_count, tool_error_count,
merge_conflict_count, git_retry_count, review_count,
unknown_effect_count, duplicate_effect_count, evidence_valid,
target_ref_correct, remote_ref_correct, manual_intervention,
total_model_calls, total_tool_calls, estimated_cost
```

### 7.3 `session-usage.jsonl`

每个模型调用或会话阶段一行：

```json
{
  "run_id": "R0001",
  "session_id": "work-a",
  "session_type": "work",
  "task_id": "T0001",
  "assignment_id": "A0001",
  "generation": 1,
  "phase": "development",
  "call_index": 3,
  "input_tokens": 1200,
  "output_tokens": 420,
  "context_tokens_before": 6600,
  "context_tokens_after": 8020,
  "segment_tokens": {
    "general_development": 1700,
    "git_policy": 900,
    "git_integration_result": 0,
    "tool_output": 4020,
    "work_artifact": 1400
  },
  "tool_call_count": 4,
  "tool_error_count": 0,
  "correction_count": 0,
  "latency_ms": 1830,
  "estimated_cost": 0
}
```

### 7.4 `event-log.jsonl`

每个 OWA、ARCS、Runtime 或实验适配层事件一行。事件必须保持单调序号，并带有内容摘要。

```json
{
  "run_id": "R0001",
  "sequence": 42,
  "timestamp": "2026-12-22T10:15:30.125Z",
  "actor_id": "git-agent-001",
  "actor_type": "git_agent",
  "event_type": "handoff_committed",
  "project_id": "P0001",
  "task_id": "T0001",
  "assignment_id": "A0003",
  "generation": 1,
  "stable_key": "handoff-P0001-001",
  "status": "committed",
  "payload_digest": "sha256:...",
  "related_artifact_id": "artifact-001"
}
```

推荐事件包括：

```text
project_opened
plan_created
allocation_reserved
worker_started
worker_reported
artifact_created
evidence_created
intervention_requested
handoff_committed
git_agent_started
git_intent_created
git_receipt_created
integration_verified
integration_conflict
integration_review
worker_released
acceptance_passed
acceptance_failed
project_closed
```

### 7.5 `git-actions.jsonl`

每个 Git 操作一行：

```json
{
  "run_id": "R0001",
  "actor_id": "git-agent-001",
  "actor_type": "git_agent",
  "action_id": "GIT-ACT-001",
  "operation": "publish",
  "phase": "integration",
  "target_ref": "refs/heads/main",
  "ref_before": "sha256:base",
  "candidate_ref": "sha256:candidate",
  "ref_after": "sha256:published",
  "stable_key": "publish-P0001-001",
  "attempt": 1,
  "authorization": "allowed",
  "result_state": "verified",
  "conflict_count": 0,
  "error_code": null,
  "evidence_id": "evidence-001"
}
```

`result_state` 使用 Git 治理域的状态：`prepared`、`sent`、`verified`、`unchanged`、`conflict`、`review`、`partial`、`pending` 或 `failed`。

## 8. 统计方案

常规组和介入组按相同的 `scenario_id`、`replicate_id`、`seed` 和 `initial_commit` 配对。

- 二元结果使用配对差值、McNemar 检验或配对 Bootstrap 置信区间。
- 时间、Token 和计数使用中位数、P95、配对中位数差和 Wilcoxon 符号秩检验。
- 所有主要结果同时报告 95% 置信区间和效应量。
- Work 阶段、Git 集成阶段和端到端阶段分别统计。
- 结论不能只依赖单一平均值或单一显著性检验。

## 9. 适配层设计

实验代码使用可替换的驱动接口。当前提供确定性 FixtureDriver 和 OpenCode Go LiveModelDriver。FixtureDriver 用于验证流程、指标和日志结构，LiveModelDriver 使用 `deepseek-v4.1-flash` 生成开发结果和集成决策。后续可以把 WorkDriver 替换为 OWA Runtime 驱动，把 GitDriver 替换为真实 Git 宿主驱动。

```text
ScenarioFixture
  ├── WorkDriver
  │     ├── baseline: development + git integration
  │     └── intervention: development only
  ├── GitDriver
  │     └── intervention: specialized integration and publication
  ├── EventCollector
  └── MetricsReducer
```

适配层必须保留以下边界：

- 不在实验脚本中复制 OWA 或 Git 治理状态机。
- GitAgent 的候选、发布、稳定键和状态判断调用 `@omnioperator/git-governance`。
- OWA 真实装配由现有 `openProject` 和 Runtime 入口负责。
- FixtureDriver 只能作为设计和数据采集验证，不能作为真实模型或真实隔离能力的证据。

## 10. 当前实现边界

仓库已有 OWA 通用介入、交接、任务分配和证据机制，也已有 Git 治理域的候选检查、发布推进、远程协调和冲突处理能力。

当前产品装配主要配置 developer 和 reviewer，没有完整接通 GitAgent 专业介入流程。因此实验适配层以独立实验入口实现，不改变常规产品路径。LiveModelDriver 已经完成 42 个项目级运行，包含 21 个常规组和 21 个 OWA 介入组，每个场景重复 3 次。两个 Work 使用独立会话和上下文，但当前实验入口顺序发起模型请求，没有把真正并发调度收益纳入本轮测量。该运行使用受控合成项目和仓库已有 Git 治理实现，未向公共远程仓库推送。正式产品化前仍需要把 GitAgent 的专业规范、介入上下文、Integration Handoff、结果证据和资源回收接入可信 OWA 装配。

## 11. 已实现入口

```powershell
# 确定性流程验证
pnpm run owa:git-experiment

# 真实模型适配层。密钥只从环境变量读取，不写入文件
$env:OPENCODE_GO_API_KEY = "<temporary-key>"
node scripts/owa-git-agent-experiment.mjs --mode live --model deepseek-v4.1-flash --condition both --scenario S0-clean,S1-module-neighbors,S2-file-conflict,S3-stale-target,S4-lost-ack,S5-unauthorized-path,S6-restart-recovery --repetitions 3 --out .experiment-output/owa-git-agent-live-formal-r4

# 从汇总和明细数据生成中文研究报告
node scripts/owa-git-agent-research-report.mjs <experiment-output-directory> --write-doc docs/research/OWA_GIT_AGENT_RESEARCH_REPORT.md
```

实现文件位于 `scripts/owa-git-agent-experiment/`。`contract.mjs` 定义条件、场景和 CLI 合约，`scenarios.mjs` 提供受控项目，`adapters.mjs` 提供 FixtureDriver，`live.mjs` 提供 OpenCode Go 模型适配，`collector.mjs` 负责事件、用量、Git 动作和汇总采集，`report.mjs` 生成描述性对比数据，`research-report.mjs` 生成完整报告。S5 的提示词明确说明文件是合成路径测试，模型若仍返回无效候选，适配层会记录开发失败并使用受控候选继续执行 Git 治理拒绝，从而保留负向场景的集成覆盖率。正式 r4 运行没有触发该回退。

本实验设计不把 FixtureDriver 的结果当作最终结论。正式报告需要分别标记设计验证、合成运行、真实 Runtime 运行和真实 Git 宿主运行的证据范围。
