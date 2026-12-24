<h1 align="center">OmniOperatorCode</h1>

<p align="center"><strong>本机运行的多智能体 AI 编程工作台</strong></p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-2563eb"></a>
  <a href="package.json"><img alt="Node.js 24.16.0" src="https://img.shields.io/badge/Node.js-24.16.0-38833d"></a>
  <a href="docs/roadmap/phase7/PLATFORMS.md"><img alt="Target platforms: Windows, macOS, Linux" src="https://img.shields.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-0078D6"></a>
  <a href="docs/architecture/OWA.md"><img alt="Architecture: OWA + ARCS" src="https://img.shields.io/badge/architecture-OWA%20%2B%20ARCS-8250df"></a>
  <a href="docs/roadmap/PHASE7.md"><img alt="Status: Preview" src="https://img.shields.io/badge/status-Preview-d97706"></a>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/showcase/README.md">示例</a> ·
  <a href="docs/specifications/WEB.md">使用手册</a> ·
  <a href="#参与开发">参与开发</a> ·
  <a href="README.en.md">English</a>
</p>

把需求交给 **Super**，主会话负责拆分任务和汇总结果。打开任意一个 **Worker** 的会话，就能看到它读了什么、改了哪几行、做了哪些检查，也可以直接追问。

![湾岸单车项目的工作台，左侧为 Super 的两次派工和汇总，右侧为库存 Worker 的代码差异和子代理回报](docs/showcase/images/workbench.png)

*本机工作台截图。示例使用预设模型回复和模拟执行器，两个文件实际保存到了临时项目。*

## 一次开发是怎样完成的

> 给湾岸单车做早高峰调度。跨模块修改 balance.js 和 routes.js。少于 4 辆的站补到 6 辆，调出站至少留 8 辆。先补缺车最多的站，就近调车，车不够时列出缺口。

**Super** 把库存规则和路线分配交给两名 Worker，并在原会话汇总两份回报。点「查看 Worker 会话」，可以追问“恰好 4 辆要补车吗？”点「查看变更」，可以直接核对边界条件和两个文件的补丁。

把保存的两个函数放进八站点演示页后，车源充足时可分 4 趟调动 12 辆车。切到「车源不足」，就能看到还有哪两个站点各缺 3 辆。

[按步骤看派工、回复和代码差异](docs/showcase/README.md) · [打开演示文件](docs/showcase/baycycle.html)（下载后用浏览器打开，无需安装或密钥）

![湾岸单车离线示例，地图展示八个站点，右侧清单按顺序列出四趟调度](docs/showcase/images/baycycle.png)

## 快速开始

