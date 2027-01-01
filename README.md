<h1 align="center">OmniOperatorCode</h1>

<p align="center"><strong>本机运行的多智能体 AI 编程工作台</strong></p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-2563eb"></a>
  <a href="package.json"><img alt="Node.js 24.16.0" src="https://img.shields.io/badge/Node.js-24.16.0-38833d"></a>
  <a href="docs/roadmap/phase7/PLATFORMS.md"><img alt="Target platforms: Windows, macOS, Linux" src="https://img.shields.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-0078D6"></a>
  <a href="docs/architecture/OWA.md"><img alt="Architecture: OWA + ARCS" src="https://img.shields.io/badge/architecture-OWA%20%2B%20ARCS-8250df"></a>
  <a href="https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.2"><img alt="Release: v1.0.2" src="https://img.shields.io/badge/release-v1.0.2-brightgreen"></a>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#为什么是-omnioperatorcode">项目特点</a> ·
  <a href="#架构创新">架构创新</a> ·
  <a href="docs/wiki/Home.md">Wiki</a> ·
  <a href="docs/showcase/README.md">示例</a> ·
  <a href="#参与开发">参与开发</a> ·
  <a href="README.en.md">English</a>
</p>

**OmniOperatorCode 是一个本机优先的 Super Agent 多智能体工程工作台。** 用户在一个 Super 会话中描述目标，Main 负责理解需求、拆分模块、派遣 Worker、协调接口、处理失败和汇总结果。Worker 是可以复用的完整开发会话，能够在任务范围内读取、搜索、编辑、新建目录、执行命令、运行测试和持续迭代。一次性的探索、分析和测试可以交给临时 Subagent。

工作台运行在本机，Web 和桌面 App 使用同一套工作台协议、共享客户端和 UI 组件。OWA 负责目标、计划、分配和续接，ARCS 记录模块之间的长期协作关系，Agent Runtime 管理模型、上下文、工具和用量，隔离执行层负责工作区、进程和资源，微内核统一身份、授权、租约、审计、持久化和恢复。用户只在方向、授权、冲突、预算提升或确实需要决策的节点介入，内部核查和重复操作留在系统链路中完成。

![当前 optimize 分支的 Super 工作台，Main 汇总前端、后端和可视化三个 Worker 的回报并显示已保存的文件变更](docs/showcase/images/latest/project-summary.png)

*以下截图来自当前工作树的浏览器回归。测试使用本地回环模型、合成执行器和临时项目，展示真实 UI、工具链和状态流转，不代表付费模型、真实第三方账号或正式平台签名验收。*

## 最新工作台截图

截图由下面两套浏览器回归生成。主场景会从空目录开发前端、后端和可视化模块，两套脚本都会创建临时项目，跑完后清理状态，不会读取用户项目或外部密钥。`OMNI_WEB_SCREENSHOTS` 指向截图目录，未设置时脚本仍会运行但不保存图片。

```sh
OMNI_WEB_SCREENSHOTS="/tmp/omni-readme-shots" \
  node --experimental-test-module-mocks scripts/web-modules.test.mjs
OMNI_WEB_SCREENSHOTS="/tmp/omni-readme-shots/external" \
  node scripts/web-external-ui.test.mjs
```

<p align="center">
  <img src="docs/showcase/images/latest/project-summary.png" alt="Super 会话显示三个模块 Worker 的汇总和已保存文件" width="48%">
  <img src="docs/showcase/images/latest/worker-handoff.png" alt="Main 派遣前端、后端和可视化 Worker 并展示批次续接" width="48%">
</p>
<p align="center">
  <img src="docs/showcase/images/latest/worker-history.png" alt="主会话追问 Worker 工具记录并确认完整执行历史" width="48%">
  <img src="docs/showcase/images/latest/orders-before.png" alt="订单平台第一次生成的前端页面，显示本周 12 单" width="48%">
</p>
<p align="center">
  <img src="docs/showcase/images/latest/orders-after.png" alt="订单平台完成跨模块修改后的页面，显示本月 76 单" width="48%">
  <img src="docs/showcase/images/latest/external-events.png" alt="外部委托事件的信息源与社区事件记录界面" width="48%">
