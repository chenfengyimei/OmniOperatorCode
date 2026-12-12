# 旧项目核心机制参考矩阵

N00 · 2026-12-12 · 静态抽查

固定提交为 `0bd67365036e196148569ab8bfc61f13ac75f334`。本地 `OmniOperator` 没有指向该提交的发行标签，故这里只用提交号标识证据。以 Git 对象读取源码与测试，不依赖旧仓当前分支、工作区内容或数据库。未运行旧版测试，表内测试是可追溯的设计输入。

## 机制与复验

源码列相对于 `agent/src/omni/`，测试列相对于 `agent/tests/v2/`。井号后为 Python 定义名。符号定位避免引用其他提交中位置相近但行为不同的代码。

| 编号 | 源码定位 | 旧版测试定位 | 核实的行为 | 新工程取舍与可复验断言 |
| --- | --- | --- | --- | --- |
| L01 | `application/engine.py#start` | `core/test_v2_feature_plugins.py#test_scheduling_starts_after_kernel_recovery_and_is_reclaimed_on_failure` | 初始化、恢复后才启动派发 | 保留顺序。K01、K13 在恢复被阻塞时不得出现新派发，不迁入业务调度器 |
| L02 | `composition/lifecycle.py#_perform` | `core/test_v2_lifecycle.py#test_shared_budget_reuses_pending_cleanup_and_retains_instance_lock` | 关闭阶段共享时间预算，重用未完成的关闭工作，报告残留 | K02 让两个并发关闭请求共享同一清理，未清理完不能先放开存储 |
| L03 | `application/capabilities.py#_register` | `core/test_v2_capability_plugins.py#test_registration_is_atomic_and_run_providers_cannot_shadow_owner_or_controls` | 先检查重名、保留名和适配器归属，再更新注册表 | K04、K14 整批注册，第二项冲突时第一项也不可见，资源只由一方关闭 |
| L04 | `adapters/persistence/repository.py#approved_dispatch` | `core/test_v2_isolation_execution.py#test_authorization_generation_change_at_the_dispatch_gate_blocks_the_container` | 派发时检查批准动作的参数、时限、运行态和策略版本，测试在最后关口更改授权代次 | K05 重新判定 P04，等待期间撤权后模拟后端调用计数为零 |
| L05 | `application/isolation.py#_execute` | `core/test_v2_isolation_execution.py#test_missing_engine_fails_closed_and_keeps_the_os_isolation_requirement` | 探测后端不可用时保留隔离要求并拒绝调用 | P15 保留拒绝语义。模拟器不能满足真实隔离要求，不引入旧容器实现 |
| L06 | `adapters/persistence/repository.py#accept_turn` | `http/test_v2_omniweave_http.py#test_concurrent_replays_and_payload_conflict_keep_one_admission` | 在主体、通道、请求键内比对载荷指纹，返回已有受理或冲突 | P07、K06 对并发同键相同输入只受理一次，对异载荷返回冲突，去掉会话字段 |
| L07 | `adapters/persistence/database.py#_execute` | `http/test_v2_omniweave_http.py#test_interrupted_observation_rolls_back_turn_before_it_can_run` | 工作单元在事务中执行，测试在附加写入后抛错验证整笔回滚 | P12、K09 在审计写入处注入故障，受理、占用与投递记录不能只成功一部分 |
| L08 | `adapters/persistence/database.py#_execute` | `core/test_v2_credential_authority.py#test_cancelled_review_remains_owned_until_the_atomic_commit_finishes` | 已提交给执行器的数据库操作与等待方取消分开处理 | K09 保留在途事务占用，关闭不能提前完成。重启查询已提交记录，不重复提交 |
| L09 | `adapters/persistence/lease_repository.py#lease_acquire` | `http/test_v2_omniweave_jobs.py#test_job_cancel_is_idempotent_and_rejects_stale_fence` | 过期但仍有活跃运行的租约不能抢占，重新发放递增代次 | P13、K12 检查持有者和代次，旧持有者不能更新或释放新租约 |
| L10 | `adapters/persistence/omniweave_jobs.py#omniweave_job_cancel` | `http/test_v2_omniweave_jobs.py#test_cancel_keeps_lease_and_claim_until_cleanup_completes` | 已运行作业先记录取消请求，清理期间保留领取权与租约 | K06、K12 人为暂停清理，验证第二个写者无法进入，清理后才能回收 |
| L11 | `adapters/persistence/omniweave_mailbox.py#_owa_request_peer` | `http/test_v2_omniweave_http.py#test_peer_mailbox_reuses_worker_sessions_and_delivers_once` | 检查接收范围，并按发送方、版本、请求键和指纹识别重复 | K11 只提取作用域与去重语义。确认丢失后可以重投，内部消费结果只提交一次 |
| L12 | `adapters/persistence/run_checkpoint_repository.py#_checkpoint_valid` | `core/test_v2_kernel_restart.py#test_reboot_resumes_only_at_a_proven_boundary` | 原始输入、权限版本、已确认操作与后续回执共同决定能否续跑 | P14、K13 模拟派发前、派发中、结算后强制退出，分别验证可重判、待核查、复用回执 |
| L13 | `adapters/persistence/repository.py#recover` | `http/test_v2_omniweave_receipt_resume.py#test_mailbox_dispatched_write_stays_unknown_until_review` | 无法确认的执行中动作转未知，发送中消息也单独处置 | K06、K13 两次重启不重复写入。只有核查证据可推动后续处置 |
| L14 | `adapters/persistence/action_review_repository.py#action_review_commit` | `core/test_v2_action_review_execution.py#test_crashed_plugin_remains_unknown_after_revoke_and_owner_confirmation` | 核查决定单独入账，原始未知动作与插件撤权事实仍可追溯 | P14、P19 核查后保留原始回执、证据与结论，不恢复已撤权限 |
| L15 | `application/engine.py#_execute_job` | `http/test_v2_omniweave_jobs.py#test_defer_releases_claim_of_terminal_job` | 作业已被其他路径处理时，旧执行者放弃领取权，不以自己的失败回执覆盖结果 | K06、K12 令取消先结算再送达旧失败，验证原结果不变、清理可重入 |

