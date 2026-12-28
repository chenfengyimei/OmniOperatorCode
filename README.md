<h1 align="center">OmniOperatorCode</h1>

<p align="center"><strong>本机运行的多智能体 AI 编程工作台</strong></p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-2563eb"></a>
  <a href="package.json"><img alt="Node.js 24.16.0" src="https://img.shields.io/badge/Node.js-24.16.0-38833d"></a>
  <a href="docs/roadmap/phase7/PLATFORMS.md"><img alt="Target platforms: Windows, macOS, Linux" src="https://img.shields.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-0078D6"></a>
  <a href="docs/architecture/OWA.md"><img alt="Architecture: OWA + ARCS" src="https://img.shields.io/badge/architecture-OWA%20%2B%20ARCS-8250df"></a>
  <a href="https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.0"><img alt="Release: v1.0.0" src="https://img.shields.io/badge/release-v1.0.0-brightgreen"></a>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#能力提升">能力提升</a> ·
  <a href="#架构创新">架构创新</a> ·
  <a href="docs/showcase/README.md">示例</a> ·
  <a href="docs/specifications/WEB.md">使用手册</a> ·
  <a href="#参与开发">参与开发</a> ·
  <a href="README.en.md">English</a>
</p>

**在 OmniOperatorCode 里，你可以把跨模块的改动交给一组 AI 开发者，下一轮再找原班人马接着做。** 在 **Super** 里说出目标，主会话 **Main** 负责分工和汇总。各个 **Worker** 开发时，你可以继续向 Main 提问、调整需求，也可以打开某个 Worker 的会话，查看它读过的文件、提出的修改和执行的检查。

工作台采用**统一微内核和插件化扩展**。OWA 编排本轮任务，ARCS 管理模块之间的长期协作关系，微内核统一管理授权与执行记录。每轮修改都要重新核对文件版本、权限和检查结果，最终回复会告诉你哪些文件已经保存到本机。

![湾岸单车项目的工作台，左侧为 Super 的两次派工和汇总，右侧为库存 Worker 的代码差异和子代理回报](docs/showcase/images/workbench.png)

*本机工作台截图。示例使用预设模型回复和模拟执行器，两个文件实际保存到了临时项目。*

## 能力提升

