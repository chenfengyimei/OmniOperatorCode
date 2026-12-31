# 开发指南

## 工具链

仓库使用 TypeScript、ESM、pnpm workspace、严格类型检查和 Biome。开发基线是 Node.js 24.16.0 与 pnpm 11.25.0。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build
pnpm run typecheck
pnpm run format:check
pnpm run lint
```

首次接触项目时先读 [AGENTS.md](../../AGENTS.md)、[依赖表](../architecture/DEPENDENCIES.md)、[安全模型](../architecture/SECURITY.md)、[微内核职责](../specifications/MICROKERNEL.md) 和 [协议治理](../protocols/GOVERNANCE.md)。第七阶段和第八阶段的节点表分别见 [PHASE7](../roadmap/PHASE7.md) 与 [PHASE8](../roadmap/PHASE8.md)。

## 代码分层

| 目录 | 责任 |
| --- | --- |
| `protocols/` | 公共协议、Schema、状态和跨边界基础类型 |
| `kernel/`、`contracts/`、`core/`、`services/` | 微内核的授权、租约、审计、持久化和恢复 |
| `sandbox/`、`execution/` | 隔离环境、进程、资源、网络和凭据适配 |
| `runtime/`、`models/`、`coding/` | Agent Runtime、上下文、模型、工具和编程能力 |
| `owa/`、`arcs/`、`domains/` | Main 调度、Worker 协作、任务图和领域规则 |
| `product/`、`interfaces/` | 产品宿主、会话、SDK、CLI、网关和产品协议 |
| `interfaces/workbench-client`、`interfaces/workbench-ui` | Web 和桌面共享的客户端、状态选择器和 UI |
| `extensions/` | 扩展宿主、清单、插件市场和作者 SDK |
| `testing/`、`tests/`、`scripts/` | 测试装配、契约测试、短链路和验收脚本 |

内核不能依赖业务、模型、界面或平台实现。Web 和 App 只能通过共享客户端、工作台协议和 `app-host.v1` 进入宿主。产品层不能直接执行项目程序，执行必须经过授权、隔离和交付门禁。

## 推荐开发流程

1. 先确认改动所属阶段、影响的协议和消费者
2. 读取对应的权威规格和固定参考矩阵
3. 优先修改协议源和实现，再运行生成器，不手改生成物
4. 为成功、拒绝、冲突、撤权、超时、未知效果和恢复路径补测试
5. 运行与改动相关的短检查，保留命令、环境、提交和未测范围
6. 更新所属阶段计划、验收记录和风险登记
7. 核对 Git 身份后提交并双远端推送

新增协议或公开入口时，需要同时更新 Schema、生成物、兼容锁、允许和拒绝测试、依赖声明以及 SDK 文档。不要复制一份平行状态机、授权表或错误分类。

## 常用验证

| 命令 | 范围 |
| --- | --- |
| `pnpm run check:docs` | 阶段资料和基础文档 |
| `pnpm run check:wiki` | Wiki 源文档的本地链接和代码围栏 |
| `pnpm run check:protocols` | 协议生成物和兼容检查 |
| `pnpm run check:web` | Web 契约、目录、工具链和工作区回归 |
| `pnpm run test:web` | Web 构建和测试 |
| `pnpm run test:web-main` | Super、Worker、队列和主会话回归。包括同一 Super 浏览器会话跨过 100 万累计 Token 后刷新续聊的离线用例 |
| `pnpm run test:product` | 产品会话、运行、权限和交付 |
| `pnpm run test:product-sdk` | 产品 SDK 集成 |
| `pnpm run test:engineering` | 模型、扩展、编程工具和工程宿主 |
| `pnpm run verify` | 仓库综合检查，不调用收费模型 |

沙盒日常使用 `pnpm run sandbox:smoke` 和三轮 `pnpm run sandbox:stability`。千轮压力、八小时稳定性、真实供应商和三平台真机联验只能在专门验收中运行，不能把短测结果写成完整平台证明。

## 模型和真实后端

默认测试使用本地模型、合成执行端或回环服务。真实模型与真实隔离需要显式命令并单独留证，例如 `pnpm run runtime:live`、`pnpm run coding:live` 或产品候选脚本。不要把个人密钥提交到仓库，也不要让实网调用进入 verify、CI 或普通文档测试。

## 提交与推送

日常开发在当前开发分支提交。提交前检查 `git var GIT_AUTHOR_IDENT` 和 `git var GIT_COMMITTER_IDENT`，保持所有者配置的「尘风」署名。每完成一个模块或功能节点就提交一次，并按仓库约定把同一提交推送到 GitHub 和 Gitee 的对应开发分支及 `main`。永久技术快照不能改写。

## Pull Request

PR 应说明动机、受影响协议、迁移和回退、测试命令、环境、实测证据、未测范围与剩余风险。界面改动附主要旅程截图或自动化结果。SDK 和 API 改动附最小调用示例和错误处理。文档改动应链接到源码和权威规格，不以内部施工笔记替代用户说明。
