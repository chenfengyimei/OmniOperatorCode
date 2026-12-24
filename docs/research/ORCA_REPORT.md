# Orca 项目研究报告

## 研究范围与证据

| 项目 | 结果 |
| --- | --- |
| 上游项目 | [stablyai/orca](https://github.com/stablyai/orca) |
| 本地参考目录 | `xuexi/orca` |
| 研究快照 | `2216aa2b666271565736d81251f86a2df46d7fda` |
| 阅读方式 | 只读静态阅读源码、产品文档、界面资源和测试名称 |
| 运行状态 | 未安装依赖，未构建，未测试，未启动 Orca |
| 主工程影响 | 没有引入 Orca 代码、依赖、配置或凭证 |

`xuexi/` 是仓库约定的本地参考目录，已被 Git 忽略。本报告引用的路径均指向这份本地快照。由于没有启动 Orca，界面和能力结论以项目文档、组件源码、协议类型和静态资源为依据，不能替代 Orca 自身的运行验收。

## 一、项目定位与产品形态

Orca 是一个围绕代码 Agent 的桌面工作台。它把项目、Git worktree、Agent 会话、终端、编辑器、浏览器、Diff、Bot 和远程执行位置放进同一套工作区。用户的基本路径是从项目创建隔离工作树，启动一个或多个 Agent，查看实时工作，审阅差异，继续对话，最后提交或创建代码审查。

它的核心形态可以概括为以下几层。

1. **项目层** 以 Project 和 worktree 组织代码。每个任务通常有自己的分支和物理目录，多个 Agent 可以并行工作而不会直接覆盖同一份 checkout。
2. **会话层** 一个 Agent 会话对应一个 worktree 中的 Agent 进程。会话可以使用结构化 Chat UI，也可以使用原始 CLI 终端，支持在两种表面之间继续同一上下文。
3. **工作区层** 会话、终端、编辑器、浏览器、Diff 和 PR 都是 Tab。Tab 可以拖动、分组、拆分到多个 Pane，并按 worktree 记住布局。
4. **协作层** Orca 提供 Run、Task、Dispatch、Worker、Message 和 Decision Gate，支持协调 Agent 拆解任务、分派执行、回收结果和处理阻塞。
5. **外部入口层** Bot 可以从 Orca、Slack、GitHub、Linear、Jira、Webhook 或定时器接收任务，再在本机或远程主机启动 Worker。
6. **恢复层** 后台 daemon 持有 Agent 进程。关闭窗口后进程可以继续运行，重新打开时恢复 worktree、Tab、Pane、滚动内容和焦点。

## 二、架构与关键数据模型

### 2.1 Worktree 原生隔离

`docs/site/content/docs/model/worktrees.mdx` 把 worktree 定义成 Orca 的基础工作单元。每个 worktree 具有起始引用、独立分支、独立文件目录和独立 Agent Tab。任务从创建、开发、审阅、交付到归档或删除都围绕 worktree 展开。

创建动作在后台执行。用户提交创建后可以继续使用其他工作区，侧栏显示创建进度，失败时提供重试。这个交互把耗时的 Git 操作从主界面响应中分离出来，同时保留明确的进度和失败原因。

这套模型对并行代码 Agent 很有效，代价是每个任务都需要处理分支、依赖安装、合并和工作树清理。对于只需要读代码或轻量讨论的任务，独立 worktree 可能带来不必要的准备成本。

### 2.2 Agent 会话与生命周期

`docs/site/content/docs/model/agents-sessions.mdx` 定义了统一的会话状态图标。

| 状态 | 界面表现 | 含义 |
| --- | --- | --- |
| Working | 旋转图标 | Agent 正在运行 |
| Needs You | 琥珀色问号 | 等待权限或用户输入 |
| Done | 绿色勾或绿点 | 本轮完成或安静活动 |
| Failed | 红点 | 阻塞、中断或失败 |
| Idle | 灰点 | 空闲 |

状态可以出现在 Tab、worktree 行、Agent Dashboard 和子代理行中。Orca 主要通过终端 OSC 标题和 Agent hooks 识别状态，因此状态识别依赖 Agent 的配合。识别不到的普通终端没有 Agent 状态标记。

Agent 退出后出现 Restart 操作，可以用相同工作目录重新启动。启动参数、权限模式和 Agent 选择在设置中持久化。文档显示，Orca 默认给很多 Agent 施加全自动权限参数，目的是避免审批提示打断工作流。这对个人开发效率较高，但安全边界很大程度依赖 worktree、账号和 Agent 本身，不能直接作为不可信项目的隔离方案。

### 2.3 Run、Task、Dispatch、Worker 和 Message

`docs/site/content/docs/cli/orchestration.mdx` 以及 `src/main/runtime/orchestration` 的代码提供了比普通聊天更明确的协作模型。

| 对象 | 作用 |
| --- | --- |
| Run | 持久化一次协调范围和协调器收件箱，不直接放置 Worker |
| Task | 有目标、依赖和状态的工作项 |
| Dispatch | 某个 Task 的一次具体执行尝试 |
| Worker | 承担 Dispatch 的 Agent 或终端 |
| Message | 状态、派工、完成、升级、问题和心跳等持久邮件 |
| Decision Gate | 由协调器维护、需要明确决策才能继续的阻塞点 |

Task 状态包括 `pending`、`ready`、`dispatched`、`completed`、`failed` 和 `blocked`。Worker 完成消息需要同时带 `taskId` 和 `dispatchId`，这样旧 Worker 的迟到回报不会覆盖新一轮 Dispatch。源码中还把 Worker 身份、会话地址、Pane、进程代次和主机范围纳入路由与校验。

协调循环大致如下。

1. 读取协调器收件箱。
2. 处理完成回报、升级和问题。
3. 处理 Decision Gate。
4. 找到依赖已经满足的 ready Task。
5. 检查可用 Worker 和工作区。
6. 创建 Dispatch 并派发。
7. 检查任务 DAG 是否收敛，必要时等待下一条消息。

Worker 可以启动辅助 Worker，嵌套深度由设置控制，文档中的默认值是 4。结构化 Chat UI 也会把 Codex 或 Claude 的子代理显示成父会话下的可展开子行。这里的辅助 Worker 更接近受协调、可继续的执行单元，和一次性探索性质的 Subagent 需要在产品语义上区分。

Orca 对失败和未知状态保持谨慎。`worker-stop`、`worker-release`、`worker-keep-open`、`worker-retry` 和 `worker-read` 分别处理停止、释放、保留、重试和读取。沉默、超时或无法证明进程退出不会自动被当成成功或已停止，必须查看 Worker 状态后再决定下一步。

### 2.4 消息邮箱和投递语义

编排消息有 mailbox、FIFO、优先级、`replyTo` 和确认信息。文档区分了消息已保存、已送达、已读取和已处理等阶段。`check` 默认读取收件箱最旧的一封未读消息，`--peek` 只查看不消费，重复读取依靠稳定 ID 去重。

这套语义使“主会话已收到”与“Worker 已经读取并执行”不会混为一谈。它也为断线恢复、重复请求保护、迟到回报和后续追问提供了明确定位。

### 2.5 会话恢复

`docs/site/content/docs/model/session-restore.mdx` 规定每次启动都会恢复打开的 worktree、Tab、Split、终端滚动内容、焦点和后台 daemon 仍持有的 Agent 进程。正常退出、自动更新和应用崩溃通常可以热重连。主机重启、内核崩溃或 daemon 退出会终止进程，但布局和最后保存的滚动内容仍可恢复。

恢复能力主要解决用户体验问题，不能证明 Agent 进程在主机故障期间完成了什么。Orca 的编排状态和 OmniOperatorCode 的效果核查都需要把“界面恢复”与“执行结果已确认”分开。

## 三、用户界面和交互路径

### 3.1 侧栏与工作区入口

左侧 Sidebar 按 Project 分组展示 worktree。worktree 支持置顶、归档、删除、重命名、拖动排序和父子嵌套。每个 worktree 下可以展开 Agent、终端和子代理，状态图标与主工作区保持一致。

Agent Dashboard 可以把多个项目中的会话集中成 Needs You、Working、Done 和 Idle 四列，并支持搜索、项目过滤、工作区状态过滤和 PR 状态过滤。它适合观察多个并行任务，不过文档明确写着该面板目前属于实验功能，不再向新用户提供。

### 3.2 Tab、Pane 与焦点

`docs/site/content/docs/model/tabs-panes-splits.mdx` 采用统一 Tab 模型。Agent Chat、CLI 终端、编辑器、浏览器、Diff 和 PR 都可以在同一组 Tab 中打开。用户可以拖动 Tab 建立左右或上下 Split，也可以把 Tab 移到新窗口。每个 worktree 独立保存布局，切换 worktree 时完整切换其 Pane 树。

这个设计把“看 Agent 做事”“看代码”“看网页”“看差异”放在同一空间，减少在多个独立页面之间跳转的认知成本。Tab ID 可以复制，方便用户或 Agent 指向准确的终端、编辑器或浏览器实例。

### 3.3 Chat UI、CLI 和工具调用

`docs/site/content/docs/agents/native-chat.mdx` 描述了结构化聊天表面。

- 消息正文支持 Markdown、代码块、图片、PDF、文件路径和链接。
- 发送中的工具动作显示实时进度，结束后压缩成可展开的工具行。
- 工具行按用户可理解的动作名称展示，不直接暴露内部操作名。
- 长消息、思考和工具调用可以折叠，结束时由回答占据主要视觉空间。
- 代码文件、图片和网页链接可以从回复中直接打开。
- 鼠标悬停消息可以复制正文，并显示发送时间。
- Agent 的问题、审批和登录请求以卡片形式显示，回答后仍保留为收据。

Agent 工作期间的后续消息默认进入队列。用户可以拖动队列卡片重新排序、编辑、删除，或使用 Steer 将消息加入当前运行。队列在应用重启后可以恢复。运行失败时队列会暂停，用户需要选择 Resume 或重试，避免把新消息盲目发进失败的上下文。

这和用户对 OmniOperatorCode 的要求高度相似。需要保持一个重要区别，Super 的 Main 是实时协调方，不能机械套用 Worker 的等待队列。Orca 的队列语义更适合作为 Work 和 Worker 的参考，Main 应继续采用异步、可并行接收消息的调度模型。

### 3.4 状态与 Needs You

Orca 将权限、问题、登录和人工决定集中在 Needs You 入口。用户不用在每个终端里寻找阻塞提示，直接从侧栏或 Dashboard 进入待处理项。父会话在子代理等待权限时也会呈现等待状态。

这种设计能够解决“Agent 在后台停了但用户不知道”的问题。它的关键在于待处理项必须包含来源会话、目标 Worker、问题摘要、可选项和下一步动作，不能只显示一个无上下文的“待核查”。

## 四、Diff、审查与 Git 工作流

### 4.1 Diff 查看器

`docs/site/content/docs/review/diff-viewer.mdx` 提供统一的变更审阅表面。

- 聚合 staged、unstaged 和 untracked 文件。
- 支持文件树或列表视图。
- 显示两侧行号、增删行总数和分支到基准的比较关系。
- 支持图片并排、滑动和叠加比较。
- 支持 HTML 预览、冲突三方视图、暂存文件、空白字符标记和折叠未变区域。
- 可以设置长行换行，文件树宽度会记住。

### 4.2 行级反馈

`docs/site/content/docs/review/annotate-ai-diff.mdx` 允许用户在具体 Diff 行上添加 Markdown 评论，支持连续多行选择。评论固定到精确行，并在后续编辑后跟踪行移动。用户完成审阅后点击 Send to agent，所有未解决评论会作为一批带行锚点的反馈发送给指定 Agent。

批量反馈避免 Agent 在用户的多条意见之间来回切换。它也比只发送一个“请修改”更容易让 Worker 知道具体文件、行和原因。

### 4.3 提交、推送和 PR

`docs/site/content/docs/review/commit-push.mdx` 把 Source Control、Commit、Push、Pull、Sync、Graph 和 Create PR 组织成连续工作流。失败的提交会显示 hook 输出，并可用 Fix with AI 将失败信息、提交信息和 staged 文件发送给 Agent。强制推送是独立的 Force push with lease 操作，不作为普通 Push 的隐式回退。

变更文件标题会同时显示分支、比较基准、总增删行数和可选的 Source、Tests、Generated 分解。用户可以从文件菜单复制路径，从 Graph 进入提交、分支、标签和变更文件。

## 五、Bot、自动化和远程能力

### 5.1 Bot

Bot 有名称、目的、记忆、连接器和自动化，自己的目录保存 `SOUL.md`、`MEMORY.md` 等 Markdown 文件。代码任务会交给独立 Worker worktree，结果以分支和 PR 回到 Bot。

Bot 可以通过 Orca Chat、Slack、GitHub、Linear、Jira、Webhook 或定时器接收任务。`Who can ask` 控制谁能发起或引导 Bot，Needs You 统一呈现权限、登录和人工决定。Bot 还提供 Waiting、In Progress、Planned 和 Closed 等任务状态。

### 5.2 自动化

`docs/site/content/docs/cli/automations.mdx` 支持 hourly、daily、weekdays、weekly、cron 和 RRULE。自动化可以绑定项目、worktree、主机、Agent、模型和推理强度，也可以设置 precheck、错过执行宽限期和是否复用已有会话。创建自动化时建议先 disabled，检查目标、提示词和运行记录后再启用。

### 5.3 远程和移动端

Orca 支持本机、SSH、Remote Orca Server 和云 VM。后台 daemon 使电脑休眠或桌面关闭时，服务器上的 Agent 仍可继续运行。移动端可以查看会话、处理 Needs You 和回复 Bot。

这些能力扩大了可达范围，也引入账号、远程主机、云端消息和凭证存储风险。Bot 文档明确说明外部连接可能把请求内容暂存到 Orca Cloud，并且外部请求使用 Bot 所在电脑的权限。因此它不能直接替换 OmniOperatorCode 现有的项目授信、审批、预算和原意图核查。

## 六、Orca 的优点与局限

### 6.1 值得肯定的部分

1. **统一工作区** 把会话、工具、代码、网页、Diff 和 PR 组织在同一套 Tab/Pane 模型中。
2. **对象模型清晰** Run、Task、Dispatch、Worker、Message 和 Decision Gate 各自有明确职责。
3. **迟到回报保护** Worker 完成必须带任务和 Dispatch 身份，降低旧任务覆盖新任务的风险。
4. **交互反馈完整** 用户可以看到实时动作、工具详情、等待原因、队列状态和最终摘要。
5. **审查闭环成熟** 变更总览、行级评论、批量反馈、提交、推送和 PR 连成一条路径。
6. **恢复能力好** Tab、Pane、终端输出和后台进程由 daemon 维持，应用重启后尽量回到原位置。
7. **外部入口丰富** Bot、连接器、定时任务和移动端使代码任务可以从工作台外进入。

### 6.2 需要谨慎对待的部分

1. **编排界面仍是实验状态** 文档说明 Orchestration 面板暂时不可用，完整能力主要通过 CLI 进入。数据模型很好，但产品入口没有完全收敛。
2. **状态识别依赖 Agent 输出** OSC 标题和 hooks 无法覆盖所有 CLI，未知 Agent 可能没有可靠状态。
3. **默认全自动权限偏宽** 以 worktree 作为主要防护不能替代进程级隔离、项目授信和效果核查。
4. **daemon 不是结果证明** 主机重启或 daemon 退出会使进程消失，布局可以恢复，执行效果仍需要单独核实。
5. **worktree 开销较大** 并行任务需要分支、目录、依赖和合并管理，轻量任务不一定适合独立 worktree。
6. **远程和云端扩大数据面** 外部连接、Bot 账号和云端暂存带来额外的隐私、凭证和撤权复杂度。
7. **协作语义存在两种层次** 受协调的 Worker、结构化子代理和普通终端 Agent 并存，产品需要持续解释每一种对象的权限、生命周期和可恢复程度。

## 七、与 OmniOperatorCode 的对照

### 7.1 我们已经更强的部分

| 领域 | OmniOperatorCode 的现有基础 | 对 Orca 的优势 |
| --- | --- | --- |
| 信任边界 | 微内核、Sandbox、Runtime、OWA、Coding Pack、Product 分层 | 权限、审批、租约、停止证明和效果结算有明确权威 |
| 失败语义 | 未知效果、原意图核查、迟到回执和恢复记录 | 不会把超时或界面恢复误判为成功 |
| 项目安全 | 项目授信、物理目录核对、模型和工具范围绑定 | 不依赖 UI 或 Agent 自报路径和权限 |
| Main/Worker | 已有 Super、Work、Worker、Subagent、队列、引导和预算 | 已经覆盖用户当前提出的主会话和执行会话边界 |
| 产品协议 | 版本化 Web 契约、兼容锁、项目宿主和产品账本 | 适合在不破坏历史记录的情况下增加能力 |
| 结果交付 | 独立复验、Diff、写回和交付门禁 | 可以把模型回复和实际文件效果分开结算 |

### 7.2 Orca 可以帮助我们提升的部分

| 方向 | Orca 参考 | 对 OmniOperatorCode 的建议 |
| --- | --- | --- |
| 工作区形态 | Project、worktree、Tab、Pane | 继续保留当前项目宿主，在会话页增加统一工作区布局和可恢复焦点 |
| 会话状态 | Working、Needs You、Done、Failed、Idle | 让 Main、Worker、Subagent 共用状态语义和图标，集中展示待处理项 |
| 调度对象 | Run、Task、Dispatch、Worker | 将现有运行、团队和步骤更明确地投影为任务与派工尝试，回报统一带任务、派工、Worker 和代次 |
| 消息投递 | mailbox、FIFO、replyTo、确认阶段 | 把已保存、已送达、已读取、已执行、已结算分开显示，强化断线和重复保护 |
| 运行中消息 | Queue、Steer、拖动排序、失败暂停 | 继续用于 Work 和 Worker，Super 维持异步实时处理，不增加阻塞式队列 |
| 工具展示 | 活动行、实时进度、可展开结果 | 保留主会话只显示 Main 自己的调度，Worker 只显示自己的工具；工具详情按需展开 |
| Diff 审阅 | 精确行评论、批量发送 | 在现有 Diff 总览下面增加行级反馈，反馈绑定原文件摘要和 Worker |
| 变更交付 | 文件树、总增删行数、提交、Push、PR | 继续使用现有写回门禁，吸收 Orca 的总量、文件树和动作连贯性 |
| 恢复 | daemon、Tab/Panes、滚动位置和 Worker 保持打开 | 恢复界面和恢复执行必须分开，恢复只能读取状态，不能替代原意图核查 |
| 自动化 | Bot、连接器、定时器 | 先做项目内、本机、可审计的 Automation，再评估外部入口 |

## 八、吸收范围与禁止照搬

### 可以直接吸收交互设计

- 统一的 Agent 状态图标和 Needs You 入口。
- 消息气泡下的时间、复制和 Markdown 展示。
- 工具链实时行、完成后折叠、点击展开详情。
- 文件变更总览、总增删行数、文件树和可点击文件路径。
- Tab、Pane、Worker 会话和主会话的统一返回路径。
- 队列消息的拖动排序、编辑、删除和失败暂停。
- Diff 行级评论并批量发送给对应 Worker。

### 需要适配协议后再做

- Run、Task、Dispatch 的显式持久化投影。不能平行维护第二套任务状态，应该映射到现有 PD、OWA 和 Runtime 权威记录。
- Worker 恢复、保持打开和重试。必须沿用当前的停止证明、未知结果和原意图核查。
- 工作区布局恢复。布局可以作为产品侧偏好，执行状态仍由项目宿主和 Runtime 读取。
- Bot、Slack、GitHub、Linear 和定时器。所有外部入口必须先经过项目授信、审批、预算、模型绑定和凭证代用边界。
- 上下文使用量和压缩提示。只能显示 Runtime 的真实计数，不能由前端估算后当作结算事实。

### 不建议照搬

- 默认给 Agent 加全自动绕过参数。OmniOperatorCode 的内核和 Sandbox 约束应继续作为唯一权限来源。
- 用 worktree 或界面状态代替隔离证明。worktree 解决文件冲突，不能证明进程、网络、凭证和资源限制。
- 用超时、daemon 恢复或最后一条输出推断执行成功。
- 让浏览器或 Bot 直接持有宿主凭证、任意路径和程序参数。
- 在 Main、Worker、Subagent 之外再建立一套互不关联的任务状态机。

## 九、建议的落地路线

### P0 · 先统一调度事实

1. 给每次 Main 派工、Worker 执行和 Subagent 尝试建立统一的 `taskId`、`dispatchId`、`workerId`、`generation` 关联视图。
2. Main 回报必须指向当前派工，迟到或未知回报只进入核查，不覆盖新任务。
3. 在产品读取层明确展示消息的保存、送达、读取、执行和结算阶段。
4. 让 Main 的最终回复只引用宿主已核对的 Worker 结果，不把“已收到”当成完成结论。

### P1 · 对齐用户最常用的工作台体验

1. 主会话、Worker 会话和 Subagent 统一使用状态图标与 Needs You 入口。
2. 在回复下方恢复时间和复制操作，工具链采用实时、完成折叠、点击展开的结构。
3. 变更摘要使用 Orca 的文件树、总增删行数和分支基准表达，保留现有独立 Diff 与写回门禁。
4. 让 Diff 行评论批量回到指定 Worker，评论带文件摘要、行范围和来源运行号。
5. 将会话列表、Worker 列表、项目和工作区布局纳入同一套可恢复工作区模型。

### P2 · 加强队列、恢复和预算可视化

1. Work 和 Worker 保留 queue、steer、拖动排序和失败暂停。Super 保持异步，不进入 Worker 队列。
2. 以 Dispatch 为单位提供继续、保持打开、释放、重试和查看旧输出，未知状态先调查再操作。
3. 预算中心显示 Main 并发、Worker 并发、Subagent 并发、单轮请求、Token、费用和提额申请的真实账本。
4. 上下文窗口显示已用、剩余、压缩前后和来源分类，实际限制由模型连接返回。

### P3 · 再评估自动化和外部入口

1. 先实现项目内的本地定时任务和可审计触发器，默认关闭外部写入。
2. 外部连接只提交结构化意图，不把任意命令、路径或凭证交给浏览器。
3. 每个外部入口都记录来源、操作者、目标项目、模型绑定、预算和最终效果。
4. 在具备真实平台和供应商证据后，再讨论远程主机、移动端和跨项目 Bot。

## 十、结论

Orca 最值得学习的地方是它把 Agent 工作从“单个聊天窗口”提升为“项目工作区”。清晰的状态、可展开的工具链、队列与引导、Run/Task/Dispatch 数据模型、行级 Diff 反馈和会话恢复，正好对应 OmniOperatorCode 当前最容易让用户迷失的交互环节。

OmniOperatorCode 的安全和结算基础比 Orca 更严格，吸收时应当只借用 Orca 的产品表达和协作对象设计，不能用 UI、worktree、daemon 或 Agent 自报替换微内核、Sandbox、项目宿主和原意图核查。推荐先从 P0 的调度事实统一开始，再做 P1 的工作台和 Diff 体验，最后才扩展 Bot、远程和外部自动化。

