# 第六阶段 · 产品组装与正式入口

2026-12-13 · OmniOperatorCode Product V1.0 Local Preview。以 [N112](../acceptance/N112.md) 归档后的 coding-pack（ea060b7）为起点。本表是本阶段进度的唯一来源。[架构](../architecture/PRODUCT.md) · [参考取舍](../legacy/PRODUCT_MATRIX.md) · [协议](../protocols/product/README.md)。

**2026-12-14，项目所有者确认第六阶段通过。** N113–N162 的本地开发预览及验收记录随 `omnicode` 永久归档。后续维护在 `main` 进行。没有实测证据的后端保持不可用。

| 节点 | 前置 | 验收对象 | 进度 | 证据 |
| --- | --- | --- | --- | --- |
| N113 | N112 | 架构、信任边界、五个历史快照和工程差距复核 | 设计复核 | [记录](../acceptance/PRODUCT.md#n113) |
| N114 | N113 | PD01–PD13 基础及接入协议 · 类型、校验器、异常和状态转换独立通过 | 契约已测 | [记录](../acceptance/PRODUCT.md#n114) |
| N115 | N114 | PD14–PD26 工程、交付与产品协议 · 正常、非法、越权、重复和恢复协议通过 | 契约已测 | [记录](../acceptance/PRODUCT.md#n115) |
| N116 | N115 | TUI、通信、打包及平台原型 · 三平台基础兼容可复现，依赖版本及替换方案确定 | 原型已测 | [记录](../acceptance/PRODUCT.md#n116) |
| N117 | N116 | 历史系统兼容评审和工程框架 · P15 V4、Runtime、OWA、Coding Pack 扩展方案明确，架构约束和历史回归通过 | 边界已测 | [记录](../acceptance/PRODUCT.md#n117) |
| N118 | N117 | 产品目录、用户设置、配置优先级 · 三平台路径正确，配置错误不产生隐式授权 | 本机已测 | [记录](../acceptance/PRODUCT.md#n118) |
| N119 | N118 | 用户身份、凭证、隐私及本机信任 · 密钥不落普通存储，撤销和轮换正确 | Keychain、DPAPI、Secret Service 轮换通过 | [记录](../acceptance/PRODUCT.md#n119) |
| N120 | N119 | 项目登记、真实身份和多项目隔离 · 路径别名、项目替换和重叠根正确处理 | 重叠及跨项目已测 | [记录](../acceptance/PRODUCT.md#n120) |
| N121 | N120 | 产品 SQLite、迁移和事务 · 条件修订、幂等、数据库回滚和重开正确 | 本机已测 | [记录](../acceptance/PRODUCT.md#n121) |
| N122 | N121 | 产品事件、订阅、通知和审计 · 游标恢复、重复投递、权限变化和背压通过 | 本机已测 | [记录](../acceptance/PRODUCT.md#n122) |
| N123 | N122 | Daemon 生命周期及单实例 · 并发启动只有一个实例，旧 PID 和残留端点不误认 | 本机已测 | [记录](../acceptance/PRODUCT.md#n123) |
| N124 | N123 | Project Host 与进程监管 · 多项目独立运行，一个项目崩溃不影响其他项目 | 两次异常退出已测 | [记录](../acceptance/PRODUCT.md#n124) |
| N125 | N124 | IPC、身份认证及版本协商 · 非授权客户端拒绝，连接中断和重连可靠 | 本机已测 | [记录](../acceptance/PRODUCT.md#n125) |
| N126 | N125 | 本机 HTTP API、OpenAPI、SSE · 回环限制、权限、游标恢复和输入校验通过 | 本机已测 | [记录](../acceptance/PRODUCT.md#n126) |
| N127 | N126 | TypeScript SDK 和无界面驱动 · 只依赖正式客户端协议完成项目、任务和控制流程 | 本机已测 | [记录](../acceptance/PRODUCT.md#n127) |
| N128 | N127 | 产品对话、输入、附件和历史 · 独立上下文、草稿、派生、归档和重开正确 | 分支与归档已测 | [记录](../acceptance/PRODUCT.md#n128) |
| N129 | N128 | 模型配置、路由、价格、用量和外发 · 权限按模型及项目生效，预算不能通过重启重置 | Go 模型及未决用量保留已测 | [记录](../acceptance/PRODUCT.md#n129) |
| N130 | N129 | Main 连续会话和 OWA 调度演进 · 多对话并行、统一调度、长任务期间持续交互 | 双 Worker 与并发会话已测 | [记录](../acceptance/PRODUCT.md#n130) |
| N131 | N130 | 统一审批、控制及人工介入 · 异步审批、多个客户端竞争、撤权和接管通过 | 审批与八类工程介入已测，接管限未派发的只读审查员 | [记录](../acceptance/PRODUCT.md#n131) |
| N132 | N131 | Product Host 全系统可信组装 · 脱离测试专用装配完成咨询、规划、Worker 和交付记录 | 受控工程闭环已测 | [记录](../acceptance/PRODUCT.md#n132) |
| N133 | N132 | 环境管理、资源清单、P15 V4 · 可信执行引用和内容通道可验证，旧接口保持兼容 | 引用通道已测 | [记录](../acceptance/PRODUCT.md#n133) |
| N134 | N133 | Linux 本地正式环境 · 实际受控运行、撤权、资源、网络和清理通过 | 原生 x64 与 ARM64 容器已测 | [记录](../acceptance/PRODUCT.md#n134) |
| N135 | N134 | macOS 正式 VZ 环境与桥接 · 可重复准备、启动、传输、重连及故障核查 | VZ 桥接已测 | [记录](../acceptance/PRODUCT.md#n135) |
| N136 | N135 | Windows 原生工程适配及 WSL2 环境 · 真机独立安装、桥接、路径隔离和受控运行通过 | Windows x64、WSL2、修复包已测 | [记录](../acceptance/PRODUCT.md#n136) |
| N137 | N136 | 跨平台工具链、安装和环境恢复 · 三端固定工具链、环境升级与异常恢复通过 | VZ、WSL2 自动引导与重配已测，独占环境工具链 9/9 | [记录](../acceptance/PRODUCT.md#n137) |
| N138 | N137 | 实体仓库索引、内容寻址和增量同步 · 本仓库规模工程可物化，变更与权限失效正确 | 增量已测 | [记录](../acceptance/PRODUCT.md#n138) |
| N139 | N138 | 连续文件编辑、搜索、补丁与语义服务 · 多文件真实修改、跨包定位、过期观察和冲突正确 | 多包连续编辑及符号已测 | [记录](../acceptance/PRODUCT.md#n139) |
| N140 | N139 | 依赖与构建工具链 · 六类语言工程及 C++ 完成真实依赖、构建和行为验证 | 七语言离线编译或运行已测 | [记录](../acceptance/PRODUCT.md#n140) |
| N141 | N140 | 结构化命令、Shell、后台作业、PTY 和预览 · 命令取消、重连、接管、资源治理和服务访问通过 | 受控 PTY、接管及预览已测 | [记录](../acceptance/PRODUCT.md#n141) |
| N142 | N141 | 正式 Coding Pack、Skills 和 MCP · 工具按任务发现，权限撤销、连接轮换和异常清理通过 | Skill、stdio 与固定目标 HTTPS MCP 已测 | [记录](../acceptance/PRODUCT.md#n142) |
| N143 | N142 | TestAgent 正式测试治理 · 基线、选测、失败分类、复验和证据有效性正确 | 基线与目录选测已测 | [记录](../acceptance/PRODUCT.md#n143) |
| N144 | N143 | 候选冻结、审查及多 Worker 集成 · 有冲突的变更不能直接合入，独立验收结果真实 | 开发和独立建议已测 | [记录](../acceptance/PRODUCT.md#n144) |
| N145 | N144 | 原始工作树写回、撤销与恢复 · 用户修改受到保护，写入中断可核查和恢复 | 三端写回与撤销中断已测 | [记录](../acceptance/PRODUCT.md#n145) |
| N146 | N145 | 正式 Git 提交与本地仓库管理 · 身份、精确父提交、暂存区及保护分支约束通过 | 三端提交及中断核查已测 | [记录](../acceptance/PRODUCT.md#n146) |
| N147 | N146 | 远端发布与双端一致性 · 真实协议、审批、失败核查和单端成功恢复通过 | 正式 SDK 双仓公网发布与清理通过 | [记录](../acceptance/PRODUCT.md#n147) |
| N148 | N147 | 正式命令解析、启动和无界面运行 · CLI 行为、帮助、输出格式、退出码及脚本调用稳定 | 预览已测 | [记录](../acceptance/PRODUCT.md#n148) |
| N149 | N148 | TUI 基础框架与输入体验 · 中文、宽字符、粘贴、快捷键、主题、窗口尺寸及退出恢复 | 三端真终端、补全和退出已测 | [记录](../acceptance/PRODUCT.md#n149) |
| N150 | N149 | 对话、流式反馈和多会话管理 · 连续对话、任务期间输入、切换和断线重建通过 | 多会话与客户端丢失已测 | [记录](../acceptance/PRODUCT.md#n150) |
| N151 | N150 | 任务、Worker、ARCS、审批和介入工作台 · 所有重要运行状态可查看、解释和控制 | 本机 ARCS 18 项写入和 12 项查询，CLI、TUI 已测 | [记录](../acceptance/PRODUCT.md#n151) |
| N152 | N151 | 差异、测试、终端、交付及设置 · 无需源码和测试驱动即可通过 TUI 完成正式工程流程 | 交付与终端命令已测 | [记录](../acceptance/PRODUCT.md#n152) |
| N153 | N152 | 三端预览安装包与启动器 · 干净系统不依赖源码、Node 或 pnpm 即可启动 | 四包各八项已测 | [记录](../acceptance/PRODUCT.md#n153) |
| N154 | N153 | 首次启动、环境向导及健康诊断 · 模型、工程、隔离环境可按向导完成配置 | 预览已测 | [记录](../acceptance/PRODUCT.md#n154) |
| N155 | N154 | 服务注册、登录自启、升级及卸载 · 自启可选，升级可验证，卸载不损害用户工程 | 三端登记及启动命令已测，Linux 桌面注销、重登和重启已测 | [记录](../acceptance/PRODUCT.md#n155) |
| N156 | N155 | 跨系统恢复、数据清除和支持包 · 连续重启收敛，未决操作受保护，诊断数据脱敏 | V1 到 V2 历史归档及重复恢复已测，保留原档 | [记录](../acceptance/PRODUCT.md#n156) |
| N157 | N156 | 独立产品候选验收 · 三端安装包、公共契约、离线完整任务及交互测试通过 | 新版三端安装自检通过 | [记录](../acceptance/PRODUCT.md#n157) |
| N158 | N157 | 三端真机安装，多包工程读改测、交付撤销、本地提交与后台恢复 | 多文件写回、撤销、提交故障复验通过 | [记录](../acceptance/PRODUCT.md#n158) |
| N159 | N158 | 双仓同一提交、离线、竞争、撤权、确认丢失与两次重启核查 | 双仓实测及清理已核对 | [记录](../acceptance/PRODUCT.md#n159) |
| N160 | N159 | OpenCode Go 主会话、双 Worker、失败修复、批准写回与汇总 | 通过，两轮真实闭环，保留两组历史预留 | [记录](../acceptance/PRODUCT.md#n160) |
| N161 | N160 | PF01–40、短时性能、增量同步、三端体验及运维复验 | 强制停机、块设备 EIO、库头损坏和短时内存已测，实机断电与长稳保留 | [记录](../acceptance/PRODUCT.md#n161) |
| N162 | N161 | 全量回归、三端基线、兼容检查、交付证据与所有者确认 | 三端分项复验通过，所有者已确认，永久快照 `omnicode` | [记录](../acceptance/PRODUCT.md#n162) |

## 技术门槛与顺序

表内对象描述目标。记录中的验证平台、实际工具、模拟范围与未覆盖情形共同界定通过范围。本次交付限于本地开发预览。[风险登记](../risks/REGISTER.md)保留上线前专项。

1. N113–117 约束协议、依赖、入口和安装原型。兼容性检查同时保留旧协议锁和独立的产品锁。
2. N118–127 先保证数据目录、用户身份、单写者、事件和认证，再组装后台宿主、项目进程和客户端。未经授权的调用不得触发模型、工具或写回。
3. N128–132 以项目为调度边界，单个会话按序受理，多个会话共享预算。模型、审批及工程证据相互独立。
4. N133–142 按环境验证客户机身份和重连、工程物化、行为测试、受限服务及工具。macOS ARM64 使用独立 VZ，Windows x64 使用专属 WSL2，Linux x64 使用专用容器。ARM64 Linux 开发环境单列。每个平台都要核验缺能力时拒绝。
5. N143–147 先验证冻结候选，再逐项批准写回、提交和发布。原工作树、索引及引用均需保护。失去确认后仅核查原始键。
6. N148–157 独立交付 CLI、TUI、本机 SDK、安装、升级、备份和卸载。候选达标后才按需手动启动三平台联验。
7. N158–162 对照[故障清单](../acceptance/PRODUCT_FAULTS.md)复测，补齐三台正式目标设备的工程验收、双仓故障及真实模型实测。真实模型仅使用合成或经核准的脱敏输入，按所有者最新要求，显式 OpenCode Go DeepSeek V4.1 Flash 工程联测解除原阶段累计上限。其余配置仍受原上限约束。每轮审批、实际用量计量、单次输出和未知预留继续有效。阶段最终技术检查复用同一受测源码的有效候选结果。按 ADR-135 在所有者确认后归档。

## 近期工作

- 2026-12-14 [N162 所有者确认与快照核对](../acceptance/PRODUCT.md#n162)。在技术验收记录 `7a12139` 上归档，产品、测试和工作流均保持不变。

- 2026-12-14 [产品复验](https://github.com/chenfengyimei/OmniOperatorCode/actions/runs/49217765416)通过 macOS 和 Ubuntu，原生 x64 工程矩阵 9/9。Windows 终端测试的目录释放问题已在笔记本复现并修复。[Windows 定向复验](https://github.com/chenfengyimei/OmniOperatorCode/actions/runs/49219417431)通过。按实际验证提交分别留证。

- 2026-12-14 [环境、工作台、灾备及性能补测](../acceptance/N162-close/README.md)更新 N131、N137、N151、N155、N156、N161 和 N162。保留旧候选及已核销、未核销的独立事实。

- 2026-12-14 [本轮报告与脱敏证据](../acceptance/N162-candidate/README.md)记录两次真实模型修复与交付、独立公网发布、安装及恢复。保留[上一轮报告](../acceptance/N162-preview/README.md)与[首次 Windows 安装失败](../acceptance/N136-windows/README.md)。
- N160 已通过。先后两笔历史用量不明，保留原账本与操作键，禁止重放。最新成功任务的未决消耗为零。
- N162 上一轮 macOS、Windows 首轮通过。原生 Ubuntu x64 首轮工程专项 8/9，准备冷镜像后[定向复验](https://github.com/chenfengyimei/OmniOperatorCode/actions/runs/49203893135/job/151367537247) 9/9。按[故障清单](../acceptance/PRODUCT_FAULTS.md)逐项列明覆盖边界。用户登录会话和物理断电不以本地模拟代替。
