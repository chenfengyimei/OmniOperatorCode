# 微内核 V1.0 接口与可扩展性复核

2026-12-12 · N04 · [节点表](../roadmap/PHASE1.md) · [运行手册](RUNTIME.md) · [实测与确认记录](../acceptance/N04.md)

第一阶段的判据是后续系统能否只用公开接口加入一个新能力、替换依赖、处理失败并释放资源。当前有独立的调用、装配和管理边界。[同一候选提交](https://github.com/chenfengyimei/OmniOperatorCode/actions/runs/48983453315) 在三个平台各通过 331 项，达到第一阶段的技术快照条件。正式验收状态以节点表为准。

## 对照范围

本地只读检出三个上游的固定提交，按相同职责比较实现。三个工程各自包含应用层设计，以下只讨论可迁移的机制。未安装或运行上游依赖，未把源码、配置或运行时引入本项目。链接按完整提交号定位，后续无需保留本地副本也能复核。

| 参考项目 | 观察到的做法 | 在本项目中的取舍与验证 |
| --- | --- | --- |
| DeepSeek Harness · `bb6cdc38` | [Scope](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/scope/src/index.ts#L104-L146) 让并发释放者等待同一个清理过程，[工具登记](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/tools/src/index.ts#L168-L197) 把登记与撤销绑定到同一作用域 | K02 已有逆序清理。K14 把共享范围扩至整次卸载，每次加入都重验空间与权限。未清完时只重试残留，重新激活更换代次。见[并发和失败用例](../../tests/integration/plugins.test.ts) |
| DeepSeek Harness | [SDK 传输层](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/sdk/protocol/src/transport.ts#L1-L24) 单独定义字节流与请求、响应、通知的映射 | 当前只提供进程内客户端和 P01 帧解码。传输层不得把身份令牌与普通 JSON 等同。暂不引入远程传输 |
| OpenAI Codex · `640a5d9e` | [ThreadStore](https://github.com/openai/codex/blob/640a5d9e2442628656617620ff45059c2c2aacc2/codex-rs/thread-store/src/store.rs#L190-L205) 把持久化操作收在接口中，[LiveThread](https://github.com/openai/codex/blob/640a5d9e2442628656617620ff45059c2c2aacc2/codex-rs/thread-store/src/live_thread.rs#L444-L461) 区分写入和关闭 | K09 要求工作单元在返回前完成原子提交，K01 独立汇报清理残留。两种存储共用[存储契约](../../tests/integration/storage.test.ts)。不将会话历史、模型配置或应用语义放进存储契约 |
| OpenAI Codex | [公开导出](https://github.com/openai/codex/blob/640a5d9e2442628656617620ff45059c2c2aacc2/codex-rs/core-api/src/lib.rs) 与[执行协调](https://github.com/openai/codex/blob/640a5d9e2442628656617620ff45059c2c2aacc2/codex-rs/core/src/tools/orchestrator.rs#L1-L74) 分工，审批和隔离选择集中处理 | K15 只开放绑定身份后的操作。K16 指定可信等级，K05、K06 派发前复核授权、审批和租约。未知效果交给 K13，不靠重试验证结果 |
| OpenCode · `ea5c2690` | [Bus 接口与服务装配](https://github.com/anomalyco/opencode/blob/ea5c269094dd28e5269497f21c37d666747f0b41/packages/core/src/bus.ts#L164-L214) 分开，[流订阅](https://github.com/anomalyco/opencode/blob/ea5c269094dd28e5269497f21c37d666747f0b41/packages/core/src/bus.ts#L754-L783) 绑定清理过程 | K03 用到期计时、撤权和关闭结束订阅，背压溢出保留 gap。P08 仅处理瞬时投影，可靠消费走 P09。见[到期与消息测试](../../tests/integration/kernel.test.ts) |
| OpenCode | [重启协调](https://github.com/anomalyco/opencode/blob/ea5c269094dd28e5269497f21c37d666747f0b41/packages/core/src/session/execution/restart.ts#L1092-L1104) 处理取消落库和实际中断之间的故障窗口 | K06 记录停止意图，K12 按停止证明回收，K13 单独处理效果证据。[故障注入](../../tests/resilience/recovery.test.ts) 与[结算测试](../../tests/resilience/settlement.test.ts) 分别观察执行次数、占用和回执 |

## 稳定边界

| 使用者 | 可以依赖 | 不应依赖 |
| --- | --- | --- |
| 普通调用方 | `@omnioperator/sdk` 的 `Client`、`MessageStatus` 和 `@omnioperator/protocols` 的公开数据与错误 | 原始身份句柄、任意事务回调、管理令牌、后端与内部服务类 |
| 可信宿主 | `@omnioperator/composition` 的 `createKernel(Options) → Kernel`、`Management` 和导出的适配器类型 | `wire`、内部排队记录、运行中对象、SQLite 表名及内核私有文件 |
| 能力提供方 | P06 精确声明、输入输出校验器，P16 可信工厂与作用域，P15 测试适配器 | 绕过授权直接派发，凭清单或探测值升级隔离权限 |
| 存储、诊断与核查提供方 | 宿主显式注入的 `StorageFactory`、`Database`、`Sink`、`Reconcile`、`Verification` | 给普通客户端暴露数据库，凭日志推断外部效果，替代所有者确认 |

[独立扩展示例](../../tests/integration/extension.test.ts) 仅从 SDK、装配和协议三个包取工程接口。它自备只读能力、校验器和内存模拟后端。授权前不可发现，错误输入被拒绝，授权后读取长度为 5，同键重复提交沿用操作号，实际执行一次且环境全部释放。该示例验证一种新能力和单个后端的替换。多后端路由、跨进程信任和真实隔离仍需独立设计。

## 按模块核查

| 模块 | 本次核查重点 | 验证依据 |
| --- | --- | --- |
| K01、K02 | 重入启动、并发关闭、残留可见，清理完成才进入 closed | [独立核心](../../tests/integration/core.test.ts)、[停止与结算](../../tests/resilience/settlement.test.ts) |
| K03、K04 | 处理无事件时的授权或身份到期，清理句柄与回调的引用。能力依版本和代次查找 | [事件和发现](../../tests/integration/kernel.test.ts)、[插件代次](../../tests/integration/plugins.test.ts) |
| K05、K06 | 只接受校验器的布尔真值。输入不合格零派发，已执行写入的结果不合格则转核查。拒绝自报真实隔离 | [安全门禁](../../tests/security/gateway.test.ts) |
| K07、K08 | 构造时复制策略数据与绑定，时钟等运行服务仍可工作。审计失败阻止派发，诊断失败可降级 | [装配](../../tests/integration/kernel.test.ts)、[审计中断](../../tests/resilience/recovery.test.ts) |
| K09、K10 | 真实 SQLite 独占、事务与重启，版本检查防止任务被过期更新覆盖 | [存储](../../tests/integration/storage.test.ts)、[任务](../../tests/integration/kernel.test.ts) |
| K11、K12 | 重投去重、确认轮次、占用与租约。释放运行额度和放开目标分别取证 | [消息和资源](../../tests/integration/kernel.test.ts)、[迟到证据](../../tests/resilience/settlement.test.ts) |
| K13、K14 | 重启不盲目重放。并发卸载共享进度、跨空间拒绝、重试不重复清理 | [重启](../../tests/resilience/restart.test.ts)、[插件](../../tests/integration/plugins.test.ts) |
| K15、K16 | 显式声明、运行时权限清单、替换测试后端，业务侧不导入内核实现 | [接口锁](../../tests/architecture/kernel-api.test.ts)、[依赖反例](../../tests/architecture/dependencies.test.ts)、[独立扩展](../../tests/integration/extension.test.ts) |

## 兼容与维护

- 线协议仍为 1.0.0，SQLite 格式仍为 1，无需重写数据库。客户端调用名称、参数和返回的运行时字段保持不变。消息状态从 P09 的可达目标派生。自制端口若给状态标注了宽泛的 `string`，应改用 `MessageStatus['state']`。已有服务类型保留原导出，新增宿主优先从装配包取类型。
- 宿主须在创建实例前准备好配置。后续变更用新实例生效。校验器须同步返回布尔值。卸载完成结果只在本次启动、同一空间且下一代尚未激活时复用。进程重启后直接依据持久登记核对，未登记对象仍可返回 NOT_FOUND。
- `pnpm run test tests/architecture` 先构建再用锁定的 TypeScript 对声明统一换行并去除注释。SHA-256 涵盖 SDK、装配、注入契约，排除两项私有事务记录。它与 P01–P20 兼容锁、运行时方法清单、正反例分别检查不同风险。签名变动需审阅声明差异、消费方、版本与迁移，禁止只更新指纹消除失败。
- 新能力、策略组合及工作流优先在外围实现。安全修复、真实隔离的新证据链、存储升级或超出既有容量的负载，按 [ADR](../decisions/README.md) 和[风险登记](../risks/REGISTER.md) 复核。若需演进，在开发线上发布新版本，保留已归档分支指向不变。
