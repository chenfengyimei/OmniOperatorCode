# 第三阶段研发与验收计划 V1.0

Agent Runtime V1.0 · 2026-12-13 · [前置 N17](../acceptance/N17.md) · [架构](../architecture/RUNTIME.md) · [上游研究](../legacy/RUNTIME_MATRIX.md)

**2026-12-13，项目所有者确认第三阶段通过。** [N32 归档记录](../acceptance/N32.md)包含验收依据和模型补测范围。`agent-runtime` 永久保留第三阶段实现与确认记录。`microkernel@6566ec3` 和 `sandbox@e539f84` 保持原指向。

本表是第三阶段唯一进度来源。各节点独立验证，整阶段统一确认。后续开发在 `main` 进行，完整 OWA、ARCS、产品和编程业务另行立项。

| 节点 | 前置 | 交付 | 状态 | 证据 |
| --- | --- | --- | --- | --- |
| N18 | N17 | 架构与职责边界 | 技术通过 | [N18](../acceptance/N18.md) |
| N19 | N18 | RT01–RT15 和工程框架 | 技术通过 | [N19](../acceptance/N19.md) |
| N20 | N19 | 实例与生命周期 | 技术通过 | [N20](../acceptance/N20.md) |
| N21 | N20 | 会话、输入和事件 | 技术通过 | [N21](../acceptance/N21.md) |
| N22 | N21 | 事务与持久化 | 技术通过 | [N22](../acceptance/N22.md) |
| N23 | N22 | 模型网关、SSE 与 Provider | 技术通过 | [N23](../acceptance/N23.md) |
| N24 | N23 | 上下文与摘要 | 技术通过 | [N24](../acceptance/N24.md) |
| N25 | N24 | 用量与预算 | 技术通过 | [N25](../acceptance/N25.md) |
| N26 | N25 | 工具调度与内核适配 | 技术通过 | [N26](../acceptance/N26.md) |
| N27 | N26 | 推理与工具循环 | 技术通过 | [N27](../acceptance/N27.md) |
| N28 | N27 | 检查点、核查及恢复 | 技术通过 | [N28](../acceptance/N28.md) |
| N29 | N28 | 独立 Worker | 技术通过 | [N29](../acceptance/N29.md) |
| N30 | N29 | Runtime SDK 与独立装配 | 技术通过 | [N30](../acceptance/N30.md) |
| N31 | N30 | 真实执行联调 | 技术通过 | [N31](../acceptance/N31.md) |
| N32 | N31 | 技术基线与阶段验收 | 已通过 | [N32](../acceptance/N32.md) |

## 整体验收

- 独立构建验证全部 RT 协议、SDK、会话持久化和清除，既有 P/SB 契约及公开签名不变。
- A 本地 HTTP/SSE 模型经正式门禁完成工具闭环。B 两个独立 Worker 并行，审批、取消、访问和预算隔离。
- C 长历史安全压缩和重建。D 写入后丢失结果，两次重启不重放。E OpenCode Go 合成输入补测通过，客户端标识和会话 ID 在测试进程中临时添加。
- 三平台公共契约，单列 Linux ARM64 真实隔离。只在独立候选和最终基线按需手动 CI。记录延迟分位数、内存、用量、回收、失败与修订，按 ADR-052 不做长稳。
- [x] 项目所有者确认第三阶段，双仓永久快照为 `agent-runtime`。
