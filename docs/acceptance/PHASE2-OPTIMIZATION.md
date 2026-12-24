# 第二阶段优化验收记录 · Sandbox

2026-12-23 · dev@8ca8a11 加工作树 · macOS arm64 · Node 24.16.0、pnpm 11.25.0 · [串行计划](../roadmap/PHASE1-6-OPTIMIZATION.md) · [评审](../reviews/02-sandbox.md) · [ADR-241](../decisions/README.md#adr-241-独立-sandbox-受信负载装配)

## 范围与复查

独立 Sandbox 负责隔离、资源、进程和证据。普通内核、模型、产品与现有工程入口均不获得新的服务控制权。[N05 固定参考](../legacy/AGENT_MATRIX.md)的 12 处经只读 Git 对象核对。采纳 DSH 的分维度探测、Codex 的执行归属、OpenCode 的所有者代次与停止后核查，放弃广域文件放行、通用代理和会话恢复调度。N15 原入口、SB01–SB12、P15 和旧兼容锁保留。新入口由独立声明指纹及跨包允许和拒绝用例保护。

| 验收项 | 本次实现与观察 | 适用范围 |
| --- | --- | --- |
| 负载与拒绝解释 | 受信入口复用 SB02、SB07、compilePolicy 与 matchCapabilities。档位、原输入、服务和依赖进入批准指纹。非服务声明服务、缺 CPU 强制、证明过期、版本变化、撤权、审批后换输入均拒绝 | 策略及合成观测验证；真实后端能力仍在派发时复核 |
| 依赖和增量缓存 | 私有目录只读文件按内容和权限重验，拒绝路径逃逸、别名、硬链接、内容或权限变化。缓存绑定成功证明、准备句柄和相同指纹，覆盖重复、超量、撤权、污染、按值复制和关闭 | 显式输入清单及单任务内存。未挂宿主包目录，未给产品开放网络 |
| 资源和长任务 | 物理池与候选分别计并发。不同目标独立占位，别名仍冲突。Linux 各项计数器独立取样，保留高水位，在启停补采。修正通用等待函数在 60 秒提前结束的问题 | macOS 真实固定等待 10.2 秒后正常停止，第二次执行主动取消并清空占用。超过 60 秒只用虚拟时钟验证。Linux 容器限额仍为 10000 ms |
| 服务生命周期 | 固定只读 SQLite 在 Seatbelt 内完成就绪、续期探针、quick_check、正常退出和销毁。锁文件权限改变后无第二次创建。测试发现先退出与同时就绪的竞态，修复后失败码在日记重开后仍可核对 | 真实本地进程及 SQLite 日记。端口冲突、桥断开、探针超时、过期回复、撤权、退出、错误所有者和残留分支为合成故障 |
| 停止与恢复 | 所有服务复用 ProcessSupervisor、RecoveryLog 及 ResourcePool。错误停止证明或残留保留占用，关闭返回 BLOCKED。用原尝试补证后重开不再次执行 | 没有按进程号接管、没有自动重发。效果未知仍按现有核查规则处理 |

## 本机命令

以下阶段回归使用临时 HOME、配置及数据目录。模型未外发，未操作专用引擎或用户容器。次数有重叠，不能相加为独立覆盖数。

| 检查 | 结果 |
| --- | --- |
| `node scripts/check-n05.mjs --references xuexi` | 12 条原始引用通过，只读 Git 对象 |
| `pnpm run check:docs`、`pnpm run check:sandbox`、`pnpm run check:arch` | 通过，12 张 SB Schema、18 个类型和原兼容锁，76 层、75 包 |
| `pnpm run test:sandbox` | 58 通过，其中负载专项 18 项 |
| `pnpm run test:recovery` | 17 通过、1 项 Linux 专用跳过 |
| `pnpm run test:isolation` | 10 通过、6 项容器跳过。两项新增 macOS 真实用例通过 |
| `pnpm run sandbox:smoke` | 一轮 macos-seatbelt，completed=1、residual=0 |
| `pnpm run test:integration` | 47 通过、4 项按平台跳过，含 K16 和物理目标协调 |
| `pnpm exec vitest run tests/architecture/sandbox-api.test.ts tests/architecture/dependencies.test.ts tests/architecture/snapshot.test.ts` | 26 项通过，旧入口与新声明分别检查 |
| `pnpm exec tsc -p tsconfig.json --noEmit`、`pnpm run format:check`、`pnpm run lint`、`git diff --check` | 通过 |
| `pnpm run verify` | **全仓未通过**。在 check:engineering 的 projection-v2 声明比较停止。工作树与 HEAD 的该文件 Git 对象同为 4bd692271b5af03f8cbfa2fc216a06790b6e1d70。第三阶段已登记这项历史漂移，修复后复跑全仓检查 |

## 结论与回退

本轮独立 Sandbox 的六项门槛达到，可按顺序进入 Runtime 处理上述工程接口差异。没有将全仓检查、其他平台或产品端可用性记为通过。未测原生 Linux、Windows、专用容器新采样、真实包仓与多语言冷暖构建、长稳、机器断电、通用数据库服务及浏览器连接。停用新增装配时按[运行手册](../specifications/SANDBOX_RUNTIME.md#受信负载装配)取消、核实停止并保留日记和未决效果。旧请求不能重新批准后自动重放。

本节点内容 SHA-256 为 `5dc26c446df91d982b5460b7e58e81f681eb72da2d78d86b744a70db6bbcd923`。按路径排序后依次拼接路径、NUL、文件内容、NUL。范围如下。

```text
sandbox/providers/package.json
sandbox/providers/src/engine.ts
sandbox/providers/src/index.ts
sandbox/providers/src/native.ts
sandbox/providers/src/workload-v1.ts
sandbox/resources/src/index.ts
sandbox/sdk/package.json
sandbox/sdk/src/cache.ts
sandbox/sdk/src/profile.ts
sandbox/sdk/src/service.ts
sandbox/sdk/src/workload-v1.ts
scripts/check-architecture.ts
tests/architecture/dependencies.test.ts
tests/architecture/sandbox-api.test.ts
tests/isolation/workload.test.ts
tests/sandbox/resources.test.ts
tests/sandbox/workload.test.ts
```
