# 系统分层与依赖规则

N00 基线与 N05 扩展 · [微内核](FOUNDATION.md) · [受控执行](EXECUTION.md)

## 允许的直接依赖

下表是编译期工程内依赖的唯一清单。每一行的组件可以引用右侧列出的组件的公开出口，依赖不会传递授权。路径表示规划归属，按需要建立目录。组件名称不规定 npm 包名。

| 组件 | 目录 | 允许直接依赖 | 暴露面 |
| --- | --- | --- | --- |
| protocols | protocols/ | — | 跨系统数据、校验与公开端口 |
| contracts | kernel/contracts/ | protocols | 内核内部的窄接口和注入约束 |
| core | kernel/core/ | protocols, contracts | 生命周期、能力、门禁和执行原语 |
| services | kernel/services/ | protocols, contracts, core | 任务、消息、资源、恢复等受控服务 |
| sdk | kernel/sdk/ | protocols, contracts | 绑定权限的公共门面，按接口接收实现 |
| storage | infrastructure/storage/ | protocols | 内存、SQLite 存储适配及 K16 受信物理资源协调账本 |
| diagnostics | infrastructure/diagnostics/ | protocols | 脱敏后的日志、指标输出 |
| platform | infrastructure/platform/ | protocols | 时钟、标识、路径与操作系统差异 |
| execution | infrastructure/execution/ | protocols, sb-contracts, sb-policy, sb-sdk, sb-providers, sb-recovery | [P15 V2](../protocols/P15-V2.md) 与 [V3](../protocols/P15-V3.md) 可信适配器，仅用公开端口连接真实候选 |
| composition | kernel/composition/ | protocols, contracts, core, services, sdk, storage, diagnostics, platform, execution | K16 唯一装配入口，仅由可信宿主使用 |
| sb-contracts | sandbox/contracts/ | protocols | SB01–SB12 公共数据和进程内契约 |
| sb-policy | sandbox/policy/ | protocols, sb-contracts | 约束计算与策略快照 |
| sb-core | sandbox/core/ | protocols, sb-contracts | 环境生命周期、单次执行与有界清理 |
| sb-workspace | sandbox/workspace/ | protocols, sb-contracts | 受控资源登记与访问范围 |
| sb-process | sandbox/process/ | protocols, sb-contracts | 进程树归属与控制 |
| sb-resources | sandbox/resources/ | protocols, sb-contracts | 实际预算与占用 |
| sb-network | sandbox/network/ | protocols, sb-contracts | 目标校验和执行通道 |
| sb-credentials | sandbox/credentials/ | protocols, sb-contracts | 凭证作用域与代用 |
| sb-recovery | sandbox/recovery/ | protocols, sb-contracts | 执行环境证据与恢复 |
| sb-providers | sandbox/providers/ | protocols, sb-contracts | 平台隔离、受信 I/O 和观测端口实现 |
| sb-sdk | sandbox/sdk/ | protocols, sb-contracts, sb-core, sb-policy, sb-workspace, sb-process, sb-resources, sb-network, sb-credentials, sb-recovery | 独立可信装配和受限调用面 |
| rt-contracts | runtime/contracts/ | protocols | RT01–RT15、端口与校验，tool-policy-v1 仅供 rt-core、rt-loop 和测试使用 |
| rt-core | runtime/core/ | rt-contracts | 实例生命周期 |
| rt-session | runtime/session/ | rt-contracts | 会话和输入队列 |
| rt-events | runtime/events/ | rt-contracts | 游标、订阅和背压 |
| rt-persistence | runtime/persistence/ | rt-contracts | 私有存储、工作单元和检查点 |
| rt-model | runtime/model/ | rt-contracts | 模型流组装 |
| rt-gateway | runtime/gateway/ | rt-contracts, rt-model | 受信模型策略与用量来源。observation-v1 仅供 product/composition/src/model-context.ts、worker-steps.ts、runtime/providers/src/replay.ts 和测试核对压缩的模型参数与已闭流工具批次，不提供历史原文读取或执行入口 |
| rt-providers | runtime/providers/ | rt-contracts, rt-gateway | 模型传输和 SSE |
| rt-context | runtime/context/ | rt-contracts | 上下文选择及摘要 |
| rt-budget | runtime/budget/ | rt-contracts | 运行预留与结算 |
| rt-tools | runtime/tools/ | rt-contracts | 工具目录、校验及有界批次，projection-v2 只供适配与循环兼容读取，projection-v3 仅限 rt-loop 与测试按本轮读取 |
| rt-adapters | runtime/adapters/ | rt-contracts, rt-tools, sdk, protocols | 绑定 Client 的 P07 桥接和 coding-v2 受控结果投影 |
| rt-loop | runtime/loop/ | rt-contracts, rt-tools, rt-context, rt-budget, rt-gateway, rt-session, rt-events | 持久步骤调度与收敛 |
| rt-recovery | runtime/recovery/ | rt-contracts, rt-tools | 恢复核查 |
| rt-worker | runtime/worker/ | rt-contracts, rt-sdk | 一层委派、归属与报告 |
| rt-sdk | runtime/sdk/ | rt-contracts | 普通会话与运行端口 |
| rt-composition | runtime/composition/ | rt-contracts, rt-core, rt-session, rt-loop, rt-events, rt-persistence, rt-gateway, rt-budget, rt-tools, rt-worker, rt-sdk, rt-recovery | 可信组装、时钟及资源释放 |
| testing | testing/ | protocols, contracts, sdk, composition, sb-contracts, sb-sdk, sb-providers | 模拟端口、测试插件、独立驱动器 |
| ow-contracts | owa/contracts/ | protocols | OW 公共协议 |
| ar-contracts | arcs/contracts/ | protocols | AR 公共协议 |
| project-store | infrastructure/project-store/ | protocols | 项目私有工作单元与工件目录 |
| owa-core | owa/core/ | ow-contracts, ar-contracts, protocols | 纯规划、调度、规则与状态机 |
| arcs-core | arcs/core/ | ar-contracts, protocols | 关系图、影响分析与验证 |
| arcs-sdk | arcs/sdk/ | ar-contracts, arcs-core, project-store | 项目关系与协商端口 |
| contract-governance | domains/contract-governance/ | ar-contracts, ow-contracts | 契约治理 |
| acceptance-governance | domains/acceptance-governance/ | ow-contracts | 验收治理 |
| owa-adapters | owa/adapters/ | ow-contracts, rt-contracts, rt-composition, rt-sdk, rt-gateway, rt-tools, rt-adapters, sdk, protocols | 绑定 Runtime 与受限 Client |
| owa-sdk | owa/sdk/ | ow-contracts, ar-contracts | 只读及受限命令面 |
| owa-composition | owa/composition/ | ow-contracts, ar-contracts, owa-core, owa-sdk, owa-adapters, arcs-sdk, project-store, contract-governance, acceptance-governance, protocols | 可信项目装配与协调 |
| md-contracts | models/contracts/ | protocols | 模型协议 |
| ex-contracts | extensions/contracts/ | protocols | 扩展协议 |
| cp-contracts | coding/contracts/ | protocols | 工程协议 |
| ex-core | extensions/core/ | ex-contracts, protocols | 受信扩展生命周期和连接控制 |
| ex-market-contracts | extensions/market-contracts/ | ex-contracts, protocols | 插件市场版本化元数据、发布和安装计划协议 |
| ex-market-core | extensions/market-core/ | ex-contracts, ex-market-contracts, protocols | 纯逻辑市场目录、审核、撤销和安装门禁 |
| ex-market-sdk | extensions/market-sdk/ | ex-contracts, ex-market-contracts, protocols | Super 可调用的插件清单和发布请求构造器 |
| cp-core | coding/core/ | cp-contracts, protocols | 工程授权、观察、补丁和候选 |
| md-core | models/core/ | md-contracts, protocols | 匹配与计价 |
| md-providers | models/providers/ | md-core, md-contracts, rt-contracts, rt-providers, rt-model, protocols | 模型传输与 RT 适配 |
| engineering-host | coding/host/ | project-store, cp-core, cp-contracts, protocols, composition, sdk, rt-adapters, rt-tools | 工程宿主经 development-v1、coding-v2 绑定单个任务和私有回执投影。mirror-v1 受信依赖读取、inputs-v1 离线依赖、workspace-v1 私有候选库及 references-v1 引用事实仅向 coding-pack 与测试装配开放 |
| cp-intelligence | coding/intelligence/ | cp-contracts, cp-core | 仅由快照装配 TypeScript 语言服务及项目规范 |
| git-governance | domains/git-agent/ | cp-contracts, cp-core, ow-contracts | Git 引用与发布治理，merge-v1 只向 coding-pack 与测试提供三方候选计算，禁止直接执行宿主 Git |
| test-governance | domains/test-agent/ | cp-contracts, cp-core, ow-contracts | 验证计划、证据及独立验收条件。catalog-v1 只向 coding-pack 与测试提供静态发现 |
| coding-pack | coding/pack/ | engineering-host, git-governance, test-governance, cp-contracts, cp-core, ex-core, ex-contracts, ow-contracts, owa-adapters | 受信装配、工程 SDK 和 OWA 执行契约绑定。governance-v1 与 context-v1 仅限受信组装，仓内只允许测试驱动引用 |
| pd-contracts | product/contracts/ | protocols | 产品边界协议，operator-v1、webhook-v1 等版本化子入口只允许对应的 product-core、product-host、product-daemon、product-transport、SDK 和测试消费者 |
| product-core | product/core/ | wb-contracts, pd-contracts | 请求校验、审批与事件约束 |
| product-delivery | product/delivery/ | product-core, pd-contracts, git-governance | 交付、撤销与双端发布核查，实际写入仅通过已绑定的受信端口 |
| product-store | product/persistence/ | product-core, pd-contracts | 产品事务、事件与恢复 |
| product-host | product/composition/ | wb-contracts, product-core, product-delivery, pd-contracts, product-store, owa-composition, owa-adapters, rt-budget, rt-gateway, rt-providers, cp-core, protocols, sb-contracts, sb-providers, sb-workspace, composition, engineering-host, coding-pack, cp-contracts, ex-core, arcs-sdk | 仅 collaboration.ts 消费 arcs-sdk。仅 mcp.ts 使用 ex-core 的 EX07 连接端口。项目宿主、模型和受控工程装配，仅 engineering.ts 可消费 coding-pack 的 workbench-v1 与 governance-v1 子入口、owa-composition/control-v1 的 explain 只读投影 |
| product-transport | services/transport/ | product-core, pd-contracts | 私有目录及双向认证帧 |
| product-api | interfaces/api/ | product-core, pd-contracts | 回环端口及事件流 |
| product-daemon | services/daemon/ | product-core, pd-contracts, product-store, product-transport, product-api, product-host | 进程监管、认证路由和显式外部渠道网关，webhook-v1 不改变旧根入口 |
| product-sdk | interfaces/sdk/ | wb-contracts, product-transport, product-core, pd-contracts | 本机用户 SDK，版本化 webhook-v1 仅发送已归一化的外部事件 |
| wb-contracts | product/web/ | — | WB 版本化信封、受限命令及只读投影校验，版本见[协议映射](../roadmap/phase7/CONTRACTS.md) |
| workbench-client | interfaces/workbench-client/ | protocols, wb-contracts | Web 与桌面端共用的纯客户端、传输门面、宿主能力适配和事件游标，不持有产品权限 |
| web-gateway | services/web/ | wb-contracts, product-sdk, product-store | 仅 launcher.ts 调用 exclusive 独占 Web 入口锁与专用构建环境安装锁。同源配对，经 workbench-v1 和 SDK 登记目录。仅 launcher.ts 可载入 directory.ts、desktop.ts、bootstrap.ts 和处理本机重复启动的 reopen.ts。网关包仅前三处可导入 child_process，分别限于系统目录选择、打开本机窗口、固定的专用环境安装与复核。网页不能触发安装或提供程序和路径 |
| web-ui | interfaces/web/ | wb-contracts, workbench-client, workbench-ui | 浏览器装配、同源签名、配对和平台适配器。 |
| app-shell | interfaces/app/ | protocols | 只通过 app-host-v1 公开宿主能力，固定 Node 入口管理本机网关。仅 sidecar.ts 可以创建子进程。 |
| workbench-ui | interfaces/workbench-ui/ | wb-contracts, workbench-client | 共享工作台和主题。界面依赖 React、react-dom/client，react-dom 仅允许具名导入 createPortal 以保留跨面板编辑器 |
| omnicode | interfaces/cli/ | web-gateway, product-core, pd-contracts, product-sdk | 命令与终端视图，本机 operator-v1 子入口只允许该层和测试使用，HTTP 不能访问 |
| tests | tests/ | workbench-client, wb-contracts, web-gateway, product-delivery, pd-contracts, product-core, product-store, product-host, product-transport, product-api, product-daemon, product-sdk, omnicode, protocols, contracts, core, services, sdk, storage, diagnostics, platform, execution, composition, testing, sb-contracts, sb-policy, sb-core, sb-workspace, sb-process, sb-resources, sb-network, sb-credentials, sb-recovery, sb-providers, sb-sdk, rt-contracts, rt-core, rt-session, rt-events, rt-persistence, rt-model, rt-gateway, rt-providers, rt-context, rt-budget, rt-tools, rt-adapters, rt-loop, rt-recovery, rt-worker, rt-sdk, rt-composition, ow-contracts, ar-contracts, project-store, owa-core, arcs-core, arcs-sdk, contract-governance, acceptance-governance, owa-adapters, owa-sdk, owa-composition, md-contracts, ex-contracts, cp-contracts, ex-core, cp-core, md-core, md-providers, engineering-host, cp-intelligence, git-governance, test-governance, coding-pack, ex-market-contracts, ex-market-core, ex-market-sdk | 黑盒契约及白盒专项测试，无生产消费者 |