| 当前本机直连工作台 | [早期工作台](https://github.com/chenfengyimei/OmniOperatorCode/blob/8ca8a11b8e67e78e799058a16b7834ad63355217/docs/specifications/WEB.md#L19-L20) |
| --- | --- |
| **按模块派工**　一次可点名 2 至 8 个符合条件的已有源文件。独立任务可并行，有前置要求的任务依次执行 | Super 分配 1 个开发会话，可另设独立评审 |
| **开发中随时沟通**　Main 展示派工与汇总。每名 Worker 都有独立会话，可以追问、引导当前修改或安排下一项工作 | 在主回复的「工具活动」中查看分工和回报 |
| **调节上下文**　按模型选择四档窗口或精确到单个 Token。压缩时保留当前任务，将工具调用和对应结果放在一起 | [上下文圆环](https://github.com/chenfengyimei/OmniOperatorCode/blob/8ca8a11b8e67e78e799058a16b7834ad63355217/docs/specifications/WEB.md#L122)只显示估算占用 |
| **一次授权完成保存**　默认权限下点一次「允许并保存」，本机服务负责检查和保存。文件被其他程序改过时保留外部修改 | 已有项目通常需重新测试、验收并核对文件、确认写回 |

**六个模块的一次实测**　Main 默认最多同时调度 5 名 Worker。[浏览器测试](docs/acceptance/WEB.md#预算中心与临时提额)在 Super 中要求把六个模块的版本号从 1 改成 2。同意本轮临时提额后，**6 名 Worker 同时开发**。测试逐一核对了六个文件的新内容和对应的 Worker，项目上限仍为 5。拒绝提额时，调度器按原上限分批执行。

[这项测试](scripts/web-main-ui.test.mjs)实际运行了 Chromium、本机网关和调度器，并读写了临时项目文件。模型回复和工程检查结果由测试程序模拟，实际开发的耗时与费用取决于模型服务和任务。

## 架构创新

一次跨文件开发会留下三种有用的信息。**任务**记录这次要做什么，**协作关系**记录谁负责什么，**执行记录**说明实际发生了什么。三者各自保存，因而可以换会话继续合作，也可以从一条回复追到具体代码。

### 一次任务与长期协作

[OWA](docs/architecture/OWA.md) 在每个项目里设置一个逻辑 Main 和一个调度器。Main 理解需求、提出计划并解释结果。调度器核对任务依赖、权限与预算，决定哪些工作可以开始。Main 自身没有开发工具，派工后就可以按顺序回答你接着发来的问题。

[ARCS](docs/architecture/ARCS.md) 单独记录模块、角色、依赖和接口约定。以单车调度为例，库存模块需要向路线模块说明「负数代表缺车」。只要这个约定保持稳定，两边就能分别开发。若改成用正数表示缺口，路线模块也需要一同调整，即使两份文件单独都能通过语法检查。

工作台通过 [Worker 目录](product/composition/src/worker-directory.ts)记录模块归属。同一任务优先找原 Worker。同一受信项目的另一个主会话也能复用已交付过该模块的 Worker 身份，聊天记录、权限和队列各自独立。一次性的代码检索和固定检查可以交给[临时子代理](docs/specifications/WEB.md#worker-复用和临时子代理)，它只向发起者回报，不能改文件或继续派工。

### 多份修改如何成为一次交付

![Main 把库存和路线分别交给两名 Worker，方案合并检查后由本机服务保存。主回复分别呈现修改与检查结果、实际保存状态](docs/showcase/images/super-flow.svg)

1. **按同一份代码分工。** [开发团队](product/composition/src/development-team.ts)以同一份项目快照为起点。每名 Worker 只为分配到的文件提出替换方案，标明原文和新内容。整合时核对原文、版本和修改范围。
2. **检查合并后的代码。** 在隔离副本里应用修改，针对最终内容统一检查。继续编辑会使之前的检查失效。比如要求新建含 10 行非空文本的文件，即使工具回报通过，[只有 9 行的结果也会被拒绝](docs/acceptance/WEB.md#super-调度与结果回报)。
3. **分别确认改动和保存。** [Main 的总结](product/composition/src/main-report.ts)依据原需求、Worker 回报、实际改动的文件清单和检查结果生成。[本机项目服务](product/composition/src/project-save.ts)确认保存后，界面才显示「已在当前项目修改」。总结中断时仍能查看文件和检查结果。

**关掉浏览器会怎样？** 只要本机项目服务仍在运行，已经授权的任务就可以[继续检查和保存](docs/acceptance/WEB.md#本轮修改和保存)。审批回信丢失时，工作台会查询原决定。写入结果不明时，系统会暂停后续写入，避免同一个修改执行两次。

### 一个微内核，多种扩展

微内核把身份、授权、资源占用、执行、审计和恢复等工作划分为 [16 项职责](docs/specifications/MICROKERNEL.md)，通过 [20 组基础协议](docs/protocols/GOVERNANCE.md)协作。界面、模型适配器和编程工具都在内核之外。新增工具可以沿用已有的授权、去重和恢复机制，无需为每个插件重新实现一套。

工作台通过[本机网关](docs/roadmap/phase7/ARCHITECTURE.md)访问项目服务，浏览器不持有宿主凭证。项目服务负责选择受信实现，[扩展协议](docs/protocols/extensions/README.md)定义插件的版本、依赖、启停和工具绑定。插件声明所需的权限，实际授权仍由微内核核对。

- **接入模型**　[Agent Runtime](docs/architecture/RUNTIME.md) 管理会话、上下文、工具调用与用量。每次调用都能关联到具体步骤和原操作。模型连接中断且用量未知时保留预算，重开会话不会自动重发。
- **接入执行环境**　[隔离执行层](docs/architecture/EXECUTION.md)管理工作副本、进程和资源限制。缺少必需的隔离能力时，工程任务会停止，仍可使用 Chat 讨论方案。
- **接入新工具**　宿主通过[公开接口](docs/specifications/KERNEL_BASELINE.md#稳定边界)装配能力，调用方使用绑定身份的 SDK。[只读扩展示例](tests/integration/extension.test.ts)只引用协议、装配和 SDK 三个包。测试用模拟后端验证了授权前不可见、错误输入被拒绝、同一请求重复提交只执行一次。

## 一次开发是怎样完成的

> 给湾岸单车做早高峰调度。跨模块修改 balance.js 和 routes.js。少于 4 辆的站补到 6 辆，调出站至少留 8 辆。先补缺车最多的站，就近调车，车不够时列出缺口。

**Super** 把库存规则和路线分配交给两名 Worker，并在原会话汇总两份回报。我们在「查看 Worker 会话」里追问「恰好 4 辆要补车吗？」库存 Worker 回答不用。打开「查看变更」，两个文件合计 **新增 20 行，删除 2 行**，可以直接核对这条规则。

| 站点库存 | `balance.js` 的返回值 | `routes.js` 如何处理 |
| --- | --- | --- |
| 3 辆 | `-3` | 列入缺车站，补 3 辆到 6 辆 |
| 4 辆 | `0` | 保留现有库存 |
| 9 辆 | `1` | 最多调出 1 辆，留足 8 辆 |

把保存的两个函数放进八站点演示页后，车源充足时可分 4 趟调动 12 辆车。切到「车源不足」，就能看到还有哪两个站点各缺 3 辆。

[按步骤看派工、回复和代码差异](docs/showcase/README.md) · [打开演示文件](docs/showcase/baycycle.html)（下载后用浏览器打开，无需安装或密钥）

![湾岸单车离线示例，地图展示八个站点，右侧清单按顺序列出四趟调度](docs/showcase/images/baycycle.png)

## 快速开始

当前提供源码和桌面安装包。桌面用户可以从 [GitHub Releases](https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.0) 下载 `v1.0.0` 的 macOS Apple Silicon、Windows x64 或 Linux x64 安装包。源码开发者准备 Git、[Node.js 24.16.0](.node-version) 和 [pnpm 11.25.0](package.json)。以下命令会在仓库旁边创建一个空目录，方便第一次试用。

### v1.0.0 桌面版

三个安装包使用同一份工作台和产品后台构建。下载后请先核对 Release 中的 `SHA256SUMS.txt`，再运行对应平台的安装包。当前 Release 工件由本机候选构建产生，清单签名用于工件完整性校验，尚未接入 Apple 公证、Windows Authenticode 或发行级 Linux 签名。正式平台签名和公证完成后会在后续版本更新发布说明。

| 平台 | 工件 |
| --- | --- |
| macOS Apple Silicon | `OmniOperatorCode-1.0.0-darwin-arm64.dmg` |
| Windows x64 | `OmniOperatorCode-1.0.0-win32-x64.exe` |
| Linux x64 | `OmniOperatorCode-1.0.0-linux-x64.AppImage` |

```sh
git clone https://github.com/chenfengyimei/OmniOperatorCode.git
cd OmniOperatorCode
pnpm install --frozen-lockfile --ignore-scripts
mkdir ../omni-demo
pnpm start --project ../omni-demo
```

也可从 [Gitee](https://gitee.com/chenfengloveyuri/OmniOperatorCode) 克隆。在仓库根目录直接运行 `pnpm start` 会打开仓库本身。桌面窗口用 `pnpm run desktop`，终端会话用 `pnpm run cli`。

首次安装时，若仅提示 `Failed to create bin`，且指向尚未构建的 `interfaces/cli/dist/index.js`，可以继续运行 `pnpm start`。启动器会自动构建所需文件。

1. **打开项目。** 首次构建完成后，核对本机窗口显示的目录，选择「信任并打开」。没有弹窗时，按终端提示核对目录并输入 `trust`，在同机浏览器打开一次性入口。保持启动终端开启。
2. **连接模型。** 点输入框右下角「连接模型」。选择 DeepSeek 等供应商，填写模型 ID 和密钥。使用 Ollama、LM Studio 或 vLLM 等本机服务时，先启动服务，再填写端口和模型 ID。保存后可分别切换模型和推理强度。[连接说明](docs/specifications/WEB.md#设置模型并发送消息)
3. **发出第一条需求。** 新会话默认 Super。可以试试「做一个自包含的个人主页，标题为春日书架，列出三本书」。在默认权限下核对文件范围后点「允许并保存」。
4. **看结果。** 回复中会显示实际改动的文件。点「查看变更」审阅代码，或在项目目录打开 `index.html`。保存文件后，Git 提交和推送仍由你决定。

**首次运行提示**　工程任务需要专用执行环境，初次准备可能联网下载依赖。macOS ARM64 使用 Lima/VZ，Windows x64 需要 WSL2 和 systemd，Linux 需要准备专用引擎。准备期间可先用 Chat。之后可从「工作目录」[切换项目](docs/specifications/WEB.md#切换和移除项目)。在启动终端输入 `stop` 可关闭工作台网关。

## 选择工作方式

| 模式 | 适合什么 | 执行时可以做什么 |
| --- | --- | --- |
| **Super** | 让主会话 Main 协调一个或多个开发 Worker | 随时问进度或补充需求。Main 判断是交给原 Worker 继续，还是另行安排 |
| **Work** | 直接和开发会话一起改代码 | 连续发送多条需求，拖动排序，或点「引导」在下一次合适的执行步骤补充要求 |
| **Chat** | 讨论设计、解释贴进来的代码 | 只对话，不派工、不使用工具、不改动项目 |

首条消息受理后，Super 保持独立，Work 和 Chat 之间仍可切换。需要换到另一类会话时，点「新建会话」。

- **追踪一次改动**　[主会话](docs/specifications/WEB.md#super-的派工和回复)展示派工和回报。进入 [Worker 会话](docs/specifications/WEB.md#查看-worker-会话)可逐条展开[工具调用](docs/specifications/WEB.md#会话中的工具调用和-markdown)，也能从[代码差异](docs/specifications/WEB.md#在变更中看代码)引用某一行继续讨论。
- **延续任务**　在原主会话用 `@worker:前八位ID` 指定已有 Worker，或说「新任务」另派。想调整正在进行的工作，可以[引导下一步](docs/specifications/WEB.md#运行中发送消息)，已提交的工具操作会继续执行。
- **控制开销**　[预算中心](docs/specifications/WEB.md#预算中心)默认允许 5 名 Worker 并发，每名 Worker 最多同时运行 5 个子代理。派工、调查、开发和总结按实际用量计费，Worker 不会因固定的模型请求次数停止。临时增加并发不会提高 Token 或费用上限。
- **调整会话**　推理强度优先使用供应商提供的档位。1M 模型的上下文滑条提供 300k、600k、800k 和 1M 四档。设置中填 `0` 跟随滑条，填 `55.5k` 使用 55,500 Token。[上下文说明](docs/specifications/WEB.md#草稿和上下文)

## 权限与当前边界

- 工作台和项目服务运行在本机。使用远端模型会把获准的消息、文件内容或历史上下文发给所选供应商，可能产生费用。本机模型服务也可能转发数据。请核对发送范围，不要在对话中粘贴密钥。
- 想先读代码，可以在 Super 或 Work 中输入 `只读分析 a.js、b.js 比较行为`。这会把选中文件发给模型，不运行项目程序。[只读分析和发送范围](docs/specifications/WEB.md#发送前核对范围和只读分析)
- [从空目录开始](docs/specifications/WEB.md#从空目录开始)时，默认先建一个文件。也可以直接说「创建 index.html、style.css 和 app.js，做一个三栏任务板」，让 Worker 一起检查和保存这三个文件。自动配置下，可以点名文件或让 Worker 按模块协作，分页读取和连续编辑。一份候选最多 16,384 个文件，单文件上限为 64 MiB，含封装元数据的候选内容合计最多 512 MiB。固定检查的覆盖范围有限，实际业务行为仍需单独验证。
- 「已保存」表示文件交付已有回执。如果模型断线前的用量仍待确认，可以在「待我处理 → 通知」里查看原消息。打开通知不会重发请求。
- 遇到文件冲突、权限变化或写入结果不明时，工作台会暂停保存。先核对原操作，避免重复发送。请勿分享一次性入口或转发本机端口。[授权与重连](docs/specifications/WEB.md#授权与撤销) · [构建环境](docs/specifications/WEB.md#会话模式与构建环境) · [平台验证进度](docs/acceptance/WEB.md)

## 代码导览

项目使用 TypeScript 和 pnpm 工作区。要跟踪一条 Super 消息，可以从[补充消息的去向](product/composition/src/work-queue.ts)读到[团队调度](product/composition/src/team-tasks.ts)，再看[本机保存](product/composition/src/project-save.ts)。

| 从哪里读 | 负责什么 | 深入了解 |
| --- | --- | --- |
| `interfaces/`、`services/` | React 工作台、终端、SDK、本机网关和后台服务 | [工作台架构](docs/roadmap/phase7/ARCHITECTURE.md) · [浏览器协议](docs/roadmap/phase7/CONTRACTS.md) |
| `product/` | 会话、项目、审批、变更与交付 | [产品架构](docs/architecture/PRODUCT.md) · [产品协议](docs/protocols/product/README.md) |
| `owa/`、`arcs/`、`domains/` | 任务编排、协作和领域规则 | [OWA 调度](docs/architecture/OWA.md) · [ARCS 协作](docs/architecture/ARCS.md) |
| `runtime/`、`models/`、`coding/`、`extensions/` | 模型接入、上下文、工具调用与编程扩展 | [运行时](docs/architecture/RUNTIME.md) · [工程能力](docs/architecture/ENGINEERING.md) |
| `sandbox/`、`infrastructure/` | 工作区、执行环境、存储和平台适配 | [执行架构](docs/architecture/EXECUTION.md) · [隔离模型](docs/architecture/ISOLATION.md) |
| `kernel/`、`protocols/` | 微内核职责与基础协议 | [内核边界](docs/specifications/MICROKERNEL.md) · [协议目录](docs/protocols/README.md) |
| `testing/`、`tests/`、`scripts/` | 测试装配、集成场景和本地检查 | [工程规范](docs/development/ENGINEERING.md) · [工具链](docs/development/TOOLCHAIN.md) |

**底层能力可以独立验证。** [调度测试](docs/acceptance/PHASE4-OPTIMIZATION.md)中，四个文件至少需要 4 次读取、4 次编辑和 1 次检查。只剩 8 次工具调用时，调度器在发起模型请求前就指出缺口。[编程扩展测试](docs/acceptance/PHASE5-OPTIMIZATION.md)在一个 5,000 行的 Unicode 文件上同时预览首尾两处补丁，保留原来的 BOM 和换行符。这是独立的补丁预览，工作台自动开发仍遵循上述文件限制。

## 参与开发

欢迎通过 [Issues](https://github.com/chenfengyimei/OmniOperatorCode/issues) 报告问题，或提交带有复现步骤和验证结果的 Pull Request。反馈界面问题时请写明操作系统、启动方式、会话模式和预期结果，并遮盖密钥、私有路径和项目内容。

| 本地命令 | 用途 |
| --- | --- |
| `pnpm run check:docs` | 检查首页链接和基础设计文档 |
| `pnpm run test:web` | 构建网页并运行工作台测试 |
| `pnpm run web:build` 后运行 `pnpm run test:web-main` | 用本机模拟服务验证 Super 与 Worker。需要 Playwright 对应的 Chromium |
| `pnpm run verify` | 运行仓库的综合检查，不调用收费模型 |

开始修改前请阅读 [AGENTS.md](AGENTS.md)、[系统分层与依赖规则](docs/architecture/DEPENDENCIES.md) 和 [安全模型](docs/architecture/SECURITY.md)。日常检查在本地执行，[跨平台 CI](https://github.com/chenfengyimei/OmniOperatorCode/actions/workflows/ci.yml) 按需手动启动。

[当前路线图](docs/roadmap/PHASE8.md) · [全链路优化进度](docs/roadmap/OPTIMIZATION.md) · [架构决定](docs/decisions/README.md) · [已知风险](docs/risks/REGISTER.md) · [六阶段架构评审](docs/reviews/README.md)

<details>
<summary>按阶段查阅设计、接口与验收记录</summary>

前六阶段的技术快照已归档。最新开发使用 `dev`，与 `main` 同步。第七阶段已完成基本验收，正式归档与发行验证仍在进行。

| 阶段与计划 | 设计与接口 | 运行与证据 |
| --- | --- | --- |
| [一 · 微内核](docs/roadmap/PHASE1.md) | [基础架构](docs/architecture/FOUNDATION.md) · [协议治理](docs/protocols/GOVERNANCE.md) · [接入边界](docs/specifications/KERNEL_BASELINE.md) · [参考矩阵](docs/legacy/CORE_MATRIX.md) | [运行手册](docs/specifications/RUNTIME.md) · [验收](docs/acceptance/N04.md) |
| [二 · 执行隔离](docs/roadmap/PHASE2.md) | [职责](docs/specifications/SANDBOX.md) · [协议](docs/protocols/sandbox/README.md) · [兼容性](docs/specifications/KERNEL_COMPATIBILITY.md) · [参考矩阵](docs/legacy/AGENT_MATRIX.md) | [运行手册](docs/specifications/SANDBOX_RUNTIME.md) · [平台矩阵](docs/architecture/PROVIDERS.md) · [验收](docs/acceptance/N17.md) |
| [三 · Agent Runtime](docs/roadmap/PHASE3.md) | [协议](docs/protocols/runtime/README.md) · [公开接口](docs/specifications/RUNTIME_API.md) · [参考矩阵](docs/legacy/RUNTIME_MATRIX.md) | [运行手册](docs/specifications/AGENT_RUNTIME.md) · [验收](docs/acceptance/N32.md) |
| [四 · 调度与协作](docs/roadmap/PHASE4.md) | [OW](docs/protocols/owa/README.md) · [AR](docs/protocols/arcs/README.md) · [公开接口](docs/specifications/OWA_API.md) · [兼容性](docs/specifications/MANAGED_RUNTIME.md) · [参考矩阵](docs/legacy/OWA_MATRIX.md) | [运行手册](docs/specifications/OWA_RUNTIME.md) · [验收](docs/acceptance/N64.md) |
| [五 · 模型与编程](docs/roadmap/PHASE5.md) | [模型](docs/protocols/models/README.md) · [编程](docs/protocols/coding/README.md) · [扩展](docs/protocols/extensions/README.md) · [参考矩阵](docs/legacy/CODING_MATRIX.md) | [运行手册](docs/specifications/CODING.md) · [场景](docs/acceptance/CODING_SCENARIOS.md) · [验收](docs/acceptance/N112.md) |
| [六 · 产品集成](docs/roadmap/PHASE6.md) | [入口参考](docs/legacy/PRODUCT_MATRIX.md) · [模型与平台报告](docs/acceptance/N162-candidate/README.md) · [交付清单](docs/acceptance/N162-close/README.md) | [预览手册](docs/specifications/PRODUCT.md) · [验收记录](docs/acceptance/PRODUCT.md) · [结论](docs/acceptance/PRODUCT.md#n162) |
| [七 · 本机工作台](docs/roadmap/PHASE7.md) | [交互设计](docs/roadmap/phase7/WORKBENCH.md) · [平台计划](docs/roadmap/phase7/PLATFORMS.md) · [参考矩阵](docs/roadmap/phase7/REFERENCES.md) | [操作手册](docs/specifications/WEB.md#使用工作台) · [验收计划](docs/roadmap/phase7/ACCEPTANCE.md) · [实测](docs/acceptance/WEB.md) |

**基础验证**　[设计](docs/acceptance/N00.md) · [协议](docs/acceptance/N01.md) · [工具链](docs/acceptance/N02.md) · [协议实现](docs/acceptance/N03.md) · [隔离设计](docs/acceptance/N05.md) · [隔离契约](docs/acceptance/N06.md) · [阶段优化](docs/roadmap/PHASE1-6-OPTIMIZATION.md)

**扩展与隔离**　[协议样例](docs/protocols/IMPLEMENTATION.md) · [跨协议场景](docs/protocols/SCENARIOS.md) · [接入用例](tests/integration/extension.test.ts) · [执行接口](docs/specifications/FOUNDATION_API.md) · [真实隔离联调](docs/specifications/ISOLATED_RUNTIME.md) · [容器环境](docs/development/CONTAINER.md) · [上线专项](docs/development/SANDBOX_BASELINE.md)

维护者已有对应的参考副本时，可用 `node scripts/check-n00.mjs --legacy ../OmniOperator` 和 `node scripts/check-n05.mjs --references xuexi` 只读核对历史引用。普通开发无需准备这些副本。

</details>

## 许可证

OmniOperatorCode 采用 [MIT License](LICENSE)。允许使用、修改、分发和商用，请保留原版权及许可声明。第三方依赖沿用各自的许可证。
