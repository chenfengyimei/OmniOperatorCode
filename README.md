<h1 align="center">OmniOperatorCode</h1>

<p align="center"><strong>本机优先的 Super Agent 多智能体编程工作台</strong></p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-2563eb"></a>
  <a href="package.json"><img alt="Node.js 24.16.0" src="https://img.shields.io/badge/Node.js-24.16.0-38833d"></a>
  <a href="docs/wiki/Getting-Started.md"><img alt="Platforms: Windows, macOS, Linux" src="https://img.shields.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-0078D6"></a>
  <a href="docs/wiki/Architecture.md"><img alt="Architecture: OWA + ARCS" src="https://img.shields.io/badge/architecture-OWA%20%2B%20ARCS-8250df"></a>
  <a href="https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.2"><img alt="Release: v1.0.2" src="https://img.shields.io/badge/release-v1.0.2-brightgreen"></a>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#它能做什么">它能做什么</a> ·
  <a href="#三种工作模式">工作模式</a> ·
  <a href="#外部委托事件">外部事件</a> ·
  <a href="docs/wiki/Home.md">用户指南</a> ·
  <a href="README.en.md">English</a>
</p>

**OmniOperatorCode 是一个通用编程 Agent**。打开本地项目，用自然语言描述要做的事。你可以让它从空目录搭建项目、排查已有代码的问题、跨模块重构，或审查一次 Pull Request。Web 和桌面 App 共用同一套工作台。

在默认的 **Super** 模式下，你只需和主会话 **Main** 沟通。Main 负责拆分任务、协调接口和汇总结果。每个 **Worker** 都是可以继续对话的开发会话，能在授权范围内搜索源码、修改多个文件、运行命令和测试。需要了解细节时，点「并排查看」就能同时看到各自的工具调用和代码差异。

![OmniOperatorCode 深色工作台，主会话汇总任务，右侧两个 Worker 分别展开文件筛选和高亮的代码差异](docs/showcase/images/latest/super-worker-split.png)

*图中是 OmniOperatorCode 的实际工作台。演示中的模型回复和代码补丁由脚本预设，隔离执行由测试程序模拟。两轮修改都通过工作台写入了临时项目。[查看完整过程和截图来源](docs/showcase/README.md)*

## 它能做什么

### 在一个会话里协调多个模块

例如，代码搜索能找到文件，却只高亮路径中的第一处匹配。你可以在 Super 里一次说清筛选和显示的要求。

> 修复代码搜索。跨模块修改 filter.js 和 highlight.js，忽略大小写和首尾空格，空查询不返回结果。高亮全部匹配，保留原文。

上图中，Main 将文件筛选和匹配高亮分别交给两个 Worker。搜索 `main` 时，路径 `src/Main/main.js` 的两处匹配都会标出，显示为 `src/[Main]/[main].js`。主会话列出改动文件、增删行数和检查状态。

### 展开工具调用，追到具体代码

主会话记录派工、查询和回报。点开某个 Worker，可以看到它收到的要求、读过的文件、具体修改，以及临时子代理 **Subagent** 返回的调查结果。下图里，子代理找到了空查询会匹配全部路径的原因，展开「编辑文件」就能看到修复位置。

![Worker 会话展开 filter.js 的读写记录、代码补丁和子代理调查结果](docs/showcase/images/latest/worker-tool-trace.png)

### 给多处代码加批注，让原 Worker 继续改

点回复下方的「查看变更」，开启「批量反馈」，在不同文件的行号旁添加批注，再点「加入消息」。每条意见都带着文件、行号和负责的 Worker，无需复制代码或重述背景。

![工作台左侧保留 Super 对话，右侧显示两个文件的差异和批量反馈编辑区](docs/showcase/images/latest/code-review-feedback.png)

第二轮中，原来的两个 Worker 为两个函数加上可选参数 `matchCase`，默认行为保持不变。打开区分大小写后，搜索同样的 `main` 只会标出小写部分，结果是 `src/Main/[main].js`。两轮会话中的 Worker ID 一致。

[查看两条批注如何一起发送](docs/showcase/images/latest/feedback-compose.png) · [查看原 Worker 的第二轮修改](docs/showcase/images/latest/review-result.png)

## 三种工作模式

| 模式 | 适合场景 | 会做什么 |
| --- | --- | --- |
| **Super** | 大型项目、跨模块任务和需要统一协调的工作 | Main 规划和派工，Worker 开发，Main 接收回报并向用户总结 |
| **Work** | 直接让一个开发会话完成任务 | Worker 读取、编辑、运行命令和测试，消息可以排队、调整顺序或引导当前任务 |
| **Chat** | 讨论方案、解释代码和整理需求 | 只进行对话，不修改项目，不调用开发工具 |

