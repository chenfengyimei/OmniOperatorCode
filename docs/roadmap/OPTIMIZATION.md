# 全链路优化与重构

起点为 `snapshot/pre-optimize-81acf23`，工作分支为 `optimize`。范围依据[架构依赖表](../architecture/DEPENDENCIES.md)、[第八阶段](PHASE8.md)和 [ADR-319](../decisions/README.md#adr-319-全链路优化分支与证据)。[逐项验证记录](../acceptance/OPTIMIZATION.md)区分当前实测、历史结果和待测项。各阶段原验收结论保持原样。

## 范围与进度

每个组件有一个主审节点。组合用例跨节点复验同一份事实。发现阻断时先复现并修复，再回到未完成项。记录中的“基线”仅说明该提交当时的结果。

| 编号 | 边界 | 组件 | 必须验证的组合与反例 | 进度 |
| --- | --- | --- | --- | --- |
| O00 | 快照与范围 | testing, tests | 双端快照、干净导出、故障探针、引用核对及 Super 基线 | 已建立基线，浏览器失败转 O01 |
| O01 | 共用工作台 | workbench-client, workbench-ui, web-ui | 多会话与多 Worker 并发、跨页、审批、暂停、失败和恢复，刷新后状态与宿主一致 | [O01-A 状态与 Needs You 已实现](../acceptance/OPTIMIZATION.md#o01-a-状态与-needs-you-投影)，[O01-B 消息与工具链已实现](../acceptance/OPTIMIZATION.md#o01-b-消息与工具链)，[实时调用接续已复验](../acceptance/OPTIMIZATION.md#o01-b-实时调用接续)，[活动与复用已复验](../acceptance/OPTIMIZATION.md#o01-会话目录活动状态与复用)，[延迟发送已复验](../acceptance/OPTIMIZATION.md#o01-延迟检查与发送)，[共用会话已拆分](../acceptance/OPTIMIZATION.md#o01-共用会话拆分)，[O01-C 调度与会话已复验](../acceptance/OPTIMIZATION.md#o01-c-调度记录与会话定位)，[O01-D 变更与反馈已复验](../acceptance/OPTIMIZATION.md#o01-d-变更与反馈)，[O01-E 工作区恢复已复验](../acceptance/OPTIMIZATION.md#o01-e-工作区恢复)，[前台窗口与隔离剪贴板已复验](../acceptance/OPTIMIZATION.md#o09-与-o10-c-专用客机和桌面复验)，系统剪贴板写入未测 |
| O02 | 微内核与协议 | protocols, contracts, core, services, sdk, storage, diagnostics, platform, composition | P01–20 和 K16，重入、租约过期、审计、断电、双请求与恢复，未知写入不重放 | [消息确认与恢复已修正](../acceptance/OPTIMIZATION.md#o02-持久消息与恢复)，[授权与执行本机回归通过](../acceptance/OPTIMIZATION.md#o02-授权派工和结算)，[协调账本唤醒已修复](../acceptance/OPTIMIZATION.md#o02-协调账本与三平台检查)，容器组合转 O03 |
| O03 | 隔离与执行 | execution, sb-contracts, sb-policy, sb-core, sb-workspace, sb-process, sb-resources, sb-network, sb-credentials, sb-recovery, sb-providers, sb-sdk | SB、P15、命令树、网络和凭证撤销、资源耗尽与停止证明，真实隔离单列 | [启动前拒绝和回收已修正](../acceptance/OPTIMIZATION.md#o03-启动前拒绝与回收)，[Windows 作业监督](../acceptance/OPTIMIZATION.md#o03-windows-作业监督)已接入专用 smoke，[Windows 原生专项](../acceptance/OPTIMIZATION.md#o08-与-o09-windows-原生工作台复验)已验证并发、撤权与 PowerShell，[专用 Linux x64 产品与扩展复验](../acceptance/OPTIMIZATION.md#o03-专用-linux-x64-产品与扩展)已通过 |
| O04 | 长程运行 | rt-contracts, rt-core, rt-session, rt-events, rt-persistence, rt-model, rt-gateway, rt-providers, rt-context, rt-budget, rt-tools, rt-adapters, rt-loop, rt-recovery, rt-worker, rt-sdk, rt-composition | RT、模型流、上下文、排队和引导、工具错误、额度结算、未知用量与中断接续 | [模型拒绝与重发已复验](../acceptance/OPTIMIZATION.md#o04-模型拒绝与计量)，[并发与工作目录已复验](../acceptance/OPTIMIZATION.md#o04-与-o05-受管并发与-main-响应)，[供应商目录已拆分](../acceptance/OPTIMIZATION.md#o04-供应商目录)，[模型私有回传已修正](../acceptance/OPTIMIZATION.md#o04-模型工具批次的私有回传)，[长会话摘要已复验](../acceptance/OPTIMIZATION.md#o04-长会话增量摘要)，[模型中断接续已复验](../acceptance/OPTIMIZATION.md#o04-模型结算时进程中断)，[逆序回执与长路径已复验](../acceptance/OPTIMIZATION.md#o04-回执与长路径)，产品历史转 O07 |
| O05 | 协调与协作 | ow-contracts, ar-contracts, project-store, owa-core, arcs-core, arcs-sdk, contract-governance, acceptance-governance, owa-adapters, owa-sdk, owa-composition | OW、AR、任务依赖、并发、复用、跨模块接口、超时迟报和人工介入 | [满载咨询与审批唤醒已复验](../acceptance/OPTIMIZATION.md#o04-与-o05-受管并发与-main-响应)，[Main 中断与新问题已复验](../acceptance/OPTIMIZATION.md#o05-main-中断与后续会话)，[自动修正已复验](../acceptance/OPTIMIZATION.md#o05-自动修正与重复派工)，[接管与旧代已复验](../acceptance/OPTIMIZATION.md#o05-worker-接管与旧代)，[大计划与中文目标已复验](../acceptance/OPTIMIZATION.md#o05-大计划与中文长目标)，[汇总已复验](../acceptance/OPTIMIZATION.md#o05-计划索引与汇总)，[调度容量与介入已复验](../acceptance/OPTIMIZATION.md#o05-调度容量和介入恢复)，[协作消息已复验](../acceptance/OPTIMIZATION.md#o05-协作消息与回执)，[关系与依赖已复验](../acceptance/OPTIMIZATION.md#o05-关系修订与依赖就绪)，[协商与联合交付已复验](../acceptance/OPTIMIZATION.md#o05-协商终态与联合交付)，[跨窗口派工已复验](../acceptance/OPTIMIZATION.md#o05-与-o07-跨窗口派工)，[同目录分工已复验](../acceptance/OPTIMIZATION.md#o05-与-o07-同目录分工)，[Windows 离线重启已通过](../acceptance/OPTIMIZATION.md#o05-三端检查复验)，[接管故障注入已调整](../acceptance/OPTIMIZATION.md#o05-接管子进程和两次重开)，[接管复验通过，回环与协作已分组](../acceptance/OPTIMIZATION.md#o05-与-o10-c-三平台接管和模型回环)，跨层复验转 O07、O09 |
| O06 | 工程、模型与插件 | md-contracts, ex-contracts, cp-contracts, ex-core, ex-market-contracts, ex-market-core, ex-market-sdk, cp-core, md-core, md-providers, engineering-host, cp-intelligence, git-governance, test-governance, coding-pack | MD、EX、market、CP，插件撤权、候选完整性、多语言测试、部分成功和冲突回滚 | [市场与撤销复验](../acceptance/OPTIMIZATION.md#o06-市场安装和目录撤销)，[依赖与技能已复验](../acceptance/OPTIMIZATION.md#o06-扩展依赖与技能撤销)，[MCP 已复验](../acceptance/OPTIMIZATION.md#o06-mcp-目录和长连接)，[原生模型批次已复验](../acceptance/OPTIMIZATION.md#o04-与-o06-模型请求中的并行回执)，[模型路由与结算已复验](../acceptance/OPTIMIZATION.md#o06-模型路由凭证和结算)，[工程路径和写回已复验](../acceptance/OPTIMIZATION.md#o06-与-o07-工程路径和写回)，[工程输入复验已拆分](../acceptance/OPTIMIZATION.md#o06-与-o07-工程输入复验)，[编辑后扩展回执](../acceptance/OPTIMIZATION.md#o06-与-o10-c-编辑后扩展回执)已通过专用 ARM64 客机验证，跨层渠道待复核 |
| O07 | 产品宿主与渠道 | pd-contracts, product-core, product-delivery, product-store, product-host, product-transport, product-api, product-daemon, product-sdk, omnicode | PD、Webhook、IPC、守护进程、Main 派工到 Worker 和子代理、批次交付、去重、续聊与总结 | [Webhook 与 Main 查询边界已修复](../acceptance/OPTIMIZATION.md#o07-webhook-与-main-查询边界)，[守护进程生命周期与迟到回包已修复](../acceptance/OPTIMIZATION.md#o07-守护进程生命周期与迟到回包)，[Worker 模型失败分类已回传](../acceptance/OPTIMIZATION.md#o07-worker-模型失败分类回传)，[派工、续聊和总结已做本机组合复验](../acceptance/OPTIMIZATION.md#o07-mainworkersubagent-组合复验)，[并行查询与答复已复验](../acceptance/OPTIMIZATION.md#o07-main-并行查询与答复)，[Worker 进度和候选版本已复验](../acceptance/OPTIMIZATION.md#o07-worker-进度与候选版本)，[路径冲突和写回已复验](../acceptance/OPTIMIZATION.md#o06-与-o07-工程路径和写回)，[跨窗口准入已复验](../acceptance/OPTIMIZATION.md#o05-与-o07-跨窗口派工)，[工程输入复验已拆分](../acceptance/OPTIMIZATION.md#o06-与-o07-工程输入复验)，[同目录分工已复验](../acceptance/OPTIMIZATION.md#o05-与-o07-同目录分工)，[256 个文件写回和撤销已复验](../acceptance/OPTIMIZATION.md#o07-批量写回与撤销)，[带引用的消息已复验](../acceptance/OPTIMIZATION.md#o07-队列引用与实时引导)，[Main 总结与并发计量已复验](../acceptance/OPTIMIZATION.md#o04-与-o07-供应商拒绝和整轮计量)，[模型终态与交付证据已复验](../acceptance/OPTIMIZATION.md#o07-并发事件与模型终态)，[长历史调度已复验](../acceptance/OPTIMIZATION.md#o07-长历史与调度读取)，[会话搜索与工作台读取已复验](../acceptance/OPTIMIZATION.md#o07-会话搜索与工作台读取)，[工程装配与异常释放已复验](../acceptance/OPTIMIZATION.md#o07-工程装配和异常释放)，[工程回执归属与停止证据已复验](../acceptance/OPTIMIZATION.md#o07-工程回执归属与停止证据)，更大规模与实网渠道仍需取证 |
| O08 | 网关与桌面 | wb-contracts, web-gateway, app-shell | WB、App Host、配对、重连、外壳重启与离线，跨项目和过期游标拒绝 | [App 恢复冒烟已修正并通过](../acceptance/OPTIMIZATION.md#o08-app-恢复冒烟选择器)，[网关与桌面组合复验](../acceptance/OPTIMIZATION.md#o08-网关与桌面组合复验) 已通过，[Windows 后台启动](../acceptance/OPTIMIZATION.md#o08-windows-后台进程与控制台)已修正，[Windows 原生首次启动与隔离](../acceptance/OPTIMIZATION.md#o08-windows-原生首次启动与隔离)已接入 CI，[首次配置和原生选择](../acceptance/OPTIMIZATION.md#o08-首次配置和原生选择)已完成本机回归，[Windows 原生专项](../acceptance/OPTIMIZATION.md#o08-与-o09-windows-原生工作台复验)已通过，[三端矩阵与 macOS 成品目录](../acceptance/OPTIMIZATION.md#o08-三端矩阵与-macos-成品目录)已复验，[默认工作区撤权](../acceptance/OPTIMIZATION.md#o08-默认工作区与主动撤权)已修复，[一次性入口路径](../acceptance/OPTIMIZATION.md#o08-桌面一次性入口路径)已修复并在本机回归，[原生环境自动修复](../acceptance/OPTIMIZATION.md#o08-windows-自动修复)已完成本机回归，三平台交互式安装仍待取证 |
| O09 | 同一个 Super 的完整旅程 | — | 空目录到可运行的前后端与可视化，原会话跨模块续改，故障、复验、写回、撤销、总结与重启 | [同一个 Super 完整旅程](../acceptance/OPTIMIZATION.md#o09-同一个-super-的完整旅程复验) 已通过本机合成链路，[专用客机续改及故障复验](../acceptance/OPTIMIZATION.md#o09-与-o10-c-原生路径调整后复验)已通过，[Windows 原生专项](../acceptance/OPTIMIZATION.md#o08-与-o09-windows-原生工作台复验)已验证首条消息至写回，[macOS 成品多模块开发与恢复](../acceptance/OPTIMIZATION.md#o09-成品桌面多模块开发与恢复)已通过，真实模型、整日长测和三平台完整旅程仍待取证 |
| O10 | 全链路模块化与长程复核 | — | 在不改变公开协议的前提下拆分高耦合生产模块，绑定跨窗口观察、失败原因、候选版本和发行清单，继续复核长程接续、真实模型、真实隔离和三平台 | O10-A Worker 模块观察与连续编辑已实现并记录。O10-B 已实现受管分段接续、Runtime 批次拆分、基础 Worker 失败重试/释放、Agent 关闭再接入以及结案状态门禁和有序关闭。O10-C 真实平台与供应商、O10-D 文档归档仍未完成 |

## 如何续接

1. 核对当前分支与快照。运行 `pnpm run audit:scope` 核对已纳入 Git 的文件，新增文件先暂存。运行 `node scripts/optimization-audit.mjs --json` 可查看各组件的源码、Schema、锁文件和文档入链。WB 的 TypeScript Schema、版本子入口和跨包消费者另按协议索引走查。
2. 按节点读入口、调用者、写入权和失败分支。先保留复现或特征测试。千行文件是复核线索，按职责提取可独立测试的模块，生成物回到源定义。只将确认失效、无引用且无历史价值的文档移到本地 `temp/`，保留原目录结构。
3. 对照同一运行号检查请求、派工、工具、交付、账本和界面。记录受测提交或内容指纹、正反例、场景覆盖、未测项与回退，按节点只双推 `optimize`。未解决的组合失败要回到相关节点。
4. 收口时重跑完整验证及独立的 Super 浏览器和桌面旅程。分别标明本地替身、真实隔离、真实模型及平台，保留未满足条件。禁止把单测总数当作整条链路的通过证据。

## O01 工作台取长补短子节点

Orca 报告只作为交互参考，现有 WB、PD、OWA、Runtime 和结算协议继续是唯一事实来源。下列子节点只做工作台投影和组合验收，不另建会话、任务或授权状态机。

| 子节点 | 目标 | 保留的现有能力 | 验收重点 |
| --- | --- | --- | --- |
| O01-A 状态与 Needs You | 统一 Main、Worker、Subagent 的 Working、Needs You、Done、Failed、Idle 只读徽标，带来源会话、Worker、运行号和下一步 | `session-directory`、`team-activity`、`receipt`、现有失败分类与审批门禁 | 状态映射、介入原因、刷新/重开不伪造成功、键盘和窄屏 |
| O01-B 消息与工具链 | 保持 Markdown、资源预览、时间/复制和工具逐次展开，补齐实时到完成折叠的统一投影 | `conversation`、`worker-chat`、`tool-activity`、Main/Worker 轨迹分流 | 主会话只显示调度、Worker 显示自身和 Subagent、失败分类和隐私 |
| O01-C 派工可见性 | 将已有 Run、Task、Dispatch、Worker、Message、Decision Gate 事实投影到工作台 | OWA/PD/RT 查询与 `mainRecords`，不复制记录 | 四元组关联、迟到回报、并发/依赖、Main 最终总结只引用已核对结果 |
| O01-D Diff 与反馈 | 统一文件树、总增删、基准、行级反馈和批量回 Worker | `change-tree`、`changes`、approval、writeback、undo | 大文件、未跟踪文件、图片、冲突、未知效果不伪造成功 |
| O01-E 工作区恢复 | 统一 Tab/Pane/焦点/选中会话的项目级恢复，区分界面恢复与执行结果 | `workspace-layout`、`pane-layout`、项目设置 | 刷新、重启、切项目和离线恢复，不能把布局恢复当任务成功 |

每个子节点单独提交和双仓推送。先实现 O01-A，再按 A→E 顺序推进。只有跨协议缺口才修改 WB 契约，并同步 ADR、兼容迁移和允许/拒绝测试。

## O10 长期推进子节点

O10 延续现有协议和安全边界，不新增平行状态机。代码重构只在开发线上进行，微内核、沙盒和前六阶段技术快照保持冻结。

| 子节点 | 目标 | 当前状态 |
| --- | --- | --- |
| O10-A Worker 模块观察与连续编辑 | 将读取回执、候选提案、工具参数、模型视图和进度判定拆成独立模块。每次读取绑定调用 ID、路径、UTF-8 字节页、摘要和当前版本。支持 CRLF、BOM、跨页和连续精确编辑 | 本节点已实现，见 [ADR-369](../decisions/README.md#adr-369-worker-模块观察与连续编辑)，本机回归通过 |
| O10-B 长程运行与跨窗口恢复 | 继续核对分段预算、模型中断、队列、续租、未知用量和重启后的原始事实。长程继续必须由已结算证据触发，不能凭展示状态重放 | 分段接续、Runtime 批次职责拆分和 [Worker 取消与原会话恢复](../acceptance/OPTIMIZATION.md#o10-b-worker-取消与原会话恢复)已实现。[迟到回执与并发名额](../acceptance/OPTIMIZATION.md#o10-b-迟到回执与并发名额)已复验。[跨段本地时限与批次事实](../acceptance/OPTIMIZATION.md#o10-b-跨段本地时限与批次事实)已修复并复验。[受管任务总额度](../acceptance/OPTIMIZATION.md#o10-b-受管任务总额度)和[整轮计价与超支恢复](../acceptance/OPTIMIZATION.md#o07-与-o10-b-整轮计价和超支恢复)已完成本机复验。`continueOnLimit` 同时识别步数和工具窗口，已结算的受管任务可以在本地段时限到期后沿用分配租期续接。整日实机、真实供应商和跨平台仍未取证 |
| O10-C 真实执行与平台组合 | 在专用 Linux 隔离、macOS、Windows、Linux 桌面和真实供应商上复验同一 Super 的空目录开发、跨模块续改、失败恢复和交付 | [专用 Linux ARM64 和本机前台已复验](../acceptance/OPTIMIZATION.md#o09-与-o10-c-专用客机和桌面复验)，[客机同步与构建清单](../acceptance/OPTIMIZATION.md#o10-c-客机同步与构建清单)已复验，[4,608 文件长路径复验通过](../acceptance/OPTIMIZATION.md#o07-大型工程工具说明)，[Windows 原生首次启动与隔离](../acceptance/OPTIMIZATION.md#o08-windows-原生首次启动与隔离)已接入 Windows runner，[Windows 原生专项](../acceptance/OPTIMIZATION.md#o08-与-o09-windows-原生工作台复验)已通过并核对本地测试包。[本轮复验](../acceptance/OPTIMIZATION.md#o09-与-o10-c-原生路径调整后复验)覆盖大工程、提前报完工和七种语言。[Ubuntu x64 隔离与扩展](../acceptance/OPTIMIZATION.md#o03-专用-linux-x64-产品与扩展)已通过。真实供应商、安装后图形交互和整日运行仍待验 |
| O10-D 文档与仓库减负 | 仅把确认无引用、无历史证据的旧文档移到被忽略的 `temp/`，保留协议、验收、快照和决策记录。每次移动先跑链接和范围检查 | 未发现可安全归档项，继续按节点审计 |
