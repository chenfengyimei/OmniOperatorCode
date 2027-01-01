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

**OmniOperatorCode 是一个通用编程 Agent**。打开本地项目，用自然语言描述目标。它可以从空目录搭建前后端和可视化项目，也可以在已有仓库里跨模块排查、重构、测试和持续迭代。Web 工作台和桌面 App 共用同一套会话、权限、工具链和项目记录。

默认的 **Super** 模式里，你只需要和主会话 **Main** 沟通。Main 负责理解目标、拆分模块、协调接口、复用 Worker，并把经过验证的结果汇总给你。每个 **Worker** 都是可以继续对话的开发会话，能在授权范围内读取和修改多个文件、运行终端命令、执行测试，也可以使用临时 **Subagent** 做探索和分析。

## 一个完整长程任务的结果

这组截图记录了一次从空目录开发 **CodePulse** 的离线演示。Main 把依赖地图交给前端、后端和可视化三个 Worker。用户随后提出影响分析需求，并在代码差异里留下两条反馈。原 Worker 接着修改，修复失败的测试，交付可运行的成品。演示用本地脚本提供模型回复和补丁，使用测试执行器。工作台、会话和文件写回均走项目实际流程。

![OmniOperatorCode 的 Main 将 CodePulse 拆分给三个 Worker](docs/showcase/images/latest/codepulse-dispatch.png)

演示项目实际写入了独立临时目录，包含页面、Node.js 服务、SVG 图形和 13 个自动化测试。最终的 CodePulse 页面扫描 OmniOperatorCode 的 81 个包和 240 条依赖关系，既有全景依赖图，也能按包展开多层影响路径。完整时间线、工具记录和边界说明见[长程项目演示](docs/showcase/README.md)。

### 多 Worker 并行开发和续接

Main 可以把一个大型目标交给多个模块 Worker。Worker 的身份和会话会被保留，下一轮继续开发时可以直接复用原负责人。某个模块暂时失败时，已完成部分先保留，原 Worker 在同一任务上继续处理。

![三个 Worker 并排编辑 CodePulse 的后端、前端和可视化模块](docs/showcase/images/latest/codepulse-workers.png)

### 工具调用、测试和失败恢复都可追溯

每个 Worker 的读取、编辑、终端命令和测试都有展开记录。下面的画面展示了一次测试失败、重新读取和再次运行，最终以退出码 0 结束。用户可以核对命令、退出码、修改文件和验证结论，再决定是否保存。

![CodePulse Worker 的终端和测试记录，包含失败后重试并通过](docs/showcase/images/latest/codepulse-tests.png)

### Agent 产出的成品可以直接验收

CodePulse 的成品页面来自同一轮开发。左侧按目录浏览模块，中心显示 SVG 依赖图，右侧显示包的直接依赖和引用者。切换到影响分析后，图上按层展开反向依赖，循环和共享下游经过测试处理。

![由 OmniOperatorCode 产出的 CodePulse 全景依赖地图](docs/showcase/images/latest/codepulse-dependency-map.png)

![由 OmniOperatorCode 产出的 CodePulse 影响路径图](docs/showcase/images/latest/codepulse-impact-map.png)

## 它能做什么

- 从空目录开发可以启动的前端、后端、CLI 或可视化项目
- 让 Main 统一协调多个 Worker，按模块分工并在后续轮次复用原会话
- 读取、编辑和新建多个文件，查看差异、批量反馈和完整工具轨迹
- 运行 Shell、PowerShell、Node.js、Python、项目脚本和自动化测试
- 在失败、断线或结果不确定时保留证据，继续原任务或恢复原请求
- 处理外部委托事件，让 GitHub、Gitee、网站 Webhook、聊天渠道和 Agent 日报进入订阅会话
- 通过 SDK 和插件接口扩展模型、工具、渠道和工作台能力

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
| 从空目录开发 | 从空目录开发一个依赖分析工具，分别实现模块导航、Node.js 扫描接口和 SVG 依赖图。补充环引用、空目录和中文路径测试，最后告诉我如何启动。 |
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
3. 新建 Super 会话。如果项目已有代码，指定一个入口文件，例如「只读分析 src/main.js，说明从哪里开始调试」。空目录可以试试「开发一个依赖分析工具，包含前端、Node.js 后端、SVG 图和自动化测试」。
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
