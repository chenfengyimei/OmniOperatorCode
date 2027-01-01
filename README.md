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

**OmniOperatorCode 把一个 Super Agent 变成可以真正完成工程任务的本机工作台。** 用户只需要说明目标，Main 会理解需求、规划工作、派遣 Worker、协调模块、运行检查并把结果汇总回来。Worker 是可以长期复用的完整开发会话，能够在授权范围内读取和搜索代码、编辑多个文件、创建目录、执行终端命令、运行测试并持续修复。需要临时探索或分析时，Worker 还可以调用一次性的 Subagent。

工作台运行在用户自己的电脑上。Web 工作台和桌面 App 使用同一套界面、会话、权限、工具链和工作区数据。用户可以看见 Main 如何调度、Worker 做了什么、哪些文件发生变化、检查是否通过，以及最终结果是否已经写回项目。

![当前工作台展示 Main 汇总前端、后端和可视化三个 Worker 的回报](docs/showcase/images/latest/project-summary.png)

*下面的截图来自当前工作台的可重复浏览器演示，使用本地回环模型、合成执行器和临时项目。它们展示真实界面和状态流转，不代表真实第三方账号回调或发行签名状态。*

## 它能做什么

### 让一个 Super 负责完整项目

你可以直接提出一个跨前端、后端、数据库、测试和可视化的大目标。Main 会按模块安排多个 Worker，每个 Worker 负责一个完整的模块任务，而不是被限制在单个文件。模块之间有接口依赖时，Main 会统一转发信息、安排顺序、处理冲突并在全部完成后总结。

### 让开发过程清楚可追踪

主会话只显示 Main 自己的调度、协调和汇总。Worker 会话显示该 Worker 的读取、搜索、编辑、终端命令、测试和 Subagent 结果。工具调用可以展开查看，回复支持 Markdown、文件链接、网页链接和图片。变更视图会显示文件列表、增加和删除的行数，以及逐文件差异。

### 让长任务可以继续

任务、消息、Worker 分配、工具调用、检查结果和写回记录都会保存。模型连接中断、Worker 暂停、电脑重启或某个模块失败后，可以从原来的记录继续。已经完成的模块可以先写入工作目录，失败模块会保留续接位置。写入效果不明确时，系统会保留证据并等待核查，不会擅自重复写入。

### 让项目可以连接外部世界

GitHub Issue、Pull Request、Gitee、飞书、QQ、自建网站和自定义 Webhook 都可以作为外部事件接入。事件可以被多个 Super 或 Worker 订阅，即使触发时没有订阅会话，历史也会保留下来，之后仍然可以查询和处理。

## 最新工作台截图

<p align="center">
  <img src="docs/showcase/images/latest/project-summary.png" alt="Super 会话显示三个模块 Worker 的汇总和已保存文件" width="48%">
  <img src="docs/showcase/images/latest/worker-handoff.png" alt="Main 派遣前端、后端和可视化 Worker 并展示批次续接" width="48%">
</p>
<p align="center">
  <img src="docs/showcase/images/latest/worker-history.png" alt="主会话追问 Worker 工具记录并确认完整执行历史" width="48%">
  <img src="docs/showcase/images/latest/commerce-overview.png" alt="订单运营控制中心展示 KPI、趋势、渠道和实时协作流" width="48%">
</p>
<p align="center">
  <img src="docs/showcase/images/latest/commerce-orchestration.png" alt="订单平台展示 Main、三个 Worker 和写回交付回执" width="48%">
  <img src="docs/showcase/images/latest/external-events.png" alt="外部委托事件的信息源与社区事件记录界面" width="48%">
</p>
<p align="center">
  <img src="docs/showcase/images/latest/event-inbox.png" alt="外部委托事件收件箱显示来源、内容和投递状态" width="48%">
</p>

这些画面展示了三模块并行开发、Worker 复用、Main 追问、完整运营控制台和外部事件管理。可以在 [订单平台完整演示](docs/showcase/README.md) 中查看从空目录到多模块写回，再到丰富产品页面的全过程。

说明：`project-summary`、`worker-handoff`、`worker-history`、`external-events` 和 `event-inbox` 是当前工作台浏览器回归生成的真实界面截图。`commerce-overview` 和 `commerce-orchestration` 来自仓库内的 [OmniCommerce 展示页面](docs/showcase/commerce-control-center.html)，使用演示数据，用来展示多模块开发完成后可以交付的产品界面形态。它们不是外部项目，也不冒充一次真实供应商会话的模型生成结果。

## 三种工作模式

| 模式 | 适合场景 | 会做什么 |
| --- | --- | --- |
| **Super** | 大型项目、跨模块任务和需要统一协调的工作 | Main 规划和派工，Worker 开发，Main 接收回报并向用户总结 |
| **Work** | 直接让一个开发会话完成任务 | Worker 读取、编辑、运行命令和测试，消息可以排队、调整顺序或引导当前任务 |
| **Chat** | 讨论方案、解释代码和整理需求 | 只进行对话，不修改项目，不调用开发工具 |

新会话默认使用 Super。Super 正在调度时仍可以继续发送消息，Main 会异步处理沟通。发送给 Work 或 Worker 的消息默认进入队列，也可以选择引导当前任务。复杂任务优先复用已经了解该模块的 Worker。

## 一次完整任务如何完成

1. 在工作台选择项目并新建 Super 会话
2. 用自然语言描述目标、范围和验收要求
3. Main 识别模块并派遣一个或多个 Worker
4. Worker 读取项目、修改文件、运行命令和测试
5. Main 汇总 Worker 的回报，协调需要继续处理的模块
6. 查看工具链、变更统计和逐文件差异
7. 检查通过后，结果写回当前工作目录
8. 继续追问、调整方向，或把后续任务交给原 Worker

