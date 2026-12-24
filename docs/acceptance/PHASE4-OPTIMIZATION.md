# 第四阶段优化验收记录 · OWA 与 ARCS

2026-12-23 · dev@8ca8a11 加工作树 · macOS arm64，Node 24.16.0，pnpm 11.25.0 · [计划](../roadmap/PHASE1-6-OPTIMIZATION.md) · [报告](../reviews/04-owa-arcs.md) · [ADR-243](../decisions/README.md#adr-243-受信目标范围和分配回报)

## 目标和改动

按[第四阶段节点](../roadmap/PHASE4.md)及[固定参考](../legacy/OWA_MATRIX.md)复核目标、任务图、分配、协作契约和恢复。保留单调度器、原键恢复和版本化协作。没有采用按聊天文本判断成功或由 Worker 自发授权的做法。

| 门槛 | 结果与实现依据 |
| --- | --- |
| 先检查再花费 | [范围计算](../../owa/composition/src/progress.ts)核对主执行者与顾问、授权、工具、环境、时间、调用与覆盖。四文件需要至少九次工具，只有八次时零模型请求。RT14 实际上限低于计划时不激活 Worker。调查拒绝测试、额外工具和越界读取。复验要求覆盖所有验证目标 |
| 多目标与部分失败 | [计划与记录](../../owa/composition/src/work-store.ts)将原目标修订、审批摘要、提议摘要、实际任务、分配代次、RT 调用和候选关联。合成双文件中间检查后仍须处理第二项，继续编辑后前次检查失效。无差异、漏项、失败、缺回执、错误报告、撤销改动分别核验 |
| 撤权和恢复 | [调度](../../owa/core/src/scheduler.ts)与[装配](../../owa/composition/src/index.ts)复查原契约、ARCS 版本、授权、当前快照及验收。覆盖撤权、换代迟报、候选变化、Worker 已结算主会话未读取、两次重开。旧分配和未知用量原样保留 |
| 一次答复 | [专项](../../tests/owa/work.test.ts)按同一目标、计划和分配代次保存一次事实回复。可选总结丢失时不补发，未知用量仍预留，失效后隐藏成功结论。Main 没有开发工具 |
| 真实只读 | [本机隔离](../../tests/owa/integration.test.ts)使用本地合成流和真实 macOS 隔离。审批前没有成功答复。获准后读取 sample，核对回执及同一操作的 creating、ready、running、stopping、destroyed 五帧，没有原件写入。初次断言将一笔操作误当一帧，已改为逐帧及操作号核对 |

## 验证及结论

使用独立临时用户目录，真实供应商关闭。以下范围有重叠。

- `pnpm run check:owa` 和 `pnpm run check:arcs` 通过，原 30 和 15 份 Schema 保持兼容。`node scripts/check-phase4.mjs`、ARCS、OWA 短测和独立声明测试通过。
- `pnpm run verify` 退出码 0，135 个文件通过、8 个跳过，1227 项通过、40 项跳过。受测 17 个文件指纹为 `fb39f6010779c635712c8a68ca203bdc28dfdc872e3a8d649931fbde56d4f55b`。
- 收紧只读与复验范围后，重建 owa-composition，`pnpm exec vitest run tests/owa tests/arcs tests/architecture/owa-work.test.ts` 127 项通过，专用 Linux 崩溃 1 项跳过。根 TypeScript、check:arch、lint、format:check、git diff --check 通过。
- 最终指纹 `498ab99e61f46ab03931ef6ee194ea91ba4e1a0b492792ec94229debae4a75b9`。按路径排序拼接路径、NUL、文件、NUL 取 SHA-256。范围为此次 owa 和 tests/owa 变更，以及 scripts/check-architecture.ts、tests/architecture 下的 dependencies.test.ts 和 owa-work.test.ts。

第四阶段本机门槛通过。双文件变更使用合成工具，真实只读证据独立。尚未验证多写者合成、真实供应商、专用 Linux 崩溃、Windows、生产项目及长期恢复。产品层在第六阶段接入。OW、AR、RT 原接口不变。回退时停止新受理，用带范围装配核查原项目、原键和预留。仅为新项目选择旧入口。
