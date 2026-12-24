# 第六阶段评审 · 产品宿主、默认工程路径与用户闭环

[总览及实验口径](README.md) · [N113–N162](../roadmap/PHASE6.md) · [产品架构](../architecture/PRODUCT.md) · [PD01–PD26](../protocols/product/README.md) · [运行手册](../specifications/PRODUCT.md) · [验收](../acceptance/PRODUCT.md) · [故障表](../acceptance/PRODUCT_FAULTS.md)

**阅读顺序**　[串行优化后的复核](#串行优化后的复核)列出本轮修正与仍然存在的限制。[验收记录](../acceptance/PHASE6-OPTIMIZATION.md)给出命令、证据和未测范围。下文的实验和规模统计保留初评时的工作树口径。

## 初评结论

**产品已经能把一个准备好的小工程从输入送到真实写回。作为通用工程助手，默认路径仍存在目标选择、可执行范围、验证覆盖和故障解释四类明显缺口。** 产品宿主决定了用户实际拿到多少下层能力，因此是这轮优化的首要责任方。

第六阶段交付的是本地开发预览。下面把它与[现在使用它的网页](../roadmap/PHASE7.md)连起来评估。工作台对话、权限默认值、Worker 查看和代码差异属于后续消费者。不能把新能力倒算为 N162 的历史结果，也不能把已修正的旧缺陷描述成今天每次都会发生。

## 逐节点核实

| 节点与验收 | 实现和优点 | 在全项目中的约束 |
| --- | --- | --- |
| [N113](../acceptance/PRODUCT.md#n113)–[N117](../acceptance/PRODUCT.md#n117) | 独立 PD 类型、非法状态与旧系统兼容检查。P15 V4 增加[受信内容引用](../../protocols/src/isolation-v4.ts)，V3 负责实际受限工程操作 | 内容可分块传输，实际工具仍序列化小清单。两种版本的能力应在工程准备时分别说明 |
| [N118](../acceptance/PRODUCT.md#n118)–[N122](../acceptance/PRODUCT.md#n122) | [工作区物理身份](../../product/composition/src/workspace.ts)、[私有目录](../../services/transport/src/index.ts)、[凭证库](../../services/daemon/src/vault.ts)和[项目库](../../product/persistence/src/sqlite.ts)分别保护路径、凭证和受理事实 | 本地单账号信任边界。全局偏好、密钥槽、项目授信、会话偏好和单次票据有不同寿命，不能靠一个前端开关合并 |
| [N123](../acceptance/PRODUCT.md#n123)–[N127](../acceptance/PRODUCT.md#n127) | [Daemon](../../services/daemon/src/index.ts)监管[项目进程](../../services/daemon/src/child.ts)，[SDK](../../interfaces/sdk/src/index.ts)经认证 IPC 访问。可选[HTTP](../../interfaces/api/src/index.ts)只读、有限期、支持 SSE 游标 | 子进程隔离有效，宿主与客户端的版本配套仍影响工作台。2 MiB IPC 帧与页面交互各有限额。常规 HTTP 不能发工程写请求 |
| [N128](../acceptance/PRODUCT.md#n128)–[N132](../acceptance/PRODUCT.md#n132) | [输入与排队](../../product/composition/src/runs.ts)、[历史](../../product/composition/src/history.ts)、[介入](../../product/composition/src/interventions.ts)和[协作](../../product/composition/src/collaboration.ts)支持多会话、原键和授权修订 | 工程任务在作业内建立 OWA 与 Runtime。跨消息的连续性依赖已完成记录。八类介入有投影，真实接管覆盖有限 |
| [N133](../acceptance/PRODUCT.md#n133)–[N137](../acceptance/PRODUCT.md#n137) | [环境声明](../../product/composition/src/environment.ts)、[桥接](../../product/composition/src/bridge.ts)、[客体](../../product/composition/src/guest.ts)核对平台、程序、代次和结果。历史分别有专用 Linux、VZ、WSL2 证据 | 已安装、已登记、已连通、能强制当前策略、能完成本次工程要分别核对。模型凭证留在发起侧 |
| [N138](../acceptance/PRODUCT.md#n138)–[N142](../acceptance/PRODUCT.md#n142) | 历史物化 903 文件，仅同步变化的 9 字节尾块。另有跨包编辑、七语言、[终端](../../product/composition/src/terminal.ts)、[扩展](../../product/composition/src/mcp.ts)专项 | 不代表模型可读改 903 个文件、可构建任意项目或可常驻开发服务器。普通输入使用受限文件集合 |
| [N143](../acceptance/PRODUCT.md#n143)–[N147](../acceptance/PRODUCT.md#n147) | [变更](../../product/composition/src/review.ts)、[验证](../../product/composition/src/verification.ts)、[交付](../../product/composition/src/control.ts)、[仓库](../../product/composition/src/repository.ts)和[分端发布](../../product/delivery/src/index.ts)核对基线、摘要、批准及结果 | 独立建议、固定复验、原目录写回、Git 提交、远端发布是不同里程碑。历史未验证任意多写者自动合并 |
| [N148](../acceptance/PRODUCT.md#n148)–[N152](../acceptance/PRODUCT.md#n152) | [CLI](../../interfaces/cli/src/index.ts)、[TUI](../../interfaces/cli/src/terminal.ts)、[协作端口](../../interfaces/sdk/src/collaboration-v1.ts)、[操作端口](../../interfaces/sdk/src/operator-v1.ts)复用认证与项目事实 | PD 原生结果、只读状态及 Web 回答有意区分可见范围。面向人的完成结论仍需要统一来源 |
| [N153](../acceptance/PRODUCT.md#n153)–[N157](../acceptance/PRODUCT.md#n157) | [打包](../../scripts/product-package.mjs)、启动、升级、[归档](../../scripts/product-archive.mjs)及清除有独立验证 | 安装包可启动不代表专用引擎具备全部能力。归档恢复不能带回旧审批和执行权。常驻进程会让新静态页面遇到旧宿主 |
| [N158](../acceptance/PRODUCT.md#n158)–[N162](../acceptance/PRODUCT.md#n162) | 历史有三端分项复验、双远端、OpenCode Go、故障注入与短测。[N160](../acceptance/PRODUCT.md#n160)双文件轮 10 次请求、11271 Token、6 份操作证据 | 本轮产品组 78 通过、9 个平台用例跳过。历史两组未决用量、真机断电、长稳及后续平台条件不能由离线结果核销 |

## 对这个项目自身的适用性实验

在独立临时工作目录按[总览的七组路径](README.md)复制 300 个当前非生成 TS/TSX 源文件，保持相对路径与正文。没有复制 Git、依赖、项目配置、用户库或凭证。使用内存产品库、临时引擎声明和本机模型描述，调用真实的 `inventory → publishIndex → defaultsView → prepareDefaults → prepareBuild`。停在预检，无模型请求、无容器动作、无工程写回。

| 样本 | 源文件 | ≥ 3600 字节 | < 3600 字节 | 再符合 `checkable` 后缀 |
| --- | ---: | ---: | ---: | ---: |
| 第一至第六阶段 | 231 | 137 | 94 | 94 |
| 网页、WB 和网关 | 69 | 58 | 11 | 8 |
| 其中网页前端 | 59 | 50 | 9 | 6 |
| 合计，前端子集不重复计 | 300 | 195 | 105 | 102 |

- **连自己项目的多数源码都无法进入标准编辑范围。** 65% 先被大小限制挡住，另有 3 个较小的 TSX 不满足自动入口后缀。102 是仅按大小与后缀筛出的上界。手动指定其他检查文件可以包括部分小型非入口文件，仍受总量、路径、权限及工具约束。这里没有测量代码任务成功率。
- [扫描器](../../product/composition/src/workspace.ts#L104)收录 299 项共 2509447 字节，另 1 项 `sandbox/credentials/src/index.ts` 被[敏感路径规则](../../product/core/src/index.ts#L105)排除。目录名保护能够减少误披露，也会排除处理凭证的正常源代码。建议展示被过滤的类别和数量，仅在受信本地端提供受控分类审查，网页和模型不自动获得被排除的路径。
- [初次准备](../../product/composition/src/build-setup.ts#L206)凭入口名、目录和排列选了 `arcs/contracts/src/index.ts`。问“核实为什么发送失败”得到的可写集合和检查都只指向该文件。点名修改 `interfaces/web/src/conversation.tsx` 或 `product/composition/src/engineering.ts` 均为 `TARGET_SCOPE`。两个文件分别为 110604 和 49428 字节。即便手动选择，文件大小也仍超标。
- **为何值得先改这里。** 决定范围早于 Main 规划。无明确目标时工程角色仍要求产生编辑，因而纯调查任务存在被推向无关改动的风险。此次只验证了派工前的输入，未发生错误修改。应先允许 Main 给出只读调查方案，获得相关文件证据后再明确是否需要写入。

### 最小项目对照

使用同一预检路径，单独重建每个测试目录。下表记录实际观察，错误码沿用实现。相关代码见[目标识别](../../product/composition/src/build-target.ts#L78)、[模板和套件](../../product/composition/src/build-files.ts)、[手动范围](../../product/composition/src/build-setup.ts#L96)和[计划准备](../../product/composition/src/engineering.ts#L77)。

| 输入或条件 | 观察结果 | 应当如何处理 |
| --- | --- | --- |
| `index.js` 为 3599 或 3600 字节，另测 1200 个汉字的 `main.js` | 前者可准备。两个 3600 字节样本均为 `empty`。手动选 3600 字节项返回 `CONFLICT` | 区分空项目、没有支持的检查、文件过大、总量超限与索引过期，给出本次实际值 |
| 只有 `src/App.tsx`，内容 23 字节 | 默认 `empty` | 项目存在。应识别框架与构建入口，缺工具链时解释未满足项 |
| 两个小文件 `src/index.ts`、`src/b.ts`，要求改后者 | 默认 `TARGET_SCOPE`。手动选择两者后可准备 | 明确点名优先。展示从原范围到所需范围的差异，由用户批准后再扩展 |
| 已有 `index.js`，要求“创建 index.js” | `create` 变为 `false`，被转成编辑。已有 `index.html` 同样复现 | `prepareBuild` 用 `config.starter` 重写了非文本目标操作。应保留原意，冲突时说明文件已存在，不可静默改写 |
| 空目录“新建 src/main.ts”“创建 a.js 和 b.js”“做一个 React 项目” | 分别为 `TARGET_SCOPE`、`TARGET_AMBIGUOUS` 和单文件 `index.js` 模板 | 多目标计划需逐项核对目录、依赖、模板和授权。不要把单个脚本描述为已完成 React 项目 |
| 既有网页“新建 contacts.md”，或指定 `notes.txt` 写一百行 | 前者 `TARGET_SCOPE`。中文“一百行”没有行数条件，阿拉伯数字“100行”保留 100 | 未解析出的条件保持未确认。相同需求换一种写法不应降低验收要求 |
| 手选 a 至 d 四个 JS，检查 a，本轮只要求改 d | 可写范围变为 d，套件仍检查 a | 目标、改动集与检查范围须绑定。确实能跨文件验证的专用测试应能证明依赖关系 |
| 要求四个文件都改 | 预检可产生计划，最优路径仍超过工具额度 | 在审批前显示最低成本和可执行分批方案，见[第四阶段](04-owa-arcs.md) |

只把 3600 改大，会依次撞上输入 JSON、工具参数、整文件返回、模型上下文、客体命令与复验处的限制。即使放宽所有数字，仍需项目级依赖解析、检查发现和精确的目标语义。

### 很小的普通源码也可能被拒绝

又用临时 `index.js` 做了四次对照。每次只含表中一行和末尾换行，调用 [inventory 和 readItem](../../product/composition/src/workspace.ts#L165)。所有样本都能被索引，均无真实凭证。只测试本地读取，不把内容发给模型。

| 源码 | UTF-8 字节 | 读取结果 | 触发点 |
| --- | ---: | --- | --- |
| `const node = lexer.next();` | 27 | 通过 | 普通变量名 |
| `const token = lexer.next();` | 28 | `DENIED` | [privateText](../../product/core/src/index.ts#L64) 把词法分析中的变量赋值判为敏感内容 |
| `const title = '👩';` | 22 | 通过 | 单个表情 |
| `const title = '👩‍💻';` | 29 | `DENIED` | 敏感文本检查为假，但组合表情包含 U+200D 零宽连接符，经过 `safeText` 后与原文不一致 |

这两组分别说明敏感内容误报和显示规则影响源文件读取。[变更记录](../../product/composition/src/review.ts#L85)还会再次对更新后的文件调用 `cleanText`。建议分开处理本地字节保真、可视化转义、敏感内容识别与模型披露。先向获准的本地用户报告命中的类别、位置和影响，不显示敏感原文。保留原字节和摘要，避免自动删除合法字符。无法确定可否披露时保持阻断。验收需成对覆盖词法变量、合法组合字符、双向控制符和合成凭证，核对预览、编辑、复验、写回、撤销及外发边界。

## 用户看到的现象，沿链路定位

### 同一个“没执行”有六种处理方式

| 用户信号 | 应核对的事实 | 产品应给出的答复 |
| --- | --- | --- |
| 发送按钮不可用 | [输入门禁](../../interfaces/web/src/conversation.tsx#L1696)分别检查模型、环境、草稿、过期引用和输入大小 | 尚未受理，指出当前模式缺少的那一项。保留原草稿，提供检查配置和显式切换到纯讨论的入口 |
| 已发送但没有模型调用 | [原键和队列](../../product/composition/src/runs.ts#L93)要求会话开放、项目待办少于 64。项目最多两个活动槽且同一时刻仅一个构建。同会话暂停或审批会挡住后续消息 | 显示当前请求是否已入队、正在等哪项审批或哪个作业、是否需要处理历史未决。审批票据默认 5 分钟，不默默替人批准 |
| 模型已请求操作但没有执行 | [Worker 观察器](../../product/composition/src/worker-thread.ts#L57)可以先看到调用名，目录和 CP 之后才决定是否可提交 | 列出已提议、准入失败、已提交、已结算、未知的数量和受限原因。历史无原因就明确写缺证 |
| Worker 回报但用户不清楚结果 | [原生 PD 记录](../../product/composition/src/runs.ts#L446)保留候选校验标识。[WB 线程](../../product/composition/src/workbench.ts#L461)按结果生成 [Main 回答](../../product/composition/src/main-report.ts#L112)。无改动分支的回答可以为空，界面依赖错误提示 | 成功、部分完成、未完成、待核查都要有明确答复。模型解释只能补充已核实内容。见[第四阶段](04-owa-arcs.md) |
| 检查通过，项目里却没有变更 | 隔离候选、[只读复验](../../product/composition/src/verification.ts#L464)、准备票据、确认写回、提交和发布分别留证 | 说明具体改了哪个候选，执行了哪项测试，是否已改原目录。点开差异不触发写回。撤销后重读实际状态 |
| 后续工程也启动不了 | [核查判断](../../product/composition/src/build-recovery.ts)筛出需要保留的历史工程。存在待核查项时，后续构建可能在执行前被拒 | 显示阻塞的原运行、工作区、可核对证据、缺少项和可做的只读工作。保留可独立进行的咨询及其他项目 |

**本轮浏览器对照。** 在临时用户目录、Chromium 149.0.7827.55、当前本机构建上，直接运行 [web-model.mjs](../../scripts/web-model.mjs#L354) 在保存模型后的 `send:enabled` 等待 8 秒超时。临时诊断副本读到选择的是 Super，提示“未找到专用隔离环境”，可用发送按钮数为 0。只切换到 Chat 便变为 1。原脚本在[新对话断言](../../scripts/web-model.mjs#L741)也假定 Chat 默认选中，侧栏提问同样隐含这个前提。

初评时，在临时副本把这项断言按 Super 默认值核对，并在所有纯聊天用例及侧栏中显式选择 Chat，其他流程跑完。使用本地回环服务，外部批准被截获。初评时仓库脚本仍失败，本次串行优化已将这项修复纳入正式脚本并复跑通过。工程预检和 Super 默认值均保留。该实验无法判断某个已有用户项目是否缺少引擎。

### 工作台、权限和版本

- [默认配置](../../product/composition/src/profile.ts#L32)在没有偏好时使用 `build`，即 Super，默认权限为逐次询问。旧偏好缺权限字段时补询问。显式保存的非零修订 Chat 保留。[新对话](../../interfaces/web/src/conversation.tsx#L1125)接受默认权限，第一次受理时按绑定写入。已保存对话另读自身记录。初评时文档仅覆盖到 1.17，串行优化已按[现有定义](../../product/web/src/schema.ts#L468)与 [1.18 锁](../../product/web/1.18.0.lock.json)补齐[版本差异与回退](../roadmap/phase7/CONTRACTS.md#wb-118--新会话默认权限)。
- [权限存储](../../product/composition/src/connections.ts#L159)将授信修订、会话、模型、连接、端点和配置修订纳入核对。读不到密钥、目标变动或授信变化可导致回到询问。目标摘要包含全局配置修订，因而还要测“仅编辑另一连接”是否造成不必要的失效。界面应区分从未开启、暂时无法核实和绑定已改变。确认新的权限边界前不自动放宽。
- [自动操作](../../product/composition/src/connections.ts#L437)还要匹配提交当时的权限修订和运行代次。本轮 [web-permissions](../../scripts/web-permissions.mjs) 经完整重启，代次 1 → 2，原键核查两次。旧审批未被接管，新消息才完成审批、复验、准备和确认。使用临时工程、真实网关、本机模型和合成执行回执。
- [统一工作台历史](../acceptance/WEB.md#统一工作台界面)已经记录移除旧布局。[侧栏记录](../acceptance/WEB.md#项目侧栏与模式切换)中旧驻留进程曾对新字段返回 `INVALID`。遇到旧外观或连接能力不一致，先比对启动器、静态资源、网关、守护进程、项目宿主和协议版本。保留旧协议读锁与维护两套可启动 UI 是不同的设计决策。只维护一个可启动工作台，项目切换和配对复用它。
- 本轮 [web-sidebar](../../scripts/web-sidebar.mjs) 在桌面、新对话窄屏、已有草稿三组各切换 8 次，重复环境读取和提示插入均为零。侧栏菜单、分叉及丢失回信核查通过。另在临时模型测试中量取[设置按钮](../../interfaces/web/src/settings.tsx#L568)，1280、960、640、320 像素宽下“添加连接”均为单行，宽 108、高约 34.19 CSS 像素。单一浏览器结果不能代表其他系统字体、缩放和所有设置页面。

### Main、Worker 和代码变更如何保持一致

1. [历史读取](../../product/composition/src/history.ts#L64)只取当前授信范围内最近完成的交流，默认最多 12 条。新一轮明确目标避免带入旧背景。分支不复制私有 Worker 正文和可选模型总结。失败、搁置目标及未做事项可能无法自然传递给一句“继续”。应通过显式的目标版本和原运行引用续接，并在当前授权内重建证据。
2. [查看 Worker 会话](../../interfaces/web/src/conversation.tsx#L687)已经放在回复区域下方。右侧的[只读会话](../../interfaces/web/src/worker-chat.tsx)和可发消息的独立侧栏会话是两类入口。前者只展示观察到的派工、回报和动作，不能伪造完整原文。`definition` 等未列出的名字会落入 `other`。建议共用消息渲染组件，以角色和分配代次区分记录，保留只读及授权边界。
3. [宿主差异](../../product/composition/src/review.ts#L17)每文件只发首尾改动之间的单个区间。前端[按行重新对齐](../../interfaces/web/src/change-lines.ts#L52)，可改善阅读，但不掌握两侧完整上下文。扩大文件支持时，宿主应按候选摘要分页返回多个变更区间及按需上下文。代码差异保持主视图，检查、交付和工具证据各自使用同一候选引用。超过对齐预算时标记近似展示，不能自行重算授权依据。
4. [复验控制器](../../product/composition/src/verification.ts#L532)是固定只读套件，不再发起模型推理。它绑定同一策略和候选，能降低模型自证风险。若原套件本就只检查 a，第二次运行仍不能证实 d。必须先解决[测试覆盖关系](05-engineering.md)。

## 装配层的耦合和恢复成本

从 `omnicode@073d1f8` 对照，第六阶段非生成源码 40 → 62 个文件，24 个原文件改动、22 个新增。单是 [product/composition](../../product/composition/package.json) 就有 39 个源文件、11369 行、21 项直接工作区依赖。[engineering.ts](../../product/composition/src/engineering.ts) 1240 行，同时负责范围、策略、模型角色、许可、Worker 绑定、调度、验收及收尾。[workbench.ts](../../product/composition/src/workbench.ts) 933 行，承接多类页面命令。前端 [conversation.tsx](../../interfaces/web/src/conversation.tsx) 2911 行。统计描述变更集中度。真正的风险是同一条业务约束散落多处，例如文件上限、目标解释、套件选择和完成判定。各包与外部模块的连接见[全项目依赖矩阵](README.md#六个阶段实际怎样相互依赖)。

**调整方式**是在同一个项目宿主内按职责拆分。先保留 [架构检查器](../../scripts/check-architecture.ts#L289)指定的受信导入点，在里面创建绑定，再将最小可调用端口传给普通逻辑。不要靠放开所有模块的导入权限来拆文件。

| 保留的负责人 | 抽出的职责 | 不应再重复做的判断 |
| --- | --- | --- |
| 项目宿主 | 受理、信任、范围差异、原键、用户级额度、消息与交付意图 | 由字符串提示决定工具是否实际执行或测试是否覆盖 |
| OWA 与领域包 | 目标修订、任务依赖、分配、验收。使用 CP 提供的可行性和测试计划 | 重新解析 UI 文案、直接管理宿主程序或密钥 |
| RT、MD 和 CP | 模型角色绑定、计量、工具阶段、候选事务、项目检查 | 从审批模式猜测真实物理权限 |
| K16 与平台适配 | 仅由现有受信入口装配。内核控制受管操作，SB 证明执行与停止 | 把用户界面、仓库规则、模型提示放入微内核 |
| 只读投影 | 一份受权的运行结果供工作台、任务板和客户端按权限裁剪 | 每个页面各自从事件数量推断成功，HTTP 暴露正文 |

[项目 SQLite](../../product/persistence/src/sqlite.ts#L105)已有游标、幂等命令、事务、检查点和线程首页缓存。`list(kind)` 仍会读取并解析整类记录。队列、累计费用、部分恢复和交付视图使用此类查询。长历史和多会话下可能有重复扫描及写入等待。先测不同规模下的查询次数、P50/P95 和事件延迟，再对活动任务、未决意图和累计用量做可重建索引。历史 N161 的 900 文件短测显示启动 P50 有改善而请求和 RSS 没有同步改善，不能据此归因今天的卡顿。

重启时[协调器](../../product/composition/src/runs.ts#L212)把运行中项转核查，未结预留转未知。只要有一次模型调用的用量不明，当前收尾路径就可能按整笔预留 262144 Token 保留未知。仅桥接意图与丢失记录匹配、费用已结、无相关执行和交付记录等条件同时满足，才可解除特定产品构建阻塞。**这一判断不核销内核未知操作。** 应按原键并列显示实际效果、停止证据、费用和交付状态。未决写入不能因刷新、切换模式或再次启动而重发。

## 优化路线和验收

| 顺序 | 改动 | 验收与回退 |
| --- | --- | --- |
| P0 | 发送前分开显示环境能力、目标、范围、可行性和已批准项。纯调查支持只读。保留原操作和数量条件。把前端测试的默认模式前提显式化 | 上述最小项目逐例回归。无环境时 Super 留下可恢复草稿，Chat 明确可用。已存在的目标不能被悄悄改成编辑。旧入口继续核查已受理请求 |
| P0 | 所有运行生成可读的事实答复，失败也可查看已核实的动作。上线前对齐工作台、网关和宿主版本 | 含无修改、错误文件、缺证、总结超时、写回丢信、撤销、撤权、复验失败。重开两次答案一致，调用数不增长。回退仅停用新展示 |
| P1 | 先抽只读的目标和容量计算、证据汇总，再调整工程执行。将目标版本、工作区摘要和批准引用持久化 | 改动前后同组可执行样本的意图、许可和交付一致。禁用新插件，旧作业仍可只读查证。升级偏好保留已保存的选择及失效理由 |
| P1 | 增加原操作核查入口和分项计量。通过只读索引减少反复全表扫描 | 断在模型发出后、客体写后、票据发送后、远端之一成功后，各重启两次。无重复写入或自动计费。跨项目和跨授信信息不可见 |
| P2 | 在一种专用后端跑通实际多包任务，再按平台逐项验证，合并后的候选重新验收 | 新旧客户端协商、坏包回切、VZ、WSL2、原生 Linux 及真机桌面分别留证。未核查效果、客户机未确认停止和未知费用各有归属 |

复验入口包括[产品集成](../../tests/product/integration.test.ts)、[控制](../../tests/product/operator.test.ts)、[恢复](../../tests/product/recovery.test.ts)、[交付](../../tests/product/delivery.test.ts)、[设置](../../tests/web/setup.test.ts)、[直连](../../tests/web/direct.test.ts)、[工作台恢复](../../tests/web/build-recovery.test.ts)及[Super 浏览器](../../scripts/web-main-ui.test.mjs)。历史发布与平台结论详见 [N162 最终记录](../acceptance/N162-close/README.md)。回到[项目优化顺序](README.md)。

## 串行优化后的复核

**最有价值的变化是让一次请求在花费之前就能说明可行性。** 受信项目宿主把本轮范围交给第四阶段的调度器评估，执行时再把第五阶段的操作观察与真实候选关联。网页只展示获准字段。原来容易混淆的“提出了操作”“检查通过”“已经写到项目”现在分别有对应记录。

| 初评问题 | 本轮处理与观察 | 仍然存在的边界 |
| --- | --- | --- |
| 新建同名文件变成覆盖，中文行数丢失 | [目标识别](../../product/composition/src/build-target.ts)保留创建和编辑意图。新建已有文件在发送前提示冲突。验证了“一百”“两百零三”“一千零二十四”，歧义或超限拒绝 | 行数约束限明确的文本目标。仍受字节、工具和模板限制，计数可识别不保证能生成 |
| 改两项只查一项，四项工具额度不够 | [容量计算](../../product/composition/src/engineering.ts)同时用于预检与派工，单文件检查漏项和 9 次需求对 8 次上限均在模型请求前被拒。低项目额度也不产生审批 | 仍须手动拆分。项目套件只给出声明范围，需要独立行为证据，不能把语法通过当作功能通过 |
| 提问也可能进入开发通道 | 在 Super 或 Work 使用「只读分析 a.js、b.js 比较行为」。[宿主](../../product/composition/src/investigation.ts)按列出的 1 至 8 项核对快照，仅请求一次模型。重开两次未重发，无 Worker、工具或候选 | 需要明确前缀。没有自动扫描整个仓库回答任意问题。完全权限下也会发送选中文件，输入总量和敏感内容检查有效 |
| 发送失败、权限丢失、界面跳动 | [预览](../../interfaces/web/src/turn-preview.tsx)失败保留草稿并允许重新核对。旧结果不会解锁新模式的发送。浏览器验证默认 Super、设置跨重启和同一会话权限恢复。模式切换三组高度稳定 | 新偏好只影响新会话，授权修订或连接改变仍要重新核实。旧版工程客户端不能提交只读分析 |
| 用户看不到 Worker 的结果 | [浏览器实测](../../scripts/web-main-ui.test.mjs)从 Super 发送到 Main 总结和实际文件事实，回复下方可打开 Worker，在变更页核对 10 行，再独立复验并写回临时目录。调查只展示实际分析的输入 | 回环模型与合成执行回执覆盖了产品展示与交付过程。没有恢复旧任务缺失的参数，也未用本次脚本证明真实供应商或专用工程隔离端完成同一任务 |

[第六阶段验收记录](../acceptance/PHASE6-OPTIMIZATION.md)把完成项与保留项分列。下一步最值得验证的是让一个真实多包工程按锁文件取得受信依赖、按需读取大文件并以实际变更选测。先接通单写候选、独立验收和冲突回退，再扩展并行写入。初评的 300 文件统计只代表当时样本，不能从第五阶段分页能力推断当前产品已能编辑这些大文件。标准编辑入口仍要求单文件小于 3600 字节。
