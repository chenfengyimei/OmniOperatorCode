# 第一阶段优化验收记录 · 微内核

2026-12-23 · 依据 [第一至第六阶段串行优化计划](../roadmap/PHASE1-6-OPTIMIZATION.md) 和 [ADR-240](../decisions/README.md#adr-240-k16-物理目标协调入口)。本记录只覆盖本轮第一阶段优化，不改变历史 N04、N17 或第六阶段的所有者确认。

本轮受影响源码与测试的路径内容指纹为 `f07cc0919d734bda57538fb864793b5bcfdf1a4befed68e582644cc54674fa1f`。计算范围为 `infrastructure/storage/src/coordination.ts`、`infrastructure/storage/src/index.ts`、`infrastructure/execution/src/index.ts`、`kernel/composition/src/coordinated-v1.ts`、`kernel/composition/src/index.ts`、`kernel/composition/src/profile.ts`、`scripts/check-architecture.ts` 和 `tests/integration/coordinated.test.ts`，按排序后的路径写入路径、NUL、文件内容、NUL 后计算 SHA-256。

## 实施范围

- 新增 `@omnioperator/storage` 的持久 K12 物理协调账本。它保存物理身份键、活动所有者和单调围栏高水位，要求匹配原操作、启动代次和围栏才能释放。
- 新增 `@omnioperator/composition/coordinated-v1` 受信 K16 子入口。独立执行计划从已捕获的 Sandbox 工作区读取物理身份，其他受信后端必须显式提交已经核对的 `PhysicalTarget`。普通 `createKernel`、SDK 和管理令牌表面不变。
- K16 派发前先取得共享物理租约，再复用既有 K12 逻辑租约。释放沿用既有 K13 停止证明、回执效果和核查决议条件。协调变更只作为受限唤醒提示，不复制授权或核查状态。
- 执行适配器在真实候选打开后复核工作区身份、目标和修订，变化返回 `STALE`。

## 验证证据

| 检查 | 结果 |
| --- | --- |
| `pnpm --filter @omnioperator/storage run build` | 通过 |
| `pnpm --filter @omnioperator/execution run build` | 通过 |
| `pnpm --filter @omnioperator/composition run build` | 通过 |
| `node scripts/check-architecture.ts` | 通过，76 layers / 75 packages / 496 files |
| `pnpm exec vitest run tests/architecture/kernel-api.test.ts tests/architecture/snapshot.test.ts tests/integration/coordinated.test.ts tests/security/gateway.test.ts tests/integration/kernel.test.ts tests/resilience/settlement.test.ts tests/resilience/restart.test.ts` | 原定向集合 35 项通过。新增协调回归另跑 5 项通过 |
| `pnpm exec vitest run tests/security tests/integration tests/resilience` | 74 项通过，4 项按既有平台条件跳过 |
| `pnpm run test:integration` | 44 项通过，4 项按既有平台条件跳过。真实 K16 隔离短链路通过 |
| `git diff --check` | 通过 |

新增 `tests/integration/coordinated.test.ts` 的五组用例验证以下事实。非持久测试协调器不能进入 K16，两个独立内核数据库面对同一物理目标时第二个不会创建或执行环境，释放后第二个才继续，错误所有者不能释放，物理围栏从前一次继续递增。SQLite 锁竞争返回可重试的 `BUSY`。另一启动代次持有目标时，新的内核可以正常启动并把请求留在 K12 就绪队列。没有本地对应操作的未知协调行不会被自动清除，仍需人工核查，已结算行只有在本地已记录匹配的 `released` 占用时才会释放。

## 阶段门槛结论

第一阶段的五项交付内容已按计划中的六条验收条件完成本机核对。K01–K15 快照、V1 公共声明和普通 SDK 兼容测试保持通过。K13 的未知效果、停止证明、证据和决议仍由原恢复服务保存，协调器不提供绕过入口。

本记录不把模拟后端、协调器单测或本机文件锁标成跨主机真实隔离。未测范围包括物理断电、网络文件系统、跨主机锁一致性、Windows 原生环境、长时间稳定性、大规模协调账本、真实供应商模型和三平台联验。跨数据库提交不确定时的策略是保留协调行、拒绝接管并进入受信核查，不能自动释放或重放。

## 回退

停止新 `coordinated-v1` 装配并核对在途操作。保留协调账本、本地操作记录、审计、原始回执、停止证明和 K13 决议。只有确认没有未知效果和在途协调租约后，才可回到原单存储单活动实例装配。不能删除协调账本中的未知所有者行来恢复可用性。