新会话默认使用 Super。Super 正在调度时仍可以继续发送消息，Main 会异步处理沟通。发送给 Work 或 Worker 的消息默认进入队列，也可以选择引导当前任务。复杂任务优先复用已经了解该模块的 Worker。

## 在你的项目里试试

| 目标 | 可以这样发给 Super |
| --- | --- |
| 从空目录开发 | 创建一个本地代码检索工具，分别实现文件索引、查询接口和搜索界面。约定返回格式，补充空目录和中文路径的测试，最后告诉我如何启动。 |
| 排查回归 | 复现切换分支后索引仍显示旧结果的问题。先找出缓存在哪里失效，再修复并运行相关测试。告诉我哪些用例从失败变成通过。 |
| 跨模块重构 | 把搜索逻辑抽到共享模块，让命令行和网页调用同一套实现。保留原来的参数格式，列出受影响的调用点。 |
| 任务中途调整 | 保持接口不变。让原来负责索引的 Worker 加上增量更新，其他模块继续当前工作。 |
| 了解进度 | 哪些 Worker 已经回报？哪些检查还没有结果？只告诉我需要做决定的地方。 |

## 快速开始

### 直接安装桌面 App

从 [GitHub Releases v1.0.2](https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.2) 下载对应平台的安装包，并先核对 `SHA256SUMS.txt`。

| 平台 | 安装包 |
| --- | --- |
| macOS Apple Silicon | `OmniOperatorCode-1.0.2-darwin-arm64.dmg` |
| Windows x64 | `OmniOperatorCode-1.0.2-win32-x64.exe` |
| Linux x64 | `OmniOperatorCode-1.0.2-linux-x64.AppImage` |

Windows 安装器提供标准安装向导、自定义路径、开始菜单和桌面快捷方式。macOS 把 App 拖到「应用程序」后即可从启动台、聚焦或访达打开。Linux 使用 AppImage。第一次启动会自动创建默认工作区，不会突然要求选择目录，也不会弹出终端窗口。

Windows 默认使用系统 PowerShell 和随包运行环境，常规 JavaScript、TypeScript 任务不需要 WSL2。需要 Linux 命令时，可在「设置 → 构建环境」选择已配对的「WSL2 · Bash」。桌面 App 使用本机网关作为子进程，关闭窗口不会留下用户需要管理的终端。

v1.0.2 使用本机候选签名校验清单，尚无 Apple 公证、Windows Authenticode 或发行级 Linux 签名。操作系统可能会提示无法验证发布者。

### 从源码启动

源码启动需要 Git、[Node.js 24.16.0](.node-version) 和 [pnpm 11.25.0](package.json)。

```sh
git clone https://github.com/chenfengyimei/OmniOperatorCode.git
cd OmniOperatorCode
pnpm install --frozen-lockfile --ignore-scripts
mkdir ../omni-demo
pnpm start --project ../omni-demo
```