当前提供**源码开发预览**。准备 Git、[Node.js 24.16.0](.node-version) 和 [pnpm 11.25.0](package.json)。以下命令会在仓库旁边创建一个空目录，方便第一次试用。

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
- **延续任务**　同一个任务优先复用之前的 Worker。复杂调查可以交给[临时子代理](docs/specifications/WEB.md#worker-复用和临时子代理)，子代理只向 Worker 回报，不能编辑文件或继续派工。
- **控制开销**　[预算中心](docs/specifications/WEB.md#预算中心)管理并发、请求、Token 和费用。默认最多同时派出 5 个 Worker，每个 Worker 最多同时运行 5 个子代理。临时提额由用户决定。
- **调整会话**　模型及推理强度可分别选择。上下文滑条有四档，设置中填 `0` 跟随滑条，填 `55.5k` 使用 55,500 Token。[上下文说明](docs/specifications/WEB.md#草稿和上下文)

## 权限与当前边界

- 工作台和项目服务运行在本机。使用远端模型会把获准的消息、文件内容或历史上下文发给所选供应商，可能产生费用。本机模型服务也可能转发数据。请核对发送范围，不要在对话中粘贴密钥。
- 想先读代码，可以在 Super 或 Work 中输入 `只读分析 a.js、b.js 比较行为`。这会把选中文件发给模型，不运行项目程序。[只读分析和发送范围](docs/specifications/WEB.md#发送前核对范围和只读分析)
- [从空目录开始](docs/specifications/WEB.md#从空目录开始)时，首轮只创建一个小于 3,600 字节的自包含文件。自动配置下，多文件开发支持点名 2 至 8 个已收录且可用同类检查的 JS/TS、Python 或 C/C++ 源文件。固定检查的覆盖范围有限，实际业务行为仍需单独验证。
- 遇到文件冲突、权限变化或写入结果不明时，工作台会暂停保存。先核对原操作，避免重复发送。请勿分享一次性入口或转发本机端口。[授权与重连](docs/specifications/WEB.md#授权与撤销) · [构建环境](docs/specifications/WEB.md#会话模式与构建环境) · [平台验证进度](docs/acceptance/WEB.md)

## 代码导览

项目使用 TypeScript 和 pnpm 工作区。微内核管理权限、任务与恢复，模型适配、调度、编程能力和界面通过各自的公开接口接入。

| 从哪里读 | 负责什么 | 深入了解 |
| --- | --- | --- |
| `interfaces/`、`services/` | React 工作台、终端、SDK、本机网关和后台服务 | [工作台架构](docs/roadmap/phase7/ARCHITECTURE.md) · [浏览器协议](docs/roadmap/phase7/CONTRACTS.md) |
| `product/` | 会话、项目、审批、变更与交付 | [产品架构](docs/architecture/PRODUCT.md) · [产品协议](docs/protocols/product/README.md) |
| `owa/`、`arcs/`、`domains/` | 任务编排、协作和领域规则 | [OWA 调度](docs/architecture/OWA.md) · [ARCS 协作](docs/architecture/ARCS.md) |
| `runtime/`、`models/`、`coding/`、`extensions/` | 模型接入、上下文、工具调用与编程扩展 | [运行时](docs/architecture/RUNTIME.md) · [工程能力](docs/architecture/ENGINEERING.md) |
| `sandbox/`、`infrastructure/` | 工作区、执行环境、存储和平台适配 | [执行架构](docs/architecture/EXECUTION.md) · [隔离模型](docs/architecture/ISOLATION.md) |
| `kernel/`、`protocols/` | 微内核职责与基础协议 | [内核边界](docs/specifications/MICROKERNEL.md) · [协议目录](docs/protocols/README.md) |
| `testing/`、`tests/`、`scripts/` | 测试装配、集成场景和本地检查 | [工程规范](docs/development/ENGINEERING.md) · [工具链](docs/development/TOOLCHAIN.md) |

## 参与开发

欢迎通过 [Issues](https://github.com/chenfengyimei/OmniOperatorCode/issues) 报告问题，或提交带有复现步骤和验证结果的 Pull Request。反馈界面问题时请写明操作系统、启动方式、会话模式和预期结果，并遮盖密钥、私有路径和项目内容。

| 本地命令 | 用途 |
| --- | --- |
| `pnpm run check:docs` | 检查首页链接和基础设计文档 |
| `pnpm run test:web` | 构建网页并运行工作台测试 |
| `pnpm run web:build` 后运行 `pnpm run test:web-main` | 用本机模拟服务验证 Super 与 Worker。需要 Playwright 对应的 Chromium |
| `pnpm run verify` | 运行仓库的综合检查，不调用收费模型 |

开始修改前请阅读 [AGENTS.md](AGENTS.md)、[系统分层与依赖规则](docs/architecture/DEPENDENCIES.md) 和 [安全模型](docs/architecture/SECURITY.md)。日常检查在本地执行，[跨平台 CI](https://github.com/chenfengyimei/OmniOperatorCode/actions/workflows/ci.yml) 按需手动启动。

[当前路线图](docs/roadmap/PHASE7.md) · [架构决定](docs/decisions/README.md) · [已知风险](docs/risks/REGISTER.md) · [六阶段架构评审](docs/reviews/README.md)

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