`core` 所需的持久化、计时、授权事实查询及审计能力由构造时注入。外部适配器只向微内核提供 `protocols` 中的契约。K16 仅经 execution 间接到达 Sandbox，不能直接依赖任何 sb 包。`contracts` 将公开端口组合成仅供内核使用的局部接口，不重新定义公开数据。SDK 接收已绑定调用方的接口，实际调用服务的箭头不构成源代码依赖。

## N05 独立边界

表中的 `sb-` 行是预留的工程边界，N05 仅在临时测试目录验证规则。目录、包、构建和公开端口由[节点表](../roadmap/PHASE2.md)安排，不预建空模块。运行期回调和依赖注入不会反转静态依赖。

- 独立系统只共享 `protocols`，不从内核、K16、K15 或其他基础设施包取得实现。SB 有独立契约包。核心、策略及各服务通过契约协作，不导入平台实现或其他服务。平台机制集中于 `sb-providers`，例如进程操作、网络发送与观测。驱动器和故障注入留在测试侧。
- `sb-sdk` 由可信宿主交付端口并连接纯逻辑组件。只向请求端交付收窄后的能力。禁止从 SDK 转导出后端、管理权限、存储连接或私有文件。可信独立装配的入口与普通内核 SDK 隔离。
- [ADR-049](../decisions/README.md) 限定 `execution` 为唯一生产适配器。`@omnioperator/protocols/isolation-v2` 仅供 execution 和 tests 使用，`@omnioperator/composition/isolated` 仅供可信宿主与 tests 使用。[ADR-050](../decisions/README.md) 的 `@omnioperator/sb-recovery/settlement` 仅供 execution 和 tests 核查既有释放记录。上述子入口均须按包名导入。其余私有文件和 K01–K15 的反向引用继续拒绝。
- 两个系统中的测试包均不能被生产模块直接或间接引用。独立验收驱动还须单独验证其运行图不加载内核实现。声明图与真实源码图分别检查，任何一项通过都不能替代另一项。