</p>
<p align="center">
  <img src="docs/showcase/images/latest/event-inbox.png" alt="外部委托事件收件箱显示来源、内容和投递状态" width="48%">
</p>

截图重点展示 Main 与 Worker 的会话归属、工具链边界、变更回执、并行分屏、信息源订阅和接收记录。完整的逐步示例见 [docs/showcase](docs/showcase/README.md)。

## 为什么是 OmniOperatorCode

### 把复杂目标交给一个 Super Agent

用户不需要把一个大型项目强行拆成单文件任务。Main 可以把前端、后端、数据层、测试和可视化分成多个模块 Worker。每个 Worker 保有稳定身份和完整历史，同一项目的后续任务优先复用已经做过该模块的 Worker。模块之间需要接口协调时由 Main 统一转发和决策。

### 让用户看见真正发生的事

主会话的工具链只显示 Main 的派工、协调和汇总。Worker 会话显示自己的读取、搜索、编辑、命令和测试，每一步都可以展开。完成回复支持 Markdown、文件链接、网页链接和图片预览。变更长条显示文件数、增加行数、删除行数和逐文件差异。工作台只提醒需要用户处理的状态，内部核查和重复操作不会堆到用户面前。

### 支持长程、多轮和故障恢复

任务、消息、分配、工具、检查、交付和用量分别持久化。模型连接中断、审批回执丢失、Worker 失败、进程重启或写入结果不明时，系统查询原记录并从安全断点继续。未知效果不会自动重放，已完成模块可以先写入工作目录，失败模块保留续接位置。

### 面向生态而设计

插件、模型、工具、外部渠道、工作台和桌面宿主都通过版本化协议或注入端口接入。GitHub Issue、Pull Request、自建网站、飞书和 QQ 可以通过 `webhook.v1` 进入同一 Main 链。插件作者可以使用清单和签名 SDK 生成发布请求，市场审核、安装、撤销和隔离仍由宿主控制。

## 主要能力