## 两处需要重新设计的细节

- **启动后如何处理旧资源**。旧版 `adapters/persistence/repository.py` 的 `recover` 先调用多组领域恢复逻辑，末尾第 1608 行统一释放仍为 held 的租约。新内核没有那些领域清理器。P13、P14 将“旧权限失效”和“资源可重新授予”分离，后者需要独立证据。此差异不构成对旧版实际故障的断言。
- **取消与迟到结算**。历史修复 `fc9b29e0` 将 `run_not_running` 纳入作业被抢先处理的错误集合。当前快照 `domain/omniweave.py` 第 461 行与 `application/engine.py` 第 676 行可交叉核对。新内核保留“失去写权的执行者不能覆盖既有结果”的约束，具体业务错误码由上层处理。

旧版架构测试 `agent/tests/v2/core/test_v2_architecture.py` 检查导入方向、领域 I/O 和存储实现位置，同时用非法样例验证检查器本身。新工程在 N02 依据 [自己的依赖规则](../architecture/DEPENDENCIES.md) 建立 TypeScript 检查。

## 复核方式

从新仓根目录可运行以下只读命令。脚本逐项检索矩阵中所列的源码和测试定义，无法代替人工阅读断言。

```sh
node scripts/check-n00.mjs --legacy ../OmniOperator
git -C ../OmniOperator show 0bd67365:agent/src/omni/adapters/persistence/lease_repository.py
git -C ../OmniOperator show fc9b29e0 -- agent/src/omni/domain/omniweave.py
```

若未来确认正式发行提交与此快照不同，只补查涉及的差异并登记新证据，保留本表快照来源。