## N18 运行时边界

RT 行先声明允许的依赖，模块随节点落地。纯逻辑包只读公开契约。rt-adapters 仅接收已有绑定 SDK，不进入 K16、Sandbox 或内核私有端口。rt-composition 不创建管理身份。模型网络只在 rt-providers，SQLite 只在 rt-persistence 的 sqlite.ts。详见[职责和威胁模型](RUNTIME.md)。

## 导入与装配约束

1. 工程依赖按解析后的真实目标归类。相对引用、包别名、类型引用、再导出和动态导入执行同一规则。运行时可变的模块路径不进入可信核心。
2. 不允许通过共享工具包、聚合出口或类型文件间接暴露数据库、门禁管理器、宿主私钥或执行后端。内部模块可以协作，不得形成循环初始化。
3. 微内核的平台分支归 `platform`，内核 SQLite 驱动及迁移执行归 `storage`，日志输出归 `diagnostics`。两个核心均不直接读文件、环境变量、系统时钟、网络或进程，也不直接打开数据库。Sandbox 仅允许 `sandbox/providers/src/journal.ts` 使用 `node:sqlite` 连接专有环境登记库。此端口不得打开微内核数据库，`sb-recovery` 只消费独立登记端口。
4. K16 只连接依赖并交给 K01 启动。宿主显式传入后端，未注入时缺少相应能力。生产装配不导入 `testing`。独立驱动器从外部注入模拟后端，不存在“缺少后端就加载模拟器”的生产分支。
5. 普通调用方和测试插件仅获得授权后的 SDK 接口。只有受信宿主可取得管理入口。第三方进程内插件不在本阶段支持范围。
6. 工程脚本和文档校验独立于运行时导入图，不作为运行依赖。未来新增组件先更新此表并记录影响，未归类路径不能自动获得跨层权限。