| 能力 | 当前行为 |
| --- | --- |
| Super 调度 | Main 可并行派遣多个完整模块 Worker，按依赖等待，优先复用同任务 Worker，并在 Worker 回报后总结 |
| Worker 开发 | 一个 Worker 可以跨多个文件和目录连续开发，执行读取、搜索、编辑、命令、测试和检查 |
| 临时 Subagent | Worker 可按需调用探索、分析、命令和测试子代理。Subagent 不能写文件或继续派生代理 |
| 运行中沟通 | Super 实时接收消息。Work 和 Worker 支持按顺序排队或在下一步引导当前任务 |
| 工具链与变更 | 按会话区分工具调用，支持展开详情、Markdown 回复、实时状态和可核对差异 |
| 会话组织 | 会话支持新建、置顶、重命名、复制 ID、分叉、归档、恢复、排序、分组和 Super 合并 |
| 模型与上下文 | 推理强度按供应商档位自适应。上下文支持四档滑条和精确 Token，设置 `0` 跟随滑条 |
| [预算中心](docs/wiki/Settings.md#预算中心) | 项目累计 Token 和费用默认不限，两项可单独设置。Main 默认可同时调度 5 个 Worker，每个 Worker 可并发 5 个 Subagent。Main 可申请临时提高本轮并发数 |
| 工作台与 App | Web、macOS、Windows、Linux 复用共享状态、协议、设计令牌和核心页面，按项目恢复布局 |
| [外部委托事件](docs/wiki/Webhooks.md) | 在本机工作台接入 GitHub、飞书、QQ、自建网站或公开网址。Super 可管理订阅，Worker 可汇总留言并把日报送回指定会话 |
| 插件生态 | 独立的 `market/1.0.0` 契约、作者 SDK、本地目录、审核、下架、撤销和受控安装计划 |

## 当前状态与证据

- `optimize` 是持续收口第七、八阶段边界的开发分支。`dev`、`main` 和历史阶段快照保持独立。
- 最近一次全量本地验证在提交 [`675fe238`](https://github.com/chenfengyimei/OmniOperatorCode/commit/675fe238) 上完成，176 个测试文件通过，1,875 项通过，42 项因专用隔离引擎或平台专项跳过。构建、类型检查、协议、架构、Web、Sandbox、OWA、ARCS、工程和发行预检均通过。
- 公开桌面工件仍以 [v1.0.2 Release](https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.2) 为准。当前开发分支的代码和截图可能先于公开安装包。
- 真实 GitHub、Gitee、飞书和 QQ 账号回调，公共插件市场、CDN、远程审核，Apple 公证、Windows Authenticode、Linux 发行签名，以及整日真实运行仍需要对应凭证或专用设备。仓库提供本地回环测试、健康诊断和未配置状态，不把这些条件伪装成已完成的实网证据。

## 架构创新

### 三类事实分开保存

一次跨模块开发会留下三种不同事实。任务记录要完成什么，协作关系记录谁负责什么，执行记录记录实际发生了什么。三者分开保存，才能在新会话中继续找回 Worker，也能从最终回复追到具体工具和文件。

### OWA、ARCS 与微内核各司其职

[OWA](docs/architecture/OWA.md) 为项目维护逻辑 Main、目标、计划、任务、分配、检查点和预算。Main 负责沟通与调度，Worker 负责执行。 [ARCS](docs/architecture/ARCS.md) 记录模块、角色、依赖和接口约定，避免多个 Worker 各自修改同一份隐含规则。

[微内核](docs/specifications/MICROKERNEL.md) 只承载身份、授权、租约、资源、执行、审计、持久化、恢复和装配等稳定事实。业务、模型、界面、渠道和插件都在内核之外，通过公开协议和宿主端口接入。这样新增工具或渠道时可以复用相同的授权、去重、撤权和恢复机制。

### 从并行提案到本机文件

![Main 把前端、后端和可视化分别交给三个 Worker，批次回报和实际保存状态都留在主会话](docs/showcase/images/latest/worker-handoff.png)

1. Worker 从同一份项目快照开始，提出带原文和新内容的候选修改
2. 本机服务在隔离副本中合并候选，核对文件版本、范围、权限和检查结果
3. 新一轮编辑会使旧检查失效，必须重新检查最终候选
4. 交付回执确认后才写入工作目录，Main 根据实际证据生成总结
5. 写入结果不明时暂停后续写入，保留原件和核查记录

## 一个完整示例

> 从空目录开发一个订单平台。前端显示订单总数，后端提供 `GET /orders`，可视化模块用柱状图展示数量。先展示本周 12 单，再跨模块更新为本月 76 单，保留测试并核对接口、页面和图表一致。

Super 把前端页面、后端接口和可视化图表交给三个完整 Worker。第一批先创建四个文件并运行检查，第二批复用同一批 Worker，把三个模块一起改到 76。主会话最后汇总保存的文件、Worker 回报、测试状态和后续追问结果。

| 模块 | 负责内容 | 最终结果 |
| --- | --- | --- |
| frontend | 页面标题、样式和浏览器预览 | 显示「本月订单」 |
| backend | `GET /orders` JSON 接口 | 返回 `{ count: 76 }` |
| visualization | SVG 柱状图和数量标签 | 柱宽按 76 单渲染 |

[查看订单平台的完整派工、续接和回报](docs/showcase/README.md)。截图与命令均来自本机 Chromium 回归，使用临时项目、本地回环模型和合成执行器。

## 快速开始

### 桌面安装包

从 [GitHub Releases v1.0.2](https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.2) 下载并核对 `SHA256SUMS.txt`。

| 平台 | 工件 |
| --- | --- |
| macOS Apple Silicon | `OmniOperatorCode-1.0.2-darwin-arm64.dmg` |
| Windows x64 | `OmniOperatorCode-1.0.2-win32-x64.exe` |
| Linux x64 | `OmniOperatorCode-1.0.2-linux-x64.AppImage` |

Windows 安装器提供标准向导、自定义安装路径、开始菜单和桌面快捷方式。macOS DMG 复制到「应用程序」后从启动台、聚焦或访达打开。Linux 使用 AppImage。首次启动自动创建并保留默认工作区，不需要额外选择目录，也不要求用户打开终端。

Windows x64 首次启动时会自动准备随包 Node、系统 PowerShell 和 AppContainer。常规 JavaScript、TypeScript 任务无需安装 WSL2。详见[首次启动与可选的 WSL2 配置](docs/wiki/Getting-Started.md#windows)。

当前工件使用本机候选构建和清单签名，尚未接入 Apple 公证、Windows Authenticode 或发行级 Linux 签名。正式平台签名状态以 Release 说明为准。

### 源码启动

源码开发需要 Git、[Node.js 24.16.0](.node-version) 和 [pnpm 11.25.0](package.json)。

```sh
git clone https://github.com/chenfengyimei/OmniOperatorCode.git
cd OmniOperatorCode
pnpm install --frozen-lockfile --ignore-scripts
mkdir ../omni-demo
pnpm start --project ../omni-demo
```

也可以从 [Gitee](https://gitee.com/chenfengloveyuri/OmniOperatorCode) 克隆。仓库根目录直接运行 `pnpm start` 会打开当前仓库。开发者可以用 `pnpm run desktop` 打开桌面窗口，或用 `pnpm run cli` 运行终端会话。

### 第一个任务

1. 打开工作台，确认项目目录和模型连接
2. 新建会话，默认模式是 Super
3. 发送「创建一个自包含的个人主页，标题是春日书架，列出三本书」
4. 在默认权限下核对文件范围，选择「允许并保存」
5. 打开 Worker 会话、工具链和变更视图，确认文件和检查结果

源码模式的启动终端用于诊断和显式停止网关。桌面安装包不依赖长期可见的终端。工程任务需要合格的隔离执行环境，初次准备可能需要下载平台组件。环境不可用时可以先用 Chat。

## 选择工作方式

| 模式 | 适合场景 | 执行行为 |
| --- | --- | --- |
| **Super** | 复杂项目、跨模块目标和需要统一协调的任务 | Main 派工、协调、接收补充消息并总结，Worker 负责开发 |
| **Work** | 直接和一个开发会话一起完成任务 | 支持多条队列、顺序调整和运行中引导 |
| **Chat** | 讨论设计、解释代码和整理需求 | 只对话，不派工、不运行工具、不改项目 |

在 Super 中可以用 `@worker:前八位ID` 指定已有 Worker。Worker 任务可以跨多个文件，不必按单文件拆开。模型与上下文设置见 [设置说明](docs/wiki/Settings.md)，完整操作规则见 [工作台手册](docs/specifications/WEB.md)。

## 权限、容量与隐私

- 工作台和项目服务运行在本机，远端模型只接收获准的消息、文件内容和上下文
- 完全权限仍受项目授信、隔离、预算、路径和协议门禁约束
- 1M 模型通常提供 300k、600k、800k 和 1M 四档上下文。设置中的 `0` 跟随滑条，`55.5k` 表示 55,500 Token
- 上下文长度影响单次请求。预算中心的 Token 上限和费用上限各自以 `0` 表示不限。项目会持续记录用量，切换模型或重启后也能查看，实际费用以供应商账单为准
- 当前 optimize 工作台在 WB 1.54 扩展路径使用最多 65,536 个文件、单文件 256 MiB、候选总量 2 GiB。WB 1.39–1.53 的冻结客户端仍保留 16,384 个文件、64 MiB 单文件和 512 MiB 总量，实际任务还受模型、权限、隔离、内存、磁盘和供应商限制
- 文件冲突、权限变化、检查失败和未知写入会暂停保存，不会用新请求键自动重放
- Git 提交、远端推送和发布不会由工作台擅自执行

更多处理方式见 [用户指南](docs/wiki/User-Guide.md)、[设置说明](docs/wiki/Settings.md)、[故障排查](docs/wiki/Troubleshooting.md) 和 [平台验收记录](docs/acceptance/WEB.md)。

## 文档与生态入口

- [Wiki 首页](docs/wiki/Home.md)　用户指南、设置、故障排查、架构、SDK、API、插件和 Webhook
- [工作台手册](docs/specifications/WEB.md)　完整 Web 操作规则
- [桌面工作台](docs/specifications/APP.md)　安装、默认工作区、平台能力和更新回退
- [开发指南](docs/wiki/Developer-Guide.md)　代码结构、测试、协议变更和贡献流程
- [SDK 指南](docs/wiki/SDK.md)　产品 SDK、Workbench Client、OWA、Runtime 和市场 SDK
- [本机 API](docs/wiki/API.md)　IPC、workbench.v1、只读 HTTP API 和错误处理
- [扩展与插件市场](docs/wiki/Extensions.md)　扩展边界、清单、审核、安装和回退
- [外部渠道](docs/wiki/Webhooks.md)　GitHub、自建网站和其他 Webhook 适配方式

## 代码导览

项目使用 TypeScript 和 pnpm workspace。要跟踪一条 Super 消息，可以从[消息队列](product/composition/src/work-queue.ts)读到[团队调度](product/composition/src/team-tasks.ts)，再看[项目保存](product/composition/src/project-save.ts)。

| 目录 | 负责内容 | 深入阅读 |
| --- | --- | --- |
| `protocols/` | 公共协议、Schema、状态和版本锁 | [协议治理](docs/protocols/GOVERNANCE.md) |
| `kernel/`、`infrastructure/` | 微内核、存储、平台、诊断和受信装配 | [微内核职责](docs/specifications/MICROKERNEL.md) · [依赖表](docs/architecture/DEPENDENCIES.md) |
| `sandbox/`、`infrastructure/execution/` | 隔离工作区、进程、资源、网络和凭据 | [执行架构](docs/architecture/EXECUTION.md) · [隔离模型](docs/architecture/ISOLATION.md) |
| `runtime/`、`models/`、`coding/` | 模型、上下文、工具和工程执行 | [运行时](docs/architecture/RUNTIME.md) · [工程能力](docs/architecture/ENGINEERING.md) |
| `owa/`、`arcs/`、`domains/` | Main 调度、Worker 协作和领域规则 | [OWA](docs/architecture/OWA.md) · [ARCS](docs/architecture/ARCS.md) |
| `product/`、`interfaces/` | 产品宿主、会话、SDK、网关、Web 和 App | [产品架构](docs/architecture/PRODUCT.md) · [工作台协议](docs/roadmap/phase7/CONTRACTS.md) |
| `extensions/` | 扩展宿主、插件市场和作者 SDK | [市场规范](docs/specifications/MARKETPLACE.md) |
| `testing/`、`tests/`、`scripts/` | 测试装配、契约测试和短链路 | [开发指南](docs/wiki/Developer-Guide.md) |

## 参与开发

欢迎通过 [Issues](https://github.com/chenfengyimei/OmniOperatorCode/issues) 报告问题，或提交带有复现步骤和验证结果的 Pull Request。反馈界面问题时请写明操作系统、启动方式、会话模式和预期结果，并遮盖密钥、私有路径和项目内容。

| 命令 | 用途 |
| --- | --- |
| `pnpm run check:docs` | 阶段资料和基础文档检查 |
| `pnpm run check:wiki` | Wiki 源文档链接和代码围栏检查 |
| `pnpm run check:web` | Web 契约、目录、工具链和工作区回归 |
| `pnpm run test:web` | 构建工作台并运行 Web 测试 |
| `pnpm run test:web-main` | Super、Worker、队列和主会话回归 |
| `pnpm run check:marketplace` | 插件 Registry、签名、撤销和安装门禁检查 |
| `pnpm run app:release-preflight` | macOS、Windows、Linux 发行签名预检 |
| `pnpm run verify` | 仓库综合检查，不调用收费模型 |

开始修改前请阅读 [AGENTS.md](AGENTS.md)、[系统分层与依赖规则](docs/architecture/DEPENDENCIES.md)、[安全模型](docs/architecture/SECURITY.md) 和 [开发指南](docs/wiki/Developer-Guide.md)。

## 项目路线

| 阶段 | 主题 | 入口 |
| --- | --- | --- |
| 一 | 微内核 | [计划](docs/roadmap/PHASE1.md) · [基线](docs/acceptance/N04.md) |
| 二 | 隔离与执行 | [计划](docs/roadmap/PHASE2.md) · [验收](docs/acceptance/N17.md) |
| 三 | Agent Runtime | [计划](docs/roadmap/PHASE3.md) · [验收](docs/acceptance/N32.md) |
| 四 | OWA 与 ARCS | [计划](docs/roadmap/PHASE4.md) · [验收](docs/acceptance/N64.md) |
| 五 | 模型与编程 | [计划](docs/roadmap/PHASE5.md) · [验收](docs/acceptance/N112.md) |
| 六 | 产品集成 | [计划](docs/roadmap/PHASE6.md) · [验收](docs/acceptance/PRODUCT.md) |
| 七 | 本机工作台 | [计划](docs/roadmap/PHASE7.md) · [工作台验收](docs/acceptance/WEB.md) |
| 八 | 共享工作台、生态与 App | [计划](docs/roadmap/PHASE8.md) · [App 验收](docs/acceptance/PHASE8-APP.md) · [生态验收](docs/acceptance/PHASE8-ECOSYSTEM.md) |

当前优化分支的进度见 [全链路优化](docs/roadmap/OPTIMIZATION.md) 和 [优化验收记录](docs/acceptance/OPTIMIZATION.md)。历史阶段资料保留为工程证据，不等于当前版本已通过所有真实平台和供应商门槛。

基础工程索引包括 [总体架构](docs/architecture/FOUNDATION.md)、[微内核职责](docs/specifications/MICROKERNEL.md)、[依赖表](docs/architecture/DEPENDENCIES.md)、[安全模型](docs/architecture/SECURITY.md)、[协议治理](docs/protocols/GOVERNANCE.md)、[决策登记](docs/decisions/README.md)、[固定参考矩阵](docs/legacy/CORE_MATRIX.md)、[第一阶段计划](docs/roadmap/PHASE1.md)、[风险登记](docs/risks/REGISTER.md) 和 [N00 记录](docs/acceptance/N00.md)。
隔离基础索引包括 [执行架构](docs/architecture/EXECUTION.md)、[Sandbox 职责](docs/specifications/SANDBOX.md)、[隔离威胁模型](docs/architecture/ISOLATION.md)、[平台矩阵](docs/architecture/PROVIDERS.md)、[Agent 固定矩阵](docs/legacy/AGENT_MATRIX.md)、[内核兼容规范](docs/specifications/KERNEL_COMPATIBILITY.md)、[第二阶段计划](docs/roadmap/PHASE2.md) 和 [N05 记录](docs/acceptance/N05.md)。
模型与工程索引包括 [模型协议](docs/protocols/models/README.md)、[编程协议](docs/protocols/coding/README.md)、[扩展协议](docs/protocols/extensions/README.md)、[编程参考矩阵](docs/legacy/CODING_MATRIX.md)、[工程运行手册](docs/specifications/CODING.md)、[第五阶段计划](docs/roadmap/PHASE5.md) 和 [N112 记录](docs/acceptance/N112.md)。
产品与工作台索引包括 [产品架构](docs/architecture/PRODUCT.md)、[产品入口参考矩阵](docs/legacy/PRODUCT_MATRIX.md)、[产品协议](docs/protocols/product/README.md)、[产品预览手册](docs/specifications/PRODUCT.md)、[第六阶段计划](docs/roadmap/PHASE6.md) 和 [产品验收记录](docs/acceptance/PRODUCT.md)。

## 许可证

OmniOperatorCode 采用 [MIT License](LICENSE)。允许使用、修改、分发和商用，请保留原版权及许可声明。第三方依赖沿用各自的许可证。