也可以从 [Gitee](https://gitee.com/chenfengloveyuri/OmniOperatorCode) 克隆。源码启动适合开发和诊断，桌面 App 用户不需要安装 Node 或 pnpm。

### 第一次任务

1. 使用默认工作区，或选择「打开项目」并确认目录。
2. 在输入区点「连接模型」，选择供应商并填写模型信息。本机模型服务需要先启动，远端模型可能按用量收费。
3. 新建 Super 会话。如果项目已有代码，指定一个入口文件，例如「只读分析 src/main.js，说明从哪里开始调试」。空目录可以试试「创建一个自包含的代码搜索页面，支持按文件名筛选，并标出匹配位置」。
4. 默认审批模式下，核对文件范围。只读分析可选「仅批准本次」，需要写入时选「允许并保存」。
5. 在回复里查看检查结果和保存状态。需要追问时，继续在原会话里发消息即可。

工程写入需要可用的隔离环境。尚未就绪时，可以用 Chat 讨论设计，或按[首次运行指南](docs/wiki/Getting-Started.md)检查配置。

## 工作台交互

### 管理多个会话和长任务

在左侧展开 Super 会话就能找到它的 Worker。拖动会话可以整理列表，调度关系保持不变。可将两个 Super 会话合并为按时间排列的新会话。归档 Super 后，未重新分组的 Worker 仍可从「未分组」找到。

点「工作台」查看项目进度、分工和需要你处理的事项。切换项目时，工作台会记住已保存的标签页和分屏布局。部分模块失败时，可以保留已完成的工作，继续处理失败的部分。对写入结果有疑问时，系统会先查询原记录，避免重复修改。

### 运行命令和测试

在 Super 或 Work 的输入框中发送命令。展开 Worker 会话中的「运行终端命令」，可以核对具体命令和退出码。

| 输入 | 用途 |
| --- | --- |
| `/tools` | 查看当前环境提供的工具和版本 |
| `/run node --version` | 确认执行环境的 Node.js 版本 |
| `/run node --test` | 运行 Node.js 测试，查看实际发现的用例数 |
| `/test` | 运行项目已配置的固定检查 |

命令在独立的临时副本中运行。要保留改动，请把修改目标交给 Worker，检查通过并获准后由工作台保存到项目。参见[工具与终端指南](docs/specifications/AGENT_TOOLS.md)。

## 模型、上下文和预算

- 可以在会话中选择供应商、模型和推理强度。供应商提供的档位优先使用，模型没有档位时使用通用档位
- 上下文支持四档滑条，也可以在设置中填写精确 Token。设置为 `0` 表示跟随会话滑条，`55.5k` 表示 55,500 Token
- 预算中心的项目 Token 和费用上限默认都是 `0`，代表不限。需要控制成本的用户可以单独设置上限
- Main 默认最多同时调度 5 个 Worker，每个 Worker 默认最多并发 5 个 Subagent。复杂任务可以由 Main 在工作台申请临时提升并发
- 当前工程路径支持最多 65,536 个文件、单文件 256 MiB、候选总量 2 GiB。实际任务还会受到模型上下文、权限、隔离环境、内存、磁盘和供应商限制

## 外部委托事件

外部委托事件是工作台接收外部信息的统一入口。它可以接收社区协作、聊天消息、网站留言、定时报告和自定义 Webhook。

| 类型 | 可以接收什么 |
| --- | --- |
| GitHub、Gitee | Issue、Pull Request、评论、状态变化和仓库事件 |
| 飞书、QQ 等聊天渠道 | 消息、回复和需要处理的会话内容 |
| 网站和自定义 Webhook | 用户留言、业务通知、自定义 JSON 或文本事件 |
| Agent 日报 | 由 Worker 定时查询并把结果作为事件送回工作台 |

在 Super 输入 `/events 列出最近的外部事件和订阅会话`，或打开「外部委托事件 → 接收记录」。下图中，一条「登录后页面没有刷新」的反馈进入日报 Worker，汇总结果再送到订阅的 Super。点击会话名可以继续排查。

![外部委托事件的接收记录，显示网站反馈、Worker 日报和各会话的投递状态](docs/showcase/images/latest/external-event-inbox.png)

同一个信息源可由多个会话订阅。无人订阅时，接收记录仍会保留，之后新增的订阅只接收新事件。真实平台需要配置回调地址和签名密钥。收到 PR 后，可以选择审查、运行隔离测试或生成合并建议，接收通知本身不会触发远端合并。

[查看信息源和订阅界面](docs/showcase/images/latest/external-event-sources.png) · [外部渠道指南](docs/wiki/Webhooks.md)

## 插件和扩展

你可以用 SDK 接入模型、工具和外部渠道，也可以让 Worker 协助编写插件和权限清单。仓库提供本地插件目录、签名校验和安装检查。公共插件市场尚未开放。

- [扩展与插件市场](docs/wiki/Extensions.md)
- [SDK 指南](docs/wiki/SDK.md)
- [本机 API](docs/wiki/API.md)

## 权限、隐私和安全

- 工作台和项目服务优先运行在本机
- 远端模型只会收到获准发送的消息、文件内容和上下文
- 完全权限仍然受到项目授信、路径、隔离和协议门禁保护
- 文件冲突、权限变化、检查失败和写入结果不明时会暂停保存并保留证据
- Git 提交、远端推送和发布不会在没有明确授权的情况下自动执行
- 分享截图、日志和测试记录前，请隐去密钥、私有路径和项目内容

## 帮助和深入使用

- [用户指南](docs/wiki/User-Guide.md)
- [安装与首次启动](docs/wiki/Getting-Started.md)
- [设置说明](docs/wiki/Settings.md)
- [故障排查](docs/wiki/Troubleshooting.md)
- [工作台操作手册](docs/specifications/WEB.md)
- [产品架构概览](docs/wiki/Architecture.md)

欢迎通过 [GitHub Issues](https://github.com/chenfengyimei/OmniOperatorCode/issues) 报告问题。反馈界面或执行问题时，请写明操作系统、启动方式、会话模式、复现步骤和预期结果，并遮盖密钥、私有路径和项目内容。

## 许可证

OmniOperatorCode 采用 [MIT License](LICENSE)。你可以使用、修改、分发和商用本项目，但请保留版权和许可声明。第三方依赖沿用各自的许可证。
