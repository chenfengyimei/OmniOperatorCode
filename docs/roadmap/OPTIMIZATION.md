# 全链路优化与重构

起点为 `snapshot/pre-optimize-81acf23`，工作分支为 `optimize`。范围依据[架构依赖表](../architecture/DEPENDENCIES.md)、[第八阶段](PHASE8.md)和 [ADR-319](../decisions/README.md#adr-319-全链路优化分支与证据)。[逐项验证记录](../acceptance/OPTIMIZATION.md)区分当前实测、历史结果和待测项。各阶段原验收结论保持原样。

## 范围与进度

每个组件有一个主审节点。组合用例跨节点复验同一份事实。发现阻断时先复现并修复，再回到未完成项。记录中的“基线”仅说明该提交当时的结果。

| 编号 | 边界 | 组件 | 必须验证的组合与反例 | 进度 |
| --- | --- | --- | --- | --- |
| O00 | 快照与范围 | testing, tests | 双端快照、干净导出、故障探针、引用核对及 Super 基线 | 已建立基线，浏览器失败转 O01 |
| O01 | 共用工作台 | workbench-client, workbench-ui, web-ui | 多会话与多 Worker 并发、跨页、审批、暂停、失败和恢复，刷新后状态与宿主一致 | [活动与复用已复验](../acceptance/OPTIMIZATION.md#o01-会话目录活动状态与复用)，[延迟发送已复验](../acceptance/OPTIMIZATION.md#o01-延迟检查与发送)，[共用会话已拆分](../acceptance/OPTIMIZATION.md#o01-共用会话拆分)，外层工作台、设置和检查面板待复核 |
| O02 | 微内核与协议 | protocols, contracts, core, services, sdk, storage, diagnostics, platform, composition | P01–20 和 K16，重入、租约过期、审计、断电、双请求与恢复，未知写入不重放 | [消息确认与恢复已修正](../acceptance/OPTIMIZATION.md#o02-持久消息与恢复)，[授权与执行本机回归通过](../acceptance/OPTIMIZATION.md#o02-授权派工和结算)，容器组合转 O03 |
| O03 | 隔离与执行 | execution, sb-contracts, sb-policy, sb-core, sb-workspace, sb-process, sb-resources, sb-network, sb-credentials, sb-recovery, sb-providers, sb-sdk | SB、P15、命令树、网络和凭证撤销、资源耗尽与停止证明，真实隔离单列 | [启动前拒绝和回收已修正](../acceptance/OPTIMIZATION.md#o03-启动前拒绝与回收)，专用 Linux 容器待测 |
| O04 | 长程运行 | rt-contracts, rt-core, rt-session, rt-events, rt-persistence, rt-model, rt-gateway, rt-providers, rt-context, rt-budget, rt-tools, rt-adapters, rt-loop, rt-recovery, rt-worker, rt-sdk, rt-composition | RT、模型流、上下文、排队和引导、工具错误、额度结算、未知用量与中断接续 | [模型拒绝与重发已复验](../acceptance/OPTIMIZATION.md#o04-模型拒绝与计量)，[并发与工作目录已复验](../acceptance/OPTIMIZATION.md#o04-与-o05-受管并发与-main-响应)，[供应商目录已拆分](../acceptance/OPTIMIZATION.md#o04-供应商目录)，[模型私有回传已修正](../acceptance/OPTIMIZATION.md#o04-模型工具批次的私有回传)，[长会话摘要已复验](../acceptance/OPTIMIZATION.md#o04-长会话增量摘要)，[模型中断接续已复验](../acceptance/OPTIMIZATION.md#o04-模型结算时进程中断)，产品历史转 O07 |
| O05 | 协调与协作 | ow-contracts, ar-contracts, project-store, owa-core, arcs-core, arcs-sdk, contract-governance, acceptance-governance, owa-adapters, owa-sdk, owa-composition | OW、AR、任务依赖、并发、复用、跨模块接口、超时迟报和人工介入 | [满载咨询与审批唤醒已复验](../acceptance/OPTIMIZATION.md#o04-与-o05-受管并发与-main-响应)，[Main 中断与新问题已复验](../acceptance/OPTIMIZATION.md#o05-main-中断与后续会话)，[自动修正已复验](../acceptance/OPTIMIZATION.md#o05-自动修正与重复派工)，[接管与旧代已复验](../acceptance/OPTIMIZATION.md#o05-worker-接管与旧代)，[大计划与中文目标已复验](../acceptance/OPTIMIZATION.md#o05-大计划与中文长目标)，[汇总已复验](../acceptance/OPTIMIZATION.md#o05-计划索引与汇总)，[调度容量与介入已复验](../acceptance/OPTIMIZATION.md#o05-调度容量和介入恢复)，[协作消息已复验](../acceptance/OPTIMIZATION.md#o05-协作消息与回执)，[关系与依赖已复验](../acceptance/OPTIMIZATION.md#o05-关系修订与依赖就绪)，[协商与联合交付已复验](../acceptance/OPTIMIZATION.md#o05-协商终态与联合交付)，跨层复验转 O07、O09 |
| O06 | 工程、模型与插件 | md-contracts, ex-contracts, cp-contracts, ex-core, ex-market-contracts, ex-market-core, ex-market-sdk, cp-core, md-core, md-providers, engineering-host, cp-intelligence, git-governance, test-governance, coding-pack | MD、EX、market、CP，插件撤权、候选完整性、多语言测试、部分成功和冲突回滚 | [市场与撤销复验](../acceptance/OPTIMIZATION.md#o06-市场安装和目录撤销)，[依赖与技能已复验](../acceptance/OPTIMIZATION.md#o06-扩展依赖与技能撤销)，[MCP 已复验](../acceptance/OPTIMIZATION.md#o06-mcp-目录和长连接)，[原生模型批次已复验](../acceptance/OPTIMIZATION.md#o04-与-o06-模型请求中的并行回执)，[模型路由与结算已复验](../acceptance/OPTIMIZATION.md#o06-模型路由凭证和结算)，工程和跨层渠道待复核 |
| O07 | 产品宿主与渠道 | pd-contracts, product-core, product-delivery, product-store, product-host, product-transport, product-api, product-daemon, product-sdk, omnicode | PD、Webhook、IPC、守护进程、Main 派工到 Worker 和子代理、批次交付、去重、续聊与总结 | [Webhook 与 Main 查询边界已修复](../acceptance/OPTIMIZATION.md#o07-webhook-与-main-查询边界)，[守护进程生命周期与迟到回包已修复](../acceptance/OPTIMIZATION.md#o07-守护进程生命周期与迟到回包)，[Worker 模型失败分类已回传](../acceptance/OPTIMIZATION.md#o07-worker-模型失败分类回传)，派工、续聊和 Main 最终总结组合待复核 |
| O08 | 网关与桌面 | wb-contracts, web-gateway, app-shell | WB、App Host、配对、重连、外壳重启与离线，跨项目和过期游标拒绝 | [App 恢复冒烟已修正并通过](../acceptance/OPTIMIZATION.md#o08-app-恢复冒烟选择器)，[网关与桌面组合复验](../acceptance/OPTIMIZATION.md#o08-网关与桌面组合复验) 已通过，真实三平台发行仍待取证 |
| O09 | 同一个 Super 的完整旅程 | — | 空目录到可运行的前后端与可视化，原会话跨模块续改，故障、复验、写回、撤销、总结与重启 | [同一个 Super 完整旅程](../acceptance/OPTIMIZATION.md#o09-同一个-super-的完整旅程复验) 已通过本机合成链路，真实模型、整日长测和三平台原生验证仍待取证 |

## 如何续接

1. 核对当前分支与快照。运行 `pnpm run audit:scope` 核对已纳入 Git 的文件，新增文件先暂存。运行 `node scripts/optimization-audit.mjs --json` 可查看各组件的源码、Schema、锁文件和文档入链。WB 的 TypeScript Schema、版本子入口和跨包消费者另按协议索引走查。
2. 按节点读入口、调用者、写入权和失败分支。先保留复现或特征测试。千行文件是复核线索，按职责提取可独立测试的模块，生成物回到源定义。只将确认失效、无引用且无历史价值的文档移到本地 `temp/`，保留原目录结构。
3. 对照同一运行号检查请求、派工、工具、交付、账本和界面。记录受测提交或内容指纹、正反例、场景覆盖、未测项与回退，按节点只双推 `optimize`。未解决的组合失败要回到相关节点。
4. 收口时重跑完整验证及独立的 Super 浏览器和桌面旅程。分别标明本地替身、真实隔离、真实模型及平台，保留未满足条件。禁止把单测总数当作整条链路的通过证据。
