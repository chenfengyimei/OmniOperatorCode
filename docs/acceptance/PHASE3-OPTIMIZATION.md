# 第三阶段优化验收记录 · Runtime

2026-12-23 · dev@8ca8a11 加工作树 · macOS arm64 · Node 24.16.0、pnpm 11.25.0 · [串行计划](../roadmap/PHASE1-6-OPTIMIZATION.md) · [评审](../reviews/03-runtime.md) · [ADR-242](../decisions/README.md#adr-242-runtime-工具投影版本与原调用事实)

## 范围与兼容性

按[固定参考矩阵](../legacy/RUNTIME_MATRIX.md)采用完整流组装、按调用批次裁剪、单一运行者、按尝试预留及原键恢复。拒绝断流后猜测执行结果、按工具名配对及绕过能力目录。复查 [N32](N32.md) 的实网边界，本轮只使用内存模型和本机回环。下游 OWA 与 Product 仍需在自己的阶段接入。

| 门槛 | 实现与证据 |
| --- | --- |
| 可定位拒绝 | [调用事实](../../runtime/contracts/src/facts-v1.ts)关联尝试、步骤、序号、字节数、意图键和内核操作。实际 SQLite 会话中 2049 个汉字被拒，返回 maxLength、2049 和 2048，纠正后 2048 个字符被接纳。两次同 ID 调用共一次提交，拒绝正文未进入数据库。缺字段另测。工程准入拒绝保留错误码 |
| 真实效果和停止 | [本机集成](../../tests/runtime/integration.test.ts)用本地流、真实隔离、核准的 K16 绑定，核对操作号、回执、摘要、占用解除及隔离停止记录。中途撤权不产生写入。cleanup 只表示该次占用观测，不能代替停止证明或测试通过 |
| 预算及上下文 | [同一估算函数](../../runtime/budget/src/plan-v1.ts)区分必需与可选请求。四文件估算 9 次工具、10 步加 2 次外部决策，在 8 工具时先报告缺口，12 请求时可选总结为 0。必需步骤不足、5000 个汉字超过有效窗口，均无模型尝试或扣费。完整 RT06 封装在预留前复核 |
| 一次结算和恢复 | 预留、已知、未知和明确拒绝分列。重复尝试号、用量错位或调用键异常不可继续。未知用量保留预留。新 SQLite 记录及去除新增诊断字段的旧格式样本各重开两次，均无重发。旧操作保留在 unlinked。关闭、伪造及跨 Run 访问分别拒绝。内存任务没有跨进程续跑承诺 |
| 接口兼容 | 恢复 coding-pack 快照的 projection-v2 完整行为。新 [V3](../../runtime/tools/src/projection-v3.ts) 在临时副本按 Run、调用和结果配对，先整体验证再按角色读取。覆盖同工具同调用号、不同步骤、错配零读取、撤权、重开无回调、按 UTF-8 精确截断到完整结果。旧锁及 RT01–RT15 不变，独立校验四份新声明 |

## 本机命令与结果

临时 HOME、XDG 及临时文件目录，禁用外部模型和用户容器。各组有重复覆盖。

- `pnpm run check:runtime` 通过 15 份 Schema、30 个类型及原声明。工程 API 41 组比较通过，第二阶段记录的旧漂移已解除。架构检查及允许、拒绝用例通过。
- `pnpm run test:runtime-recovery` 3 项通过。`pnpm run test:runtime-integration` 4 项通过、1 项专用 Linux 崩溃试验跳过。
- `pnpm run verify` 退出码 0，133 个测试文件通过，8 个跳过，1198 项通过、40 项跳过。独立 Runtime、OWA、ARCS、工程、产品及网页入口短测均走完。该次内容指纹为 `fc04d990400db3c3a774262a0723d9dee09b47821ff37d55d337d5bdf22a5acd`。
- 此后加强调用字节数和结算状态一致性，补多次读回和旧格式回归。`pnpm run test:runtime` 96 项通过。`pnpm exec vitest run tests/architecture/runtime-facts.test.ts tests/runtime/integration.test.ts tests/runtime/recovery.test.ts tests/runtime/facts.test.ts tests/runtime/tools.test.ts` 18 通过。`pnpm run check:runtime`、`pnpm exec tsc -p tsconfig.json --noEmit`、`pnpm run lint`、`pnpm run format:check` 和 `git diff --check` 通过。

## 结论与回退

第三阶段本机门槛通过。未测真实供应商、专用 Linux 崩溃、Windows、长稳、大规模会话增长，未用新信息反推 22:39 旧任务的拒绝原因。逐次计量和工具诊断通过不代表各角色预算已分配或用户已收到回答。回退时先停新受理，保留已发尝试、未知额度、原回执与绑定。只为新 Run 使用旧投影，不改写已持久化记录，不重新派发。

最终 27 个文件 SHA-256 为 `bcfee14ce97aeb817a00b54d7bf2ff1c013d77ca770505a52464cc3bafe677d5`，按路径排序后拼接路径、NUL、内容、NUL。

```text
runtime/adapters/src/coding-v2.ts
runtime/adapters/src/operation.ts
runtime/budget/package.json
runtime/budget/src/index.ts
runtime/budget/src/plan-v1.ts
runtime/composition/package.json
runtime/composition/src/fact-binding.ts
runtime/composition/src/facts-v1.ts
runtime/composition/src/index.ts
runtime/composition/src/managed-v1.ts
runtime/context/src/index.ts
runtime/contracts/package.json
runtime/contracts/src/facts-v1.ts
runtime/loop/src/attempt.ts
runtime/loop/src/index.ts
runtime/persistence/src/records.ts
runtime/recovery/src/index.ts
runtime/tools/package.json
runtime/tools/src/index.ts
runtime/tools/src/projection-v2.ts
runtime/tools/src/projection-v3.ts
scripts/check-architecture.ts
tests/architecture/dependencies.test.ts
tests/architecture/runtime-facts.test.ts
tests/runtime/facts.test.ts
tests/runtime/integration.test.ts
tests/runtime/tools.test.ts
```
