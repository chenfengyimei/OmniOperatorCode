# 第四阶段上游对照与历史回归

D 为 DSH bb6cdc38 的 packages，C 为 Codex 640a5d9e 的 codex-rs，O 为 OpenCode ea5c2690 的 packages/core。固定全长提交见[既有来源](RUNTIME_MATRIX.md)。各节点按行只读对照。只采纳相应行为，全部实现和测试使用本项目协议。

| 节点 | 项目 | 实现 | 测试 | 本项目复验 |
| --- | --- | --- | --- | --- |
| N33 | D | team/agent-team/src/task-board.ts | team/agent-team/tests/team.spec.ts | 权威、威胁、兼容路径、依赖闭合 |
| N34 | D | team/agent-team/src/task-graph.ts | team/agent-team/tests/team.spec.ts | 30 份协议与错误语义 |
| N35 | C | agent-graph-store/src/store.rs | agent-graph-store/src/local.rs | 15 份协议与依赖反例 |
| N36 | O | src/session/subagent-job.ts | test/subagent-lifetime.test.ts | 休眠零派发、旧声明不变、Go 会话隔离 |
| N37 | D | team/agent-team/src/journal.ts | team/agent-team/tests/persistence.spec.ts | 独占、隔离、事务回滚 |
| N38 | O | src/session/execution/subagent-report.ts | test/subagent-report.test.ts | 稳定键、游标、持久待发 |
| N39 | C | ext/goal/src/runtime.rs | ext/goal/tests/accounting.rs | 旧版本封锁、修订历史 |
| N40 | D | team/agent-team/src/task-board.ts | team/agent-team/tests/team.spec.ts | 状态、里程碑、分配归属 |
| N41 | D | team/agent-team/src/task-graph.ts | team/agent-team/tests/team.spec.ts | 全图验证与阻塞解释 |
| N42 | O | src/session/subagent-job.ts | test/subagent-lifetime.test.ts | 主会话不等待 Worker |
| N43 | D | subagent/subagent/src/structured.ts | subagent/subagent/tests/structured.spec.ts | 结构校验、有限修正与原子发布 |
| N44 | D | subagent/subagent/src/catalog.ts | subagent/subagent/tests/catalog.spec.ts | 先能力匹配再选择 |
| N45 | C | ext/goal/src/accounting.rs | ext/goal/tests/accounting.rs | 公平、有界、幂等结算 |
| N46 | C | core/src/agent/control/spawn_guard.rs | core/src/agent/control/spawn_publication_tests.rs | 独立分配和结果验证 |
| N47 | O | src/permission/policy.ts | test/permission.test.ts | 六层合并和范围收紧 |
| N48 | O | src/permission/policy.ts | test/permission.test.ts | 版本、审批与撤销 |
| N49 | D | subagent/subagent/src/catalog.ts | subagent/subagent/tests/catalog.spec.ts | 启停、升级、两个可信包 |
| N50 | C | agent-graph-store/src/store.rs | agent-graph-store/src/local.rs | 八类关系、持久主体和历史 |
| N51 | D | team/agent-team/src/journal.ts | team/agent-team/tests/persistence.spec.ts | 双方义务及版本摘要 |
| N52 | D | team/agent-team/src/task-view.ts | team/agent-team/tests/team.spec.ts | 分阶段就绪和条件通知 |
| N53 | O | src/session/execution/subagent-report.ts | test/subagent-report.test.ts | 完整影响、意见与用户批准 |
| N54 | D | team/agent-team/src/task-board.ts | team/agent-team/tests/team.spec.ts | 动态成员、十模板、联合验收 |
| N55 | D | subagent/subagent/src/structured.ts | subagent/subagent/tests/structured.spec.ts | 契约验证器和无模型驱动 |
| N56 | C | core/src/agent/control/delivery.rs | core/src/agent/control_tests.rs | 定向收件、复核与撤销 |
| N57 | O | src/artifact.ts | test/artifact.test.ts | 版本、来源、有效性 |
| N58 | C | core/src/agent/control/root_handoff.rs | core/src/agent/control_tests.rs | 八类介入、接管与旧代隔离 |
| N59 | O | src/session/execution/subagent-report.ts | test/subagent-report.test.ts | 独立检查与验收规则 |
| N60 | C | ext/goal/src/accounting.rs | ext/goal/tests/accounting.rs | 无进展检测、预算与停止 |
| N61 | O | src/session/stop-tree.ts | test/subagent-report.test.ts | 休眠、核查、重启不重放 |
| N62 | D | workflow/workflow/src/types.ts | workflow/workflow/tests/workflow.spec.ts | 独立构建及场景驱动 |
| N63 | O | src/session/subagent-job.ts | test/subagent-lifetime.test.ts | 真实隔离、故障切点和限额模型 |
| N64 | D | team/agent-team/src/journal.ts | team/agent-team/tests/persistence.spec.ts | 三平台、短测、风险复核及阶段确认 |

DSH 的任务版本与候选图校验适用于并发任务，长期状态改由项目库持有，写范围警告升级为实际租约。Codex 的取消清理和子目标计量用于保留归属，父子图不替代多对多关系。OpenCode 的后台报告、待发记录和停止树用于区分关闭与取消，交付前额外复核当前权限。结构化报告必须再经过独立证据验证。

旧版只读 0bd67365。omniweave_goals 和 attempts 对应 N39、N46 的旧目标隔离。jobs 和 watchdog 对应 N60–61 的失联与未确认写入。mailbox、artifacts、workspaces、authority 对应 N56–59 的工件撤销、来源和接管。复验 test_v2_omniweave_http、jobs、watchdog 和 receipt_resume 中的迟到回执、双重启动与原键恢复，不移植原数据库。