用户只需要在授权、方向、冲突或确实需要决策的地方介入。普通的读取、检查、重试、记录和结果整理会在系统内部完成。

## 一个大型项目示例

本项目用一个订单平台演示跨模块协作。用户从空目录提出下面的目标。

> 从空目录开发一个订单平台。前端显示订单总数，后端提供 `GET /orders`，可视化模块用柱状图展示数量。先展示本周 12 单，再跨模块更新为本月 76 单，保留测试并核对接口、页面和图表一致。

Main 把任务交给三个完整 Worker。前端 Worker 负责页面和样式，后端 Worker 负责接口，可视化 Worker 负责 SVG 图表。第一批创建项目骨架并检查，第二批复用原来的 Worker，把三个模块一起更新到 76，最后生成包含 KPI、趋势、渠道、协作流和 Agent 编排的运营控制台。主会话还能查询 Worker 的完整工具记录。

| 模块 | 负责内容 | 最终结果 |
| --- | --- | --- |
| `frontend` | 页面、样式、运营卡片和浏览器预览 | 生成完整订单运营控制台 |
| `backend` | `GET /orders` JSON 接口 | 返回 `{ count: 76 }` |
| `visualization` | 趋势图、渠道图和数量标签 | 图表与 76 单接口数据一致 |

查看 [订单平台完整派工、续接和回报](docs/showcase/README.md)，或直接打开 [订单运营控制中心演示](docs/showcase/commerce-control-center.html)。

## 快速开始

### 直接安装桌面 App

从 [GitHub Releases v1.0.2](https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.2) 下载对应平台的安装包，并先核对 `SHA256SUMS.txt`。

| 平台 | 安装包 |
| --- | --- |
| macOS Apple Silicon | `OmniOperatorCode-1.0.2-darwin-arm64.dmg` |
| Windows x64 | `OmniOperatorCode-1.0.2-win32-x64.exe` |
| Linux x64 | `OmniOperatorCode-1.0.2-linux-x64.AppImage` |

Windows 安装器提供标准安装向导、自定义路径、开始菜单和桌面快捷方式。macOS 把 App 拖到「应用程序」后即可从启动台、聚焦或访达打开。Linux 使用 AppImage。第一次启动会自动创建默认工作区，不会突然要求选择目录，也不会弹出终端窗口。

Windows 默认使用系统 PowerShell 和随包运行环境，常规 JavaScript、TypeScript 任务不需要 WSL2。WSL2、Bash 或其他终端可以在设置中按需启用。桌面 App 使用本机网关作为子进程，关闭窗口不会留下用户需要管理的终端。

当前公开工件使用本机候选构建和清单签名，Apple 公证、Windows Authenticode 和发行级 Linux 签名仍需在对应平台完成。安装和使用方式不受影响。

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

1. 打开工作台，确认项目目录和模型连接
2. 新建会话，默认模式是 Super
3. 发送「创建一个自包含的个人主页，标题是春日书架，列出三本书」
4. 在权限卡中核对文件范围并选择「允许并保存」
5. 打开 Worker 会话、工具链和变更视图，确认文件和检查结果

如果暂时没有可用的开发环境，可以先使用 Chat 讨论方案。工程任务需要合格的隔离执行环境，环境准备完成后再继续写入。

## 工作台交互

### 会话列表

左侧显示项目和会话。Super 会话可以展开查看其 Worker，Worker 仍然是独立会话。每个会话支持新建、置顶、重命名、复制 Session ID、分叉、归档、恢复、排序和合并 Super 会话。用户拖动列表只改变显示顺序，不改变会话之间的调度关系。

### 主会话和 Worker 会话

主会话的工具链只显示 Main 自己的调度、查询、派工和总结。Worker 会话显示自己的文件操作、终端命令、测试、Subagent 和回复。Main 可以继续和用户沟通，也可以把补充要求发给正在工作的 Worker。

### 变更和反馈

消息下方会显示本轮修改了多少文件、增加和删除了多少行。打开变更视图可以按文件查看差异、添加批量代码反馈并继续交给 Worker。所有写回都会经过权限、范围、版本、检查和交付回执。

### 工作台总览

工作台集中展示项目总览、并行任务、活动状态、Worker 分工、流程和成果。它用于快速判断哪些模块已经完成、哪些模块仍在运行，以及什么时候需要用户介入。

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

每个信息源都可以设置多个订阅会话。事件页面会显示来源、触发时间、完整内容、处理状态和投递到哪些会话。Super 和 Worker 都能读取历史事件、创建或修改信息源、暂停订阅和安排后续处理。

详见[外部渠道指南](docs/wiki/Webhooks.md)。

## 插件和扩展

项目的模型、工具、外部渠道、桌面能力和插件都通过统一接口接入。用户可以安装受控插件，也可以让 Agent 根据需求生成插件。插件使用清单、权限声明、版本和签名，安装前会进行检查，运行中可以暂停、撤销、回滚或卸载。

- [扩展与插件市场](docs/wiki/Extensions.md)
- [SDK 指南](docs/wiki/SDK.md)
- [本机 API](docs/wiki/API.md)

## 权限、隐私和安全

- 工作台和项目服务优先运行在本机
- 远端模型只会收到获准发送的消息、文件内容和上下文
- 完全权限仍然受到项目授信、路径、隔离和协议门禁保护
- 文件冲突、权限变化、检查失败和写入结果不明时会暂停保存并保留证据
- Git 提交、远端推送和发布不会在没有明确授权的情况下自动执行
- 密钥和私有项目内容不会写入 README、截图或测试记录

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
