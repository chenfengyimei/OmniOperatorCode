# 全链路优化与重构

**当前进度 · 2027-01-02（UTC）**　已恢复持续审计。开发在 `optimize` 进行，每个节点同步两端的 `optimize`、`main`。`dev` 和历史快照保留原指向。本轮全仓基线与后续目标见 [O10-CR](../acceptance/OPTIMIZATION.md#o10-cr-全仓审计基线与持续目标)。最新职责拆分见 [O10-CT](../acceptance/OPTIMIZATION.md#o10-ct-worker-模型流职责拆分)。[按组件查看](#组件与组合用例) · [接续检查](#如何续接) · [长期子节点](#o10-长期推进子节点)

起点为 `snapshot/pre-optimize-81acf23`，工作分支为 `optimize`。范围依据[架构依赖表](../architecture/DEPENDENCIES.md)、[第八阶段](PHASE8.md)和 [ADR-319](../decisions/README.md#adr-319-全链路优化分支与证据)。[逐项验证记录](../acceptance/OPTIMIZATION.md)区分当前实测、历史结果和待测项。各阶段原验收结论保持原样。

## 范围与进度

[O10-DC 长程任务存储与续接](../acceptance/OPTIMIZATION.md#o10-dc-长程任务存储与续接) 已优化内存与 SQLite 的重复审核和复制，核实 513 个实际提交键与持久化记录一致。后续核查三平台全仓复验、并行工具恢复与 Super 跨模块交付。

[O10-DB 日报 Worker 迟到回报与来源修订](../acceptance/OPTIMIZATION.md#o10-db-日报-worker-迟到回报与来源修订) 已修复旧网址/日报回报在来源修订后误结算新任务的竞态，并补齐项目、来源、授信和修订核对。

[O10-DA 网址任务提交后的完成恢复](../acceptance/OPTIMIZATION.md#o10-da-网址任务提交后的完成恢复) 已修复网址投递已提交但完成标记丢失时的重启误报，按不可变收件键恢复且不重复抓取。

[O10-CZ 渠道重建后的历史通知与重复投递](../acceptance/OPTIMIZATION.md#o10-cz-渠道重建后的历史通知与重复投递) 已复验旧回执、重复签名与路由归属。

[O10-CY 外部渠道在线凭据撤销](../acceptance/OPTIMIZATION.md#o10-cy-外部渠道在线凭据撤销) 已补验凭据删除、轮换、共享端口和监听期间撤权。

[O10-CW 审批截止与投影统一](../acceptance/OPTIMIZATION.md#o10-cw-审批截止与投影统一) 已统一 Main、工作台、看板、工具轨迹和原生 approvals API 的实际决定截止时间，并用 SQLite 运行索引读取未决审批。达到截止时间后隐藏待办，调度器按持久化顺序一次结算。下一项继续检查长期事件和外部渠道投影的分页开销。

[O10-CV 暂停与恢复并发提额](../acceptance/OPTIMIZATION.md#o10-cv-暂停与恢复并发提额) 已核对原截止时间、恢复版本、过期回退和决定回执。下一项核对待审批查询的顺序、开工期限、待办提醒与长历史开销。

[O10-CU 已有空文件的首次写入](../acceptance/OPTIMIZATION.md#o10-cu-已有空文件的首次写入) 已打通工作区读取、自动和手动配置、Worker 编辑、独立复验、写回恢复与撤销。

[O10-CN 跨段续接组合回归](../acceptance/OPTIMIZATION.md#o10-cn-跨段续接组合回归) 已补充 513 个工具步骤的受管 Worker 长程回归，核对多段续接不会重复提交已结算工具，最终状态和用量可恢复。

[O10-CO 全仓回归与 Node 版本门禁](../acceptance/OPTIMIZATION.md#o10-co-全仓回归与-node-版本门禁) 已统一 Web 启动器与产品守护进程的源码 Node 24 小版本判定，并补充两入口的门禁回归。正式桌面包继续固定 Node 24.16.0。

[O10-CP 生产组合专项回归](../acceptance/OPTIMIZATION.md#o10-cp-生产组合专项回归) 已补跑默认 `verify` 之外的工程、Worker、插件、恢复、外部事件、OWA 与大型工作台组合，并明确离线/回环证据不能替代实网和三平台专项。

[O10-CQ 产品声明基线与公开门禁同步](../acceptance/OPTIMIZATION.md#o10-cq-产品声明基线与公开门禁同步) 已补齐守护进程 Node 门禁导出后的产品声明指纹，避免干净构建与历史生成物不一致时把完整验证卡在产品 API 检查。

[O10-CL 持久化大文件分页与恢复](../acceptance/OPTIMIZATION.md#o10-cl-持久化大文件分页与恢复) 候选、交付意图和撤销记录按编码字节分页，完整恢复和缺页核查通过。

[O10-CM 大工程 Worker 分组安全](../acceptance/OPTIMIZATION.md#o10-cm-大工程-worker-分组安全) 以循环方式完成模块分组和所有权深度计算。65,536 文件的分组保持保序，避免展开参数造成调用栈错误。

[O10-CK 密封输入与平台校验](../acceptance/OPTIMIZATION.md#o10-ck-密封输入与平台校验) 实际密封并校验 65,536 份空文件，修改其中一份后拒绝复用。

[O10-CJ 首次载入与恢复校验](../acceptance/OPTIMIZATION.md#o10-cj-首次载入与恢复校验) 统一密封快照的首次载入和续读，已授权文件树决定可接受的落盘内容。

[O10-CI 工程容量与快照编码](../acceptance/OPTIMIZATION.md#o10-ci-工程容量与快照编码) 修复大文件转义时的单字符串限制。独立 Main 流程复跑通过。

[O10-CH 本地基线与演示核对](../acceptance/OPTIMIZATION.md#o10-ch-本地基线与演示核对) 复核架构清单、三模块续改、反馈和事件入口。

O10-CA 至 O10-CG 的容量、外部事件、插件、恢复、签名和终端结果见[边界收口计划](BOUNDARY-CLOSURE.md#节点状态)与[剩余风险](../risks/BOUNDARY-CLOSURE.md)。

O10-CR [全仓审计基线与持续目标](../acceptance/OPTIMIZATION.md#o10-cr-全仓审计基线与持续目标) 已完成。O10-CS [共享供应商配置职责拆分](../acceptance/OPTIMIZATION.md#o10-cs-共享供应商配置职责拆分) 已完成，继续按 CR-1 逐个提取高耦合宿主职责。该节点只记录当前可复现证据和下一轮的优先顺序，不把离线、回环或模拟结果写成真实平台完成。

O10-CT [Worker 模型流职责拆分](../acceptance/OPTIMIZATION.md#o10-ct-worker-模型流职责拆分) 已完成。完整响应收集和 Markdown JSON 展示投影移到独立纯模块，原 Worker 入口保持兼容，新增完整/拒绝帧回归。下一步继续按职责审计 `runs.ts`、`workbench.tsx` 和 Sandbox 入口，不扩大协议或安全边界。

O10-CX [外部渠道删除与重建](../acceptance/OPTIMIZATION.md#o10-cx-外部渠道删除与重建) 已完成。删除来源保留拒绝墓碑，避免旧 SDK 回退到默认 Webhook。创建同一 `kind + source` 时只清理同授信的删除墓碑，重新分配路径并验证新身份、签名和收件历史。下一项继续审计运行中事件的跨进程恢复与长期分页，不扩大协议或安全边界。

[O10-BZ](../acceptance/OPTIMIZATION.md#o10-bz-三平台与专用执行端复验) 三平台与专用执行端复验。`a055fce7` 的 macOS 26 ARM64、Windows Server 2025 x64、Ubuntu 24.04 x64 均通过全仓检查。专用 Ubuntu 和 Windows 安装另有实测。保留本机隔离初始化偶发失败记录。

[O10-BY](../acceptance/OPTIMIZATION.md#o10-by-当前桌面包的交互与权限复验) 当前桌面包的交互与权限复验。扫描、隐私审批、消息内容、键盘、焦点、ARCS 登记、草稿回执和启动撤权在源码及当前包上通过。复验包内组件的本地升级、回滚与卸载。

[O10-BX](../acceptance/OPTIMIZATION.md#o10-bx-本轮全链路收尾复验) 本轮全链路收尾复验。同一 Super 从空目录开发、跨模块续改及失联恢复通过本地回环测试。当前 App 与源码共用工作台验收。Windows 安装专项通过，首轮 Linux 存储测试超时已在本机修正，远端复验另记。

[O10-BW](../acceptance/OPTIMIZATION.md#o10-bw-空项目的讨论与开发分流) 空项目的讨论与开发分流。Super 可直接讨论方案、聊实现策略，无需准备构建环境。有后续编辑或执行要求的消息继续进入开发预检。

[O10-BV](../acceptance/OPTIMIZATION.md#o10-bv-按项目余额结算会话用量) 按项目余额结算会话用量。修复手动限额下还有余额却提示模型连接中断的问题。原 Super 跨桌面版本续发，自动默认和手动上限两组均复验。

[O10-BU](../acceptance/OPTIMIZATION.md#o10-bu-桌面预算跨版本迁移回归) 桌面预算跨版本迁移回归。用独立临时档案把旧桌面包交给新包接续，确认旧版自动写入的 100 万 Token 和 1 美元在无在途任务时升级为 `0/0`，主动保存过的上限和同一 Super 历史保持不变。

[O10-BT](../acceptance/OPTIMIZATION.md#o10-bt-会话通知与接收记录定位) 会话通知与接收记录定位。Super 与 Worker 可从通知打开对应的原始收件。长正文预览检索命中段落，按需展开和收起。

[O10-BS](../acceptance/OPTIMIZATION.md#o10-bs-订阅通知和日报的窗口适配) 订阅通知和日报的窗口适配。同一投递按接收者实际窗口分发，保留已保存正文。日报共享网页和订阅摘要空间，标注缺失数量。

[O10-BR](../acceptance/OPTIMIZATION.md#o10-br-小窗口与并发预算预留) 小窗口与并发预算预留。项目 Token 与费用继续默认不限。首笔预留最多一个上下文窗口，长任务只追加缺口。固定额度的子任务被拒绝时不再占用其他会话可用的余额。

[O10-BQ](../acceptance/OPTIMIZATION.md#o10-bq-分批派工的续接记录) 分批派工的续接记录。同一需求分批保存时，主会话和 Worker 显示已核实的转交，可逐批查看下一次派工。原批的回报数保持不变。

[O10-BP](../acceptance/OPTIMIZATION.md#o10-bp-事件滞后时的派工回报) 事件滞后时的派工回报。共用工作台在任务结束时重新核对本次派工。同一 Super 分三批保存并跨页重开后，已回报人数与宿主记录相符。

[O10-BO](../acceptance/OPTIMIZATION.md#o10-bo-长会话查询与项目余额) 长会话查询与项目余额。将会话分页从审批快照采集逻辑中拆出。只读试算同时考虑已选窗口、用户设置的上限、其他会话的预留与未确认用量。

[O10-BN](../acceptance/OPTIMIZATION.md#o10-bn-信息源摘要与订阅分页) 信息源摘要与订阅分页。Main 和 Worker 可以先查可见订阅人数，再按来源读取长配置和订阅明细。按模型窗口保留下一条未读位置。

[O10-BM](../acceptance/OPTIMIZATION.md#o10-bm-小窗口续读外部事件) 小窗口续读外部事件。按单次请求可用空间返回正文、接收者和 PR 处理记录，保留未读位置。已复验零上限项目查询长留言和小窗口下的派工。

[O10-BL](../acceptance/OPTIMIZATION.md#o10-bl-外部事件中的-pr-审查与测试) 外部事件中的 PR 审查与测试。按来源状态快速筛选。GitHub 和 Gitee 的实际收件会话可发起本地差异审查、隔离测试和合并建议，在接收记录逐项查看结果。未向远端写入。

[O10-BK](../acceptance/OPTIMIZATION.md#o10-bk-小窗口保留已授权的查询工具) 小窗口保留已授权的查询工具。按角色和本轮任务缩短工具说明。在 8,192 上下文完成事件分页查询，并用同一个 macOS 本地包复核新装和旧预算升级。补测调整估算单价后项目仍不限额。

[O10-BJ](../acceptance/OPTIMIZATION.md#o10-bj-按订阅和处理进度查询外部事件) 按订阅和处理进度查询外部事件。从 Main 查询代码拆出外部检索。按批准时的接收者和处理进度查询历史，Worker 只看自身的实际投递。

[O10-BI](../acceptance/OPTIMIZATION.md#o10-bi-不限额项目的连续查询与桌面预算) 不限额项目的连续查询与桌面预算。查询到达上下文边界时移出旧的完整只读批次。打包桌面端分别复验新项目和旧自动限额升级。

[O10-BH](../acceptance/OPTIMIZATION.md#o10-bh-查询审批恢复与多词检索) 查询审批恢复与多词检索。按原审批恢复消息、历史和查询快照，工作台和 Agent 可跨字段检索同一条外部记录。

[O10-BG](../acceptance/OPTIMIZATION.md#o10-bg-main-委托-worker-创建外部信息源) Main 委托 Worker 创建外部信息源。新增受授权的 delegate_external_source 工具。Super 在外部事件管理轮次可以把来源配置交给独立 Worker，Worker 只返回受限配置提案，宿主复用原有来源校验和凭据门禁在同一事务写入来源，并返回真实来源、Worker 会话和运行标识。主会话可以在同轮继续订阅、查询和总结。工作台工具链显示派工和回执，按钮打开真实 Worker 会话。审批快照改为让用户消息保持末尾，修复带查询快照时审批卡无法核对的问题。

[O10-BF](../acceptance/OPTIMIZATION.md#o10-bf-项目预算与审批金额显示) 项目预算与审批金额显示。Web 和桌面工作台按美元显示估算费用、费用上限和每百万 Token 费率。用量按已结算、已预留和未确认分列，两项累计上限为 0 时均显示不限。

[O10-BE](../acceptance/OPTIMIZATION.md#o10-be-长程项目用量增量汇总) 长程项目用量增量汇总。项目首次读取用量时逐条汇总，后续只处理变化的账单。重启、回滚和其他连接提交后从原始记录重建。

[O10-BD](../acceptance/OPTIMIZATION.md#o10-bd-主会话续聊与累计用量复验) 主会话续聊与累计用量复验。同一 Super 刷新续聊和三 Worker 跨模块续改都跨过旧的累计上限。进度询问和继续讨论方案可以直接发送。

[O10-BC](../acceptance/OPTIMIZATION.md#o10-bc-只读分析按上下文分页) 只读分析按上下文分页。只读源码可分成多条消息随同一请求送达，保留完整问题、各文件的行号和原有批准范围。

[O10-BB](../acceptance/OPTIMIZATION.md#o10-bb-社区事件与提交查询) 社区事件与提交查询。共用工作台与获准会话可以按仓库、提交和主题查找 GitHub 与 Gitee 回调，分开显示远端结果和本机投递。

[O10-BA](../acceptance/OPTIMIZATION.md#o10-ba-终端工具目录与只读命令路由) 终端工具目录与只读命令路由。直接输入已登记的终端命令时进入只读执行，工具清单与单独版本查询无需附带开发文件。

[O10-AZ](../acceptance/OPTIMIZATION.md#o10-az-模块会话引导与回复空间) 模块会话引导与回复空间。追加要求按模块当前持有的额度调整回复长度，保留完整引导和有序队列。

[O10-AY](../acceptance/OPTIMIZATION.md#o10-ay-大目录检索与收件位置恢复) 大目录检索与收件位置恢复。共用工作台支持多词检索、当前会话订阅筛选和从大目录中按标识选择，切回接收记录保留已读位置。

[O10-AX](../acceptance/OPTIMIZATION.md#o10-ax-外部事件回执与同轮查询) 外部事件回执与同轮查询。同一轮只把 Main 自己成功修改的来源和订阅叠加到原目录，等价参数复用同一回执。

### 组件与组合用例

每个组件有一个主审节点。组合用例跨节点复验同一份事实。发现阻断时先复现并修复，再回到未完成项。记录中的“基线”仅说明该提交当时的结果。

| 编号 | 边界 | 组件 | 必须验证的组合与反例 | 进度 |
| --- | --- | --- | --- | --- |
| O00 | 快照与范围 | testing, tests | 双端快照、干净导出、故障探针、引用核对及 Super 基线 | 已建立基线，浏览器失败转 O01 |
| O01 | 共用工作台 | workbench-client, workbench-ui, web-ui | 多会话与多 Worker 并发、跨页、审批、暂停、失败和恢复，刷新后状态与宿主一致 | [O01-A 状态与 Needs You 已实现](../acceptance/OPTIMIZATION.md#o01-a-状态与-needs-you-投影)，[O01-B 消息与工具链已实现](../acceptance/OPTIMIZATION.md#o01-b-消息与工具链)，[实时调用接续已复验](../acceptance/OPTIMIZATION.md#o01-b-实时调用接续)，[活动与复用已复验](../acceptance/OPTIMIZATION.md#o01-会话目录活动状态与复用)，[延迟发送已复验](../acceptance/OPTIMIZATION.md#o01-延迟检查与发送)，[首次配置回执与发送已修复](../acceptance/OPTIMIZATION.md#o01-与-o08-首次配置回执)，[独立评审预检和断流恢复已复验](../acceptance/OPTIMIZATION.md#o01-与-o07-独立评审预检和断流恢复)，[共用会话已拆分](../acceptance/OPTIMIZATION.md#o01-共用会话拆分)，[O01-C 调度与会话已复验](../acceptance/OPTIMIZATION.md#o01-c-调度记录与会话定位)，[O01-D 变更与反馈已复验](../acceptance/OPTIMIZATION.md#o01-d-变更与反馈)，[O01-E 工作区恢复已复验](../acceptance/OPTIMIZATION.md#o01-e-工作区恢复)，[前台窗口与隔离剪贴板已复验](../acceptance/OPTIMIZATION.md#o09-与-o10-c-专用客机和桌面复验)，系统剪贴板写入未测 |
| O02 | 微内核与协议 | protocols, contracts, core, services, sdk, storage, diagnostics, platform, composition | P01–20 和 K16，重入、租约过期、审计、断电、双请求与恢复，未知写入不重放 | [消息确认与恢复已修正](../acceptance/OPTIMIZATION.md#o02-持久消息与恢复)，[授权与执行本机回归通过](../acceptance/OPTIMIZATION.md#o02-授权派工和结算)，[协调账本唤醒已修复](../acceptance/OPTIMIZATION.md#o02-协调账本与三平台检查)，容器组合转 O03 |
| O03 | 隔离与执行 | execution, sb-contracts, sb-policy, sb-core, sb-workspace, sb-process, sb-resources, sb-network, sb-credentials, sb-recovery, sb-providers, sb-sdk | SB、P15、命令树、网络和凭证撤销、资源耗尽与停止证明，真实隔离单列 | [启动前拒绝和回收已修正](../acceptance/OPTIMIZATION.md#o03-启动前拒绝与回收)，[Windows 作业监督](../acceptance/OPTIMIZATION.md#o03-windows-作业监督)已接入专用 smoke，[Windows 原生专项](../acceptance/OPTIMIZATION.md#o08-与-o09-windows-原生工作台复验)已验证并发、撤权与 PowerShell，[专用 Linux x64 产品与扩展复验](../acceptance/OPTIMIZATION.md#o03-专用-linux-x64-产品与扩展)和[修复后的跨平台复验](../acceptance/OPTIMIZATION.md#o03-与-o10-c-windows-修复后的跨平台复验)分列，[工程命令复验](../acceptance/OPTIMIZATION.md#o03-与-o06-工程命令复验)覆盖 O04、O06、O07、O09，[隔离命令工具链](../acceptance/OPTIMIZATION.md#o03-与-o06-隔离命令工具链) |
| O04 | 长程运行 | rt-contracts, rt-core, rt-session, rt-events, rt-persistence, rt-model, rt-gateway, rt-providers, rt-context, rt-budget, rt-tools, rt-adapters, rt-loop, rt-recovery, rt-worker, rt-sdk, rt-composition | RT、模型流、上下文、排队和引导、工具错误、额度结算、未知用量与中断接续 | [模型拒绝与重发已复验](../acceptance/OPTIMIZATION.md#o04-模型拒绝与计量)，[并发与工作目录已复验](../acceptance/OPTIMIZATION.md#o04-与-o05-受管并发与-main-响应)，[供应商目录已拆分](../acceptance/OPTIMIZATION.md#o04-供应商目录)，[共享设置供应商目录职责拆分](../acceptance/OPTIMIZATION.md#o10-a-共享供应商目录职责拆分)，[模型私有回传已修正](../acceptance/OPTIMIZATION.md#o04-模型工具批次的私有回传)，[长会话摘要已复验](../acceptance/OPTIMIZATION.md#o04-长会话增量摘要)，[模型中断接续已复验](../acceptance/OPTIMIZATION.md#o04-模型结算时进程中断)，[逆序回执与长路径已复验](../acceptance/OPTIMIZATION.md#o04-回执与长路径)，[可选工具参数纠正](../acceptance/OPTIMIZATION.md#o04-可选工具参数纠正)，产品历史转 O07 |
| O05 | 协调与协作 | ow-contracts, ar-contracts, project-store, owa-core, arcs-core, arcs-sdk, contract-governance, acceptance-governance, owa-adapters, owa-sdk, owa-composition | OW、AR、任务依赖、并发、复用、跨模块接口、超时迟报和人工介入 | [满载咨询与审批唤醒已复验](../acceptance/OPTIMIZATION.md#o04-与-o05-受管并发与-main-响应)，[Main 中断与新问题已复验](../acceptance/OPTIMIZATION.md#o05-main-中断与后续会话)，[自动修正已复验](../acceptance/OPTIMIZATION.md#o05-自动修正与重复派工)，[接管与旧代已复验](../acceptance/OPTIMIZATION.md#o05-worker-接管与旧代)，[大计划与中文目标已复验](../acceptance/OPTIMIZATION.md#o05-大计划与中文长目标)，[汇总已复验](../acceptance/OPTIMIZATION.md#o05-计划索引与汇总)，[调度容量与介入已复验](../acceptance/OPTIMIZATION.md#o05-调度容量和介入恢复)，[协作消息已复验](../acceptance/OPTIMIZATION.md#o05-协作消息与回执)，[关系与依赖已复验](../acceptance/OPTIMIZATION.md#o05-关系修订与依赖就绪)，[协商与联合交付已复验](../acceptance/OPTIMIZATION.md#o05-协商终态与联合交付)，[跨窗口派工已复验](../acceptance/OPTIMIZATION.md#o05-与-o07-跨窗口派工)，[同目录分工已复验](../acceptance/OPTIMIZATION.md#o05-与-o07-同目录分工)，[Windows 离线重启已通过](../acceptance/OPTIMIZATION.md#o05-三端检查复验)，[接管故障注入已调整](../acceptance/OPTIMIZATION.md#o05-接管子进程和两次重开)，[接管复验通过，回环与协作已分组](../acceptance/OPTIMIZATION.md#o05-与-o10-c-三平台接管和模型回环)，跨层复验转 O07、O09 |
| O06 | 工程、模型与插件 | md-contracts, ex-contracts, cp-contracts, ex-core, ex-market-contracts, ex-market-core, ex-market-sdk, cp-core, md-core, md-providers, engineering-host, cp-intelligence, git-governance, test-governance, coding-pack | MD、EX、market、CP，插件撤权、候选完整性、多语言测试、部分成功和冲突回滚 | [市场与撤销复验](../acceptance/OPTIMIZATION.md#o06-市场安装和目录撤销)，[依赖与技能已复验](../acceptance/OPTIMIZATION.md#o06-扩展依赖与技能撤销)，[MCP 已复验](../acceptance/OPTIMIZATION.md#o06-mcp-目录和长连接)，[原生模型批次已复验](../acceptance/OPTIMIZATION.md#o04-与-o06-模型请求中的并行回执)，[模型路由与结算已复验](../acceptance/OPTIMIZATION.md#o06-模型路由凭证和结算)，[工程路径和写回已复验](../acceptance/OPTIMIZATION.md#o06-与-o07-工程路径和写回)，[工程输入复验已拆分](../acceptance/OPTIMIZATION.md#o06-与-o07-工程输入复验)，[编辑后扩展回执](../acceptance/OPTIMIZATION.md#o06-与-o10-c-编辑后扩展回执)已通过专用 ARM64 客机验证，跨层渠道待复核，[模块和子代理命令纠正](../acceptance/OPTIMIZATION.md#o06-与-o07-模块和子代理命令纠正) |
| O07 | 产品宿主与渠道 | pd-contracts, product-core, product-delivery, product-store, product-host, product-transport, product-api, product-daemon, product-sdk, omnicode | PD、Webhook、IPC、守护进程、Main 派工到 Worker 和子代理、批次交付、去重、续聊与总结 | [Webhook 与 Main 查询边界已修复](../acceptance/OPTIMIZATION.md#o07-webhook-与-main-查询边界)，[守护进程生命周期与迟到回包已修复](../acceptance/OPTIMIZATION.md#o07-守护进程生命周期与迟到回包)，[Worker 模型失败分类已回传](../acceptance/OPTIMIZATION.md#o07-worker-模型失败分类回传)，[派工、续聊和总结已做本机组合复验](../acceptance/OPTIMIZATION.md#o07-mainworkersubagent-组合复验)，[终端协作已复验](../acceptance/OPTIMIZATION.md#o07-与-o09-终端协作复验)，[并行查询与答复已复验](../acceptance/OPTIMIZATION.md#o07-main-并行查询与答复)，[Worker 进度和候选版本已复验](../acceptance/OPTIMIZATION.md#o07-worker-进度与候选版本)，[路径冲突和写回已复验](../acceptance/OPTIMIZATION.md#o06-与-o07-工程路径和写回)，[跨窗口准入已复验](../acceptance/OPTIMIZATION.md#o05-与-o07-跨窗口派工)，[工程输入复验已拆分](../acceptance/OPTIMIZATION.md#o06-与-o07-工程输入复验)，[同目录分工已复验](../acceptance/OPTIMIZATION.md#o05-与-o07-同目录分工)，[256 个文件写回和撤销已复验](../acceptance/OPTIMIZATION.md#o07-批量写回与撤销)，[带引用的消息已复验](../acceptance/OPTIMIZATION.md#o07-队列引用与实时引导)，[Main 总结与并发计量已复验](../acceptance/OPTIMIZATION.md#o04-与-o07-供应商拒绝和整轮计量)，[模型终态与交付证据已复验](../acceptance/OPTIMIZATION.md#o07-并发事件与模型终态)，[长历史调度已复验](../acceptance/OPTIMIZATION.md#o07-长历史与调度读取)，[会话搜索与工作台读取已复验](../acceptance/OPTIMIZATION.md#o07-会话搜索与工作台读取)，[工程装配与异常释放已复验](../acceptance/OPTIMIZATION.md#o07-工程装配和异常释放)，[工程回执归属与停止证据已复验](../acceptance/OPTIMIZATION.md#o07-工程回执归属与停止证据)，[终端和真实模型纠错已复验](../acceptance/OPTIMIZATION.md#o07-终端和真实模型纠错)，更大规模与实网渠道仍需取证 |
| O08 | 网关与桌面 | wb-contracts, web-gateway, app-shell | WB、App Host、配对、重连、外壳重启与离线，跨项目和过期游标拒绝 | [App 恢复冒烟已修正并通过](../acceptance/OPTIMIZATION.md#o08-app-恢复冒烟选择器)，[网关与桌面组合复验](../acceptance/OPTIMIZATION.md#o08-网关与桌面组合复验) 已通过，[默认工作区登记中断与安装后续聊](../acceptance/OPTIMIZATION.md#o08-默认工作区登记中断与安装后续聊)已复验，[开窗与本机握手已复验](../acceptance/OPTIMIZATION.md#o07-与-o08-窗口与连接故障注入)，[Windows 后台启动](../acceptance/OPTIMIZATION.md#o08-windows-后台进程与控制台)已修正，[Windows 原生首次启动与隔离](../acceptance/OPTIMIZATION.md#o08-windows-原生首次启动与隔离)已接入 CI，[首次配置和原生选择](../acceptance/OPTIMIZATION.md#o08-首次配置和原生选择)已完成本机回归，[Windows 原生专项](../acceptance/OPTIMIZATION.md#o08-与-o09-windows-原生工作台复验)已通过，[三端矩阵与 macOS 成品目录](../acceptance/OPTIMIZATION.md#o08-三端矩阵与-macos-成品目录)已复验，[默认工作区撤权](../acceptance/OPTIMIZATION.md#o08-默认工作区与主动撤权)已修复，[一次性入口路径](../acceptance/OPTIMIZATION.md#o08-桌面一次性入口路径)已修复并在本机回归，[原生环境自动修复](../acceptance/OPTIMIZATION.md#o08-windows-自动修复)、[首次配置的安装包复验](../acceptance/OPTIMIZATION.md#首次配置的安装包复验)和[Windows 安装、重启及修复](../acceptance/OPTIMIZATION.md#windows-安装与修复实测)已通过，三平台安装向导的逐屏交互仍待取证，[WB 1.45 终端切换与手动授权](../acceptance/OPTIMIZATION.md#o07-与-o08-终端切换与手动授权) |
| O09 | 同一个 Super 的完整旅程 | — | 空目录到可运行的前后端与可视化，原会话跨模块续改，故障、复验、写回、撤销、总结与重启 | [同一个 Super 完整旅程](../acceptance/OPTIMIZATION.md#o09-同一个-super-的完整旅程复验) 已通过本机合成链路，[专用客机续改及故障复验](../acceptance/OPTIMIZATION.md#o09-与-o10-c-原生路径调整后复验)已通过，[Windows 原生专项](../acceptance/OPTIMIZATION.md#o08-与-o09-windows-原生工作台复验)已验证首条消息至写回，[macOS 成品多模块开发与恢复](../acceptance/OPTIMIZATION.md#o09-成品桌面多模块开发与恢复)已通过，[桌面恢复和本地推理](../acceptance/OPTIMIZATION.md#o09-与-o10-c-桌面恢复与本地推理)已分项复验，外部模型、整日长测和三平台完整旅程仍待取证 |
| O10 | 全链路模块化与长程复核 | — | 在不改变公开协议的前提下拆分高耦合生产模块，绑定跨窗口观察、失败原因、候选版本和发行清单，继续复核长程接续、真实模型、真实隔离和三平台 | O10-A Worker 模块观察与连续编辑已实现并记录。O10-B 已实现受管分段接续、Runtime 批次拆分、基础 Worker 失败重试/释放、Agent 关闭再接入以及结案状态门禁和有序关闭。工程计划职责已从 product-host 执行入口拆分并完成受信边界复验，见 [ADR-396](../decisions/README.md#adr-396-工程计划职责拆分与受信入口复验)。工程验证器已继续从执行装配中拆出并完成回执回归，见 [ADR-397](../decisions/README.md#adr-397-工程验证器职责拆分与回执完整性)。运行状态持久化与转换已提取为受信生命周期适配器，见 [ADR-398](../decisions/README.md#adr-398-运行状态生命周期适配器)。Worker 观察和批次准入的纯计算已提取并完成单元回归，见 [ADR-399](../decisions/README.md#adr-399-worker-团队观察与准入适配器)。共享设置中的供应商目录纯投影已提取并完成 Web 回归，见 [ADR-400](../decisions/README.md#adr-400-共享设置供应商目录职责拆分)。O10-AQ 已将项目累计 Token/费用默认改为不限，并完成旧默认迁移、跨窗口扩展结算和 Web 回归，见 [ADR-440](../decisions/README.md#adr-440-项目预算默认不限与跨窗口结算)。O10-AR 已将无显式配置的通用 Runtime 默认提高到协议上界，见 [ADR-441](../decisions/README.md#adr-441-通用运行时默认开放)。O10-AS 已在 WB 1.49 验证 1,024 条待处理运行、整队排序和满队列草稿保留，见 [ADR-442](../decisions/README.md#adr-442-长消息队列容量)。O10-AU 已完成模型输出按上下文和剩余额度适配，见 [ADR-444](../decisions/README.md#adr-444-模型输出按上下文和剩余额度适配)。O10-AV 已移除只读分析的旧 8 文件/8 MiB 提示并以候选容量为准，见 [ADR-445](../decisions/README.md#adr-445-只读分析容量对齐)。首次构建回执恢复已覆盖完整工作台请求周期，见 [ADR-401](../decisions/README.md#adr-401-首次构建回执的完整请求周期恢复) 与 [ADR-403](../decisions/README.md#adr-403-回执读取信号配置未决分类与大模块工具投影)。自动配置待决记录已按授信代次隔离，见 [ADR-402](../decisions/README.md#adr-402-自动配置待决记录按授信代次隔离)。O10-C 已完成本机工作台、ARCS、模块恢复和 App 短链复验，见 [O10-C 组合短链复验](../acceptance/OPTIMIZATION.md#o10-c-组合短链复验)。[本轮复验](../acceptance/OPTIMIZATION.md#o10-bx-本轮全链路收尾复验)核对了 259 份 Markdown，未发现需要归档的失效入口。真实供应商、消费版 Windows、原生 Linux 图形桌面、整日运行和物理断电仍待取证 |

## 如何续接

1. 核对当前分支与快照。运行 `pnpm run audit:scope` 核对已纳入 Git 的文件，新增文件先暂存。运行 `node scripts/optimization-audit.mjs --json` 可查看各组件的源码、Schema、锁文件和文档入链。WB 的 TypeScript Schema、版本子入口和跨包消费者另按协议索引走查。
2. 按节点读入口、调用者、写入权和失败分支。先保留复现或特征测试。千行文件是复核线索，按职责提取可独立测试的模块，生成物回到源定义。只将确认失效、无引用且无历史价值的文档移到本地 `temp/`，保留原目录结构。
3. 对照同一运行号检查请求、派工、工具、交付、账本和界面。记录受测提交或内容指纹、正反例、场景覆盖、未测项与回退，按节点把同一提交同步到 GitHub 和 Gitee 的 `optimize` 与 `main`。未解决的组合失败要回到相关节点。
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

每个子节点单独提交和双仓推送。O01-A 至 O01-E 的实测见上方组件表。只有跨协议缺口才修改 WB 契约，并同步 ADR、兼容迁移和允许/拒绝测试。

## O10 长期推进子节点

O10 延续现有协议和安全边界，不新增平行状态机。代码重构只在开发线上进行，微内核、沙盒和前六阶段技术快照保持冻结。

| 子节点 | 目标 | 当前状态 |
| --- | --- | --- |
| O10-A Worker 模块观察与连续编辑 | 将读取回执、候选提案、工具参数、模型视图和进度判定拆成独立模块。每次读取绑定调用 ID、路径、UTF-8 字节页、摘要和当前版本。支持 CRLF、BOM、跨页和连续精确编辑 | 已验证[跨页读取与编辑](../acceptance/OPTIMIZATION.md#o10-a-worker-模块观察与连续编辑)，见 [ADR-369](../decisions/README.md#adr-369-worker-模块观察与连续编辑)，本机回归通过。工程计划与验证器职责拆分分别见 [ADR-396](../decisions/README.md#adr-396-工程计划职责拆分与受信入口复验) 和 [ADR-397](../decisions/README.md#adr-397-工程验证器职责拆分与回执完整性) |
| O10-B 长程运行与跨窗口恢复 | 继续核对分段预算、模型中断、队列、续租、未知用量和重启后的原始事实。长程继续必须由已结算证据触发，不能凭展示状态重放 | [分段接续](../acceptance/OPTIMIZATION.md#o10-b-受管-worker-分段续接)、Runtime 批次职责拆分和 [Worker 取消与原会话恢复](../acceptance/OPTIMIZATION.md#o10-b-worker-取消与原会话恢复)已实现。[迟到回执与并发名额](../acceptance/OPTIMIZATION.md#o10-b-迟到回执与并发名额)已复验。[跨段本地时限与批次事实](../acceptance/OPTIMIZATION.md#o10-b-跨段本地时限与批次事实)已修复并复验。[受管任务总额度](../acceptance/OPTIMIZATION.md#o10-b-受管任务总额度)和[整轮计价与超支恢复](../acceptance/OPTIMIZATION.md#o07-与-o10-b-整轮计价和超支恢复)已完成本机复验。`continueOnLimit` 同时识别步数和工具窗口，已结算的受管任务可以在本地段时限到期后沿用分配租期续接。[三平台离线复验](../acceptance/OPTIMIZATION.md#o03-与-o10-c-windows-修复后的跨平台复验)已覆盖受管分配与计价。整日实机和真实供应商仍待取证 |
| O10-C 真实执行与平台组合 | 在专用 Linux 隔离、macOS、Windows、Linux 桌面和真实供应商上复验同一 Super 的空目录开发、跨模块续改、失败恢复和交付 | [专用 Linux ARM64 和本机前台已复验](../acceptance/OPTIMIZATION.md#o09-与-o10-c-专用客机和桌面复验)，[客机同步与构建清单](../acceptance/OPTIMIZATION.md#o10-c-客机同步与构建清单)已复验，[4,608 文件长路径复验通过](../acceptance/OPTIMIZATION.md#o07-大型工程工具说明)，[Windows 原生首次启动与隔离](../acceptance/OPTIMIZATION.md#o08-windows-原生首次启动与隔离)已接入 Windows runner，[Windows 原生专项](../acceptance/OPTIMIZATION.md#o08-与-o09-windows-原生工作台复验)已通过并核对本地测试包。[本轮复验](../acceptance/OPTIMIZATION.md#o09-与-o10-c-原生路径调整后复验)覆盖大工程、提前报完工和七种语言。[Ubuntu x64 隔离与扩展](../acceptance/OPTIMIZATION.md#o03-专用-linux-x64-产品与扩展)已通过。[Windows 安装后运行与卸载](../acceptance/OPTIMIZATION.md#windows-安装与修复实测)和[macOS 应用重开、本地模型七种语言](../acceptance/OPTIMIZATION.md#o09-与-o10-c-桌面恢复与本地推理)均有记录。外部供应商、原生 Linux 图形桌面和整日运行仍待验 |
| O10-D 文档与仓库减负 | 仅把确认无引用、无历史证据的旧文档移到被忽略的 `temp/`，保留协议、验收、快照和决策记录。每次移动先跑链接和范围检查 | [258 份文档入链复查](../acceptance/OPTIMIZATION.md#o10-d-文档入链复查)和[本轮 259 份复查](../acceptance/OPTIMIZATION.md#o10-bx-本轮全链路收尾复验)均未发现可安全归档项。保留 Wiki 入口和侧栏 |

### 工具、预算与调度补验

[O10-AW 本机模型配置](../acceptance/OPTIMIZATION.md#o10-aw-本机模型配置与预算默认值)核对命令行和工作台的预算默认值。[O10-AV 只读分析](../acceptance/OPTIMIZATION.md#o10-av-只读分析容量对齐)按工程候选容量读取，[O10-AU 模型输出](../acceptance/OPTIMIZATION.md#o10-au-模型输出按上下文和剩余额度适配)按上下文和可用余额调整。

N177、N182、N189 补验 [O10-AT Main 咨询与工程步骤时限](../acceptance/OPTIMIZATION.md#o10-at-main-咨询与工程步骤时限)。核对 OWA 咨询、工具等待、短时限和原键重放。

[O10-AS 长消息队列](../acceptance/OPTIMIZATION.md#o10-as-长消息队列容量)复验 1,024 条运行和排队记录、整队排序及满队列草稿。[O10-AR 运行时默认值](../acceptance/OPTIMIZATION.md#o10-ar-通用运行时默认开放)只对未指定额度的通用运行时生效。

N177、N182、N189 补验 [O10-AQ 项目预算默认不限与跨窗口结算](../acceptance/OPTIMIZATION.md#o10-aq-项目预算默认不限与跨窗口结算)。项目累计 Token 与费用各自默认 `0`，已保存的正数上限继续生效。

N177、N182、N189 补验 [O10-AP Agent 外部事件历史读取](../acceptance/OPTIMIZATION.md#o10-ap-agent-外部事件历史读取)。在批准的历史范围查询已删除来源、无人订阅消息和跨页正文。

N177、N182、N189 补验 [O10-AO 外部事件分类和历史检索](../acceptance/OPTIMIZATION.md#o10-ao-外部事件分类和历史检索)。按来源和接收会话查询历史，核对 Gitee 密码回调、转接类型、稀疏分页和无人订阅时的留存。

N177、N189 补验 [O10-AN Windows 首次扫描](../acceptance/OPTIMIZATION.md#o10-an-windows-首次扫描)。区分冷启动、已运行的辅助进程与原键查询。

N177、N182、N189 补验 [O10-AM 项目累计预算](../acceptance/OPTIMIZATION.md#o10-am-项目累计预算)。新项目 Token 和费用默认不限，核对显式上限、跨窗口接续、并发预留、重启和版本协商。

N177、N182、N189 补验 [O10-AL 项目脚本请求、回执与失败恢复](../acceptance/OPTIMIZATION.md#o10-al-项目脚本请求回执与失败恢复)。把单独脚本、包任务和混合开发请求绑定到同一候选与执行端，核对失败、修复、复测和写回。

N177、N182、N189 补验 [O10-AK 终端请求和脚本参数](../acceptance/OPTIMIZATION.md#o10-ak-终端请求和脚本参数)。核对脚本名、包任务、选项、混合开发指令和独立副本的写入范围。

N177、N182、N189 补验 [O10-AJ 切换执行端和 Zsh 语法检查](../acceptance/OPTIMIZATION.md#o10-aj-切换执行端和-zsh-语法检查)。拆分自动入口，核对 Windows 和 Linux 切换、脚本解释器、共享设置和三模块开发。

N177、N182、N189 补验 [O10-AI 脚本编辑和独立复验](../acceptance/OPTIMIZATION.md#o10-ai-脚本编辑和独立复验)。核对命令输入、脚本源码、平台选择、独立复验和交付。

N177、N182、N189 补验 [O10-AH JSX 和 TSX 组件检查](../acceptance/OPTIMIZATION.md#o10-ah-jsx-和-tsx-组件检查)。打通自动选取、手动配置、编辑、语法检查、混合类型检查和工作台说明。补记 Windows、Linux 专项和本地推理。

N177、N182、N189 补验 [O10-AG 项目脚本参数和子终端探测](../acceptance/OPTIMIZATION.md#o10-ag-项目脚本参数和子终端探测)。复核包管理器的锁文件输入、Windows 参数透传和嵌套命令清单。

N177、N182、N189 补验 [O10-AF VZ 升级空间和原子校验](../acceptance/OPTIMIZATION.md#o10-af-vz-升级空间和原子校验)。核对磁盘耗尽、失败暂存清理、版本间共享只读程序及重连后的开发路径。

N177、N182、N189 补验 [O10-AE JVM 动态库随镜像交付](../acceptance/OPTIMIZATION.md#o10-ae-jvm-动态库随镜像交付)。专项复核 JAR 运行时加载的 glibc 依赖和离线构建。

N177、N182、N189 补验 [O10-AD 嵌套 PowerShell 的模块初始化](../acceptance/OPTIMIZATION.md#o10-ad-嵌套-powershell-的模块初始化)。分开验证系统解释器启动、自动加载、显式加载、批处理、包脚本和原生退出码。

N177、N182、N189 补验 [O10-AC Worker 读后委托和连续检索](../acceptance/OPTIMIZATION.md#o10-ac-worker-读后委托和连续检索)。复验初读之后的调查、查询中断、编辑交接、三模块修复和同会话续改。

N177、N182、N189 补验 [O10-AB Linux 离线构建资源](../acceptance/OPTIMIZATION.md#o10-ab-linux-离线构建资源)。按实际工程构建核验 Gradle、Maven 和隔离资源。

N177、N182、N189 补验 [O10-AA 执行端识别和 Windows 子命令](../acceptance/OPTIMIZATION.md#o10-aa-执行端识别和-windows-子命令)。按登记和实际配对区分 VZ、WSL2、Linux 与原生 PowerShell，覆盖嵌套启动。

N177、N182、N189 补验 [O10-Z 隔离工具链与版本查询](../acceptance/OPTIMIZATION.md#o10-z-隔离工具链与版本查询)。分别核对安装、探测、项目脚本、失败退出和旧配对。

N177、N182、N189 补验 [O10-Y 多文件编译和按目录打包](../acceptance/OPTIMIZATION.md#o10-y-多文件编译和按目录打包)。核对自动范围、手动选择和真实命令使用的源码清单。

N177、N182、N189 补验 [O10-X Windows 隔离归档](../acceptance/OPTIMIZATION.md#o10-x-windows-隔离归档)。区分直接打包、归档转换、解压和真实读取，不向隔离任务授予系统卷读取权限。

N177、N182、N189 补验 [O10-W 首启握手与身份发布](../acceptance/OPTIMIZATION.md#o10-w-首启握手与身份发布)。修正客户端抢先读取未完成文件时的误拒绝，保留既有损坏文件的拒绝路径。

N177、N182、N189 增加 [O10-V 解释器版本与跨平台复验](../acceptance/OPTIMIZATION.md#o10-v-解释器版本与跨平台复验)。记录打包 App 的本机推理、并发开发、大目录和托管环境差异。Windows 归档与 macOS 26 首启须补验。

N177、N182、N189 补验 [O10-U 引号与工作目录](../acceptance/OPTIMIZATION.md#o10-u-引号与工作目录)。核对中文、空格和 Windows 分隔符，以及编辑目标、手动范围和只读命令的边界。

N177、N182、N189 补验 [O10-T 终端清单与实测](../acceptance/OPTIMIZATION.md#o10-t-终端清单与实测)。统一 Worker 提示和当前执行端的完整探测，核对旧配对、命令失败和 Windows 原生命令。

N177、N182、N189 补验 [O10-S 子目录命令与构建输入](../acceptance/OPTIMIZATION.md#o10-s-子目录命令与构建输入)。核对前置目录的只读请求、构建清单、编译和归档工具，区分旧配对与新镜像。

N177、N182、N189 补验 [O10-R Agent 工具链清单与平台投影统一](../acceptance/OPTIMIZATION.md#o10-r-agent-工具链清单与平台投影统一)。覆盖长命令、回执压缩、子目录和本机模型。补验 [O10-Q 已安装 App 的客机运行时同步](../acceptance/OPTIMIZATION.md#o10-q-已安装-app-的客机运行时同步)，在当时的专用 VZ 上检查重复启动。

N177、N182、N189 补验[项目脚本与终端回执](../acceptance/OPTIMIZATION.md#o10-p-项目脚本与终端回执)。分别记录脚本模型失败恢复和真实本地模型打包桌面实测。

N177、N182、N189 补验[无效编辑与独立恢复](../acceptance/OPTIMIZATION.md#o10-o-无效编辑与独立恢复)。区分真实模型自主复跑与脚本模型主动触发拒绝。

N177、N182、N189 修正[多行提案与跨模块行为检查](../acceptance/OPTIMIZATION.md#o10-n-多行提案与跨模块行为检查)。前版[平台验收](../acceptance/OPTIMIZATION.md#o10-m-同版平台验收)单列。

N177、N182、N189 增加[打包 App 的真实模型分工与终端](../acceptance/OPTIMIZATION.md#o10-m-打包-app-的真实模型分工与终端)。真实模型的跨模块修改和脚本模型的空目录全流程分别计证。

N177、N182、N189 补验[终端恢复与变更摘要](../acceptance/OPTIMIZATION.md#o10-l-终端恢复与变更摘要)。单列 macOS 本机、GitHub 托管环境和专用 Linux 客机。

N177、N182、N189 补验[没有源码入口的项目命令](../acceptance/OPTIMIZATION.md#o10-k-没有源码入口的项目命令)，另列真实模型分派与大目录复验。

N177、N182、N189 复验[固定命令和测试计数](../acceptance/OPTIMIZATION.md#o10-j-固定命令和测试计数)。保持手动范围和原有回执校验。

N177、N182、N189 补验[只读命令的完整结果](../acceptance/OPTIMIZATION.md#o10-i-只读命令的完整结果)及 Windows、Ubuntu 专项。

N177、N189 补验 [O10-H Windows 项目脚本查找](../acceptance/OPTIMIZATION.md#o10-h-windows-项目脚本查找)。

N177、N182、N189 补验[终端日志与原生构建](../acceptance/OPTIMIZATION.md#o10-g-终端日志与原生构建)。分开记录工具发现、编译、执行和测试结果。

工具核对分为 [O10-D 角色工具清单](../acceptance/OPTIMIZATION.md#o10-d-角色工具清单)、[O10-E 隔离工具链实测](../acceptance/OPTIMIZATION.md#o10-e-隔离工具链实测)和 [O10-F 项目脚本与镜像工具](../acceptance/OPTIMIZATION.md#o10-f-项目脚本与镜像工具)。同编号的文档复查单独列在长期子节点中。

N177、N182、N189 的[只读命令与平台工具复验](../acceptance/OPTIMIZATION.md#o10-c-agent-工具能力平台投影与只读命令复验)已覆盖本机 Super 和 Work 真实隔离执行、失败显示与重开校验。

N182、N189 的 [WB 1.46 终端记录和桌面恢复](../acceptance/OPTIMIZATION.md#o01-与-o08-终端记录和桌面恢复) 已在 macOS 打包 App、Web 与专用客机上复验。

本轮修复了首次构建回执读取的传输中止缺口。`lookup` 现在继承调用方的剩余截止时间和页面生命周期信号。共用设置控制器将未决动作分为工程配置与普通偏好，只有前者阻断自动构建。已确认拒绝可以在用户显式重新核对后重试同一配置指纹，未知写入仍保持原键封锁。Worker 模块工具在文件枚举较大时保留 `read` 和 `create`，权威文件范围和创建根目录校验不变。对应证据见 [本轮回执、配置与大模块工具复验](../acceptance/OPTIMIZATION.md#o10-b-回执配置与大模块工具复验)。