## 如何判断该放在哪一层

| 需求 | 所属位置 | 禁止的捷径 |
| --- | --- | --- |
| 增加一种存储方式 | 实现 P12，交由 K16 选择 | 在核心按数据库类型分支 |
| 保留一次操作的副作用回执 | K06 形成结算，K09 原子落盘，K13 读取恢复 | 通过日志文本判断是否重试 |
| 验证无隔离后端时拒绝执行 | K05 判定，K06 阻止派发，测试层检查次数 | 平台适配器绕过授权执行 |
| 测试租约到期 | 测试驱动器注入可控时钟 | 给正式 SDK 增加修改时间的接口 |
| 未来新增工作流调度 | 上层通过 SDK 组合任务原语 | 在 K10 写入 Agent 角色和任务图 |

## 验证层次

N00 检查这张声明表的标识、允许边、可达性和循环。N02 建立对真实源码和工作区依赖的检查，至少用以下反例证明检查有效。N03 与 N04 在实际模块上复跑。

- 允许 `services → core`、`storage → protocols` 及测试驱动向装配入口注入替身。
- 拒绝 `core → services`、`core → storage`、`protocols → core`、`sdk → composition`、`composition → testing`。
- 拒绝通过别名访问私有文件、仅类型引用上层、跨层再导出、核心中导入数据库驱动以及模块内部的循环依赖。
- 仓库根部的 `xuexi/` 仅供本地只读对照，根部的 `temp/` 供本地审计和临时产物使用，`docs/research/` 供本地研究资料使用。三者都不属于工作区包或构建输入。依赖检查只跳过这三个精确目录的枚举，仍拒绝解析到其中的引用。其他位置的同名目录照常检查。

N03 对静态 JSON 数据启用同层读取。仅允许组件引用本组件 `src/` 内的 JSON，跨层访问必须经公开代码端口，禁止直接读取其他组件的内部数据文件。允许和拒绝样例见 [源码依赖测试](../../tests/architecture/dependencies.test.ts)。工程生成脚本在运行图之外读取源文件。仅凭声明图无环不能证明未来源码合规。

第七阶段按 [ADR-308](../decisions/README.md#adr-308-大工程传输与任务授权) 增加容器预检。仅 `kernel/composition/src/qualification-v1.ts` 和测试可导入 `execution/qualification-v1`。仅 `product/composition/src/engineering-runtime.ts` 和测试可导入 `composition/qualification-v1`。预检不会签发探测证明、许可或可执行句柄。原开发入口和默认装配不变。

第五阶段增量入口限定在原有依赖方向内。execution/lease-v1 只由 K16 的 development-v1 绑定，sb-providers/lease-v1 只由 execution 接入。工程宿主的受信增量端口只提供给 coding-pack 及测试，coding-pack 增量装配只对测试与显式受信入口开放。普通 SDK、模型和领域包不能获得底层写端口。

第六阶段允许 product-host 通过 go-v1 装配受信模型。第七阶段另允许 product-host 经 rt-providers/catalogue-v1 选择固定供应商和发现模型。该子入口的其他消费者仅限测试，网页与 SDK 不直接依赖它。product-sdk/model-v1 只允许 omnicode 和测试读取模型绑定、配置本机或 Go 模型。pd-contracts/model-v1 仅允许 product-core、interfaces/sdk/src/model-v1.ts 与测试导入。终端不直接取得 workbench-v1，HTTP 不接入模型写命令。产品宿主中仅 product/composition/src/engineering.ts 及其受信计划拆分 product/composition/src/engineering-plan.ts 使用 protocols/isolation-v4 与 development-v1 的组合权限。计划拆分只允许具名的 `bindingOf`、`describeContent`、`manifestDigest` 和类型 `ExecutionRef`，以及 `discoverSuites`，不能取得 `openContent`、执行装配或其他治理入口。仅 product/composition/src/engineering-runtime.ts 可装配 engineering-host/workspace-v1 和 composition/qualification-v1，见 [ADR-383](../decisions/README.md#adr-383-工程作业装配与资源释放)。engineering-host/snapshot-v1 只允许 product/composition/src/engineering.ts 和测试使用，按已审批文件绑定不可变输入，候选状态只在隔离工作目录传递。Bridge V2 的受信客户机、宿主和快照组件均为 product-host 私有模块，外部组件只用身份绑定后的业务接口。`engineering-validator.ts` 只接收执行入口注入的只读主机、候选恢复和回执回调，负责验证证据与写入审核事实，不得装配隔离、审批或调度。产品层数据库驱动只允许 product/persistence/src/sqlite.ts 使用。项目子进程是宿主，不向 SDK、API、TUI 或 CLI 转交装配权限。产品自检、发布和恢复脚本不得被生产工作区包导入。

第七阶段按 [ADR-182](../decisions/README.md#adr-182--复验凭据的复读与缺证保护) 允许 `product/composition/src/verification.ts` 从 `protocols/isolation-v4` 静态具名导入 `bindingOf` 及只读类型 `ExecutionRef`，按历史执行引用重算绑定。该处不得打开内容通道或取得装配能力。工程执行装配继续归 `engineering.ts`。

按 [ADR-185](../decisions/README.md#adr-185-windows-授信源文件的系统读取核对)，`product-host` 仅允许 `ntfs.ts`、`ntfs-worker.ts` 引用内置线程模块。仅 `bridge.ts`、`repository.ts` 和 `ntfs-worker.ts` 可引用子进程模块，分别负责可信桥、预登记版本控制和固定本机读取检查。工作区使用私有入口，SDK 与 Web 不获得启动程序的能力。

[ADR-241](../decisions/README.md#adr-241-独立-sandbox-受信负载装配) 新增独立受信装配的 `@omnioperator/sb-sdk/workload-v1` 和 `@omnioperator/sb-providers/workload-v1`。仓内仅 tests 可以按上述精确包名跨包引用，平台端口由装配者注入。生产 execution、默认 SDK 及 K16 不自动接入。新增消费者须先评审批准、恢复和迁移。

[ADR-242](../decisions/README.md#adr-242-runtime-工具投影版本与原调用事实) 的 `rt-contracts/facts-v1` 是内部会话诊断资料，仅供 rt-loop、rt-tools、rt-adapters、rt-persistence、rt-composition 和测试。受信只读入口 `rt-composition/facts-v1` 仅供 owa-adapters 和测试，须使用仍有效的原会话或受管 Worker 句柄。普通 SDK、供应商和模型都不能按任意 ID 读取。

[ADR-326](../decisions/README.md#adr-326-main-响应与-worker-并发) 的 `rt-composition/dispatch-v1` 仅向 owa/adapters/src/index.ts 和测试提供本机受管实例的配置和 Main 入口。[ADR-387](../decisions/README.md#adr-387-受管-worker-的跨段总额度) 在同一受限入口绑定 Worker 的整笔步数和工具数，预检与运行使用同一份额度。`owa-adapters/dispatch-v1` 只供 owa/composition/src/index.ts 在打开项目时绑定一次 Worker 并发数、同包 reporting.ts 绑定当次总结节选以及测试使用。按 [ADR-327](../decisions/README.md#adr-327-main-断电后的新请求) 同时核对原项目未获答复的单步 Main 记录，不对外提供历史或重发接口。

[ADR-328](../decisions/README.md#adr-328-模型工具批次的私有回传) 的 `rt-contracts/observation-v1` 只由 rt-context、rt-gateway/observation-v1 和测试复用压缩参数格式，不提供记录或元数据读取。

[ADR-325](../decisions/README.md#adr-325-供应商拒绝与重发) 的 `rt-contracts/rejection-v1` 仅供 rt-providers、rt-loop 和测试区分流前拒绝的重试条件。产品团队只通过 catalogue-v1 查询是否临时限流，不能创建此类凭证。

`rt-contracts/tool-fault-v1` 仅供 rt-adapters、rt-tools、rt-loop 和测试传递封闭错误码。该关联只在本次调用中有效，跨进程保留原 RT05 和 RT15 字段。

`rt-budget/plan-v1` 仅供 rt-loop、rt-composition、product-host 与测试。受管协作通过 rt-composition/facts-v1 使用同一项只读计算。预算估算不产生授权、调用或计费。

`rt-budget/input-v1` 仅供 rt-loop、[ADR-332](../decisions/README.md#adr-332-当前计划索引与-main-总结) 的 runtime/composition/src/dispatch-v1.ts 与测试测算下一次决策可用的输入额度。受管 Main 在发起总结前按当前模型的窗口、输出、计价与授权预算决定是否节选，最终整帧核对仍由运行时负责。产品预检仍走原有预算入口，不能读取运行时账目。

[ADR-243](../decisions/README.md#adr-243-受信目标范围和分配回报) 在既有依赖方向增加 `owa-adapters/facts-v1`，仅 owa-composition 和测试可用。只允许 `product/composition/src/engineering.ts` 与测试跨包导入 `owa-composition/work-v1`。普通 SDK、ARCS、领域和网页不获得受管运行时观察权或工程装配能力。

[ADR-244](../decisions/README.md#adr-244-绑定工程快照执行事实和引用保护) 的 cp-core/refs-v1 限 git-governance、engineering-host、product/composition/src/repository.ts 及测试。engineering-host/observations-v1 限 coding-pack 和测试。coding-pack/project-v1 限 product/composition/src/engineering.ts 和测试。不可从普通 SDK、模型和界面读出受信装配、插件或未投影的正文。

[ADR-267](../decisions/README.md#adr-267-长输入与失败结算) 的 `rt-contracts/inputs-v1` 仅供 rt-loop、rt-session、rt-persistence、rt-recovery 与测试共享队列投影和丢弃逻辑，不向 SDK、模型或产品层公开。

[ADR-268](../decisions/README.md#adr-268-工作台长消息与引导领取) 的 `rt-gateway/turn-v1` 仅限 rt-composition 的 managed-v1 与 dispatch-v1、product-host 的 main、engineering、team-tasks 及测试。规划格式由宿主解释。模块任务只在对应分配的网关内还原正文。长标量入口 `pd-contracts/turn-v1` 仅限 product-core、product-host、product-store 和测试，原通用解码器与公开接口保留。

[ADR-274](../decisions/README.md#adr-274-超长调用与用量结算) 的 `rt-contracts/call-limit-v1` 仅供 rt-model、rt-loop、rt-gateway 的 turn-v1 和测试使用。按 [ADR-299](../decisions/README.md#adr-299-模块工具参数与局部纠正) 在受信轮次入口只投影已确认拒绝的工具名、参数长度与实际用量，不含异常构造器、参数正文、授权或可派发意图。供应商只能提供原始响应帧。

[ADR-276](../decisions/README.md#adr-276-模块开发会话与分批交付) 的 `owa-composition/work-v2` 只向 `product/composition/src/development-team.ts` 和测试提供任务归属、依赖顺序和接口路由校验。目标沿用已授权的集合。它不授予文件权限，不能调用工具。原 work-v1 继续负责单次执行与证据核对。

[ADR-281](../decisions/README.md#adr-281-连续执行与模块证据的接口归属) 的 `rt-budget/windows-v1` 只允许 rt-loop 与测试导入。工程观察 `engineering-host/observations-v2` 只允许 coding-pack 的 project-v2 与测试导入。`coding-pack/project-v2` 和 `owa-composition/module-v1` 只允许 product/composition/src/engineering.ts 与测试导入。既有层间依赖方向保持不变。

`rt-budget/continuation-v1` 只允许 rt-loop 与测试导入。它只封装已结算事实驱动的分段续接判定，不创建授权、工具调用或计费记录。其他运行时、产品层和公开 SDK 不能直接使用该入口。

[ADR-331](../decisions/README.md#adr-331-项目记录与外部帧分别核对) 的 `protocols/record-v1` 只供 infrastructure/project-store/src/sqlite.ts、owa/contracts/src/record-v1.ts、owa/core/src/scheduler.ts 和测试使用。该入口不解码外部消息，不改变公开 P01 编码与指纹限制。ow-contracts/record-v1 只允许 owa-core、owa-composition 和测试导入，复用 OW 原入口和权威 Schema。

[ADR-345](../decisions/README.md#adr-345-工程模型路由和外发结算) 的 `rt-providers/http-v1` 只供 models/providers/src/index.ts 和测试把真实 HTTP 失败归入同一外发分类。MD 不能直接构造流前拒绝凭证，产品宿主、插件及客户端不能访问该入口。

[ADR-346](../decisions/README.md#adr-346-owa-路由身份与冻结事实边界) 与 [ADR-351](../decisions/README.md#adr-351-owa-路由身份保持冻结根入口) 共同约束通道路由身份。OWA 组合和测试只从 `owa-adapters/channel-binding` 专用子入口读取，`owa-adapters` 根入口及 `owa-adapters/facts-v1` 保持历史冻结声明，不承载新的投递能力。

[ADR-347](../decisions/README.md#adr-347-产品渠道身份和-main-查询窗口) 的 Webhook 身份派生和路由快照仅属于 product-daemon，Main 查询窗口压缩仅属于 product-host 的 `main-queries` 与 `main`。客户端、普通 SDK 和 OWA 不读取这些私有诊断。
