# 模型与编程能力系统 · 受信装配和恢复手册

2026-12-13 · 受管开发技术基线。进度只看[第五阶段表](../roadmap/PHASE5.md)。[架构与威胁](../architecture/ENGINEERING.md)、[分层规则](../architecture/DEPENDENCIES.md)、[声明基线](../../coding/contracts/baselines/public-1.0.0.json)、[工程验收](../acceptance/N112.md)。

## 运行的最小单元

安装和验证使用 Node 24.16.0、pnpm 11.25.0，先在根目录运行 `pnpm install --frozen-lockfile --ignore-scripts`。不需要生产模型、用户代码或用户凭证。

| 入口 | 实际检查 |
| --- | --- |
| `pnpm run check:engineering` | [MD](../protocols/models/README.md)、[EX](../protocols/extensions/README.md)、[CP](../protocols/coding/README.md) 的类型、版本与声明指纹，阶段记录链接 |
| `pnpm run coding:smoke` | 文件观察、单一替换、内存 TypeScript、测试选择、账本开关 |
| `pnpm run test:models` | 仅回环服务，Chat、Responses、Messages 工具和后续回答、未知预留恢复 |
| `pnpm run test:extensions` | 受信包、技能、MCP 协议和 HTTP 回环 |
| `pnpm run test:git-agent` | 临时 Git 仓库、精确目标旧值、两个 file 远端及丢失确认 |
| `pnpm run test:test-agent` | 选择测试、独立证据、过期、交付摘要与审查 |
| `pnpm run test:engineering-recovery` | 受控故障与独立 SQLite 重开 |
| `pnpm run test:engineering` | 本机全部工程及模型测试，缺少专用环境的路径明确跳过 |
| `pnpm run test:engineering-isolation` | 只在专用 Linux 上显式运行，缺少清单或后端时拒绝 |
| `pnpm run coding:bridge` | 仅显式启动，在预置 VZ 客户机完成一次合成写入和两次重连核查 |
| `pnpm run coding:baseline` | 9 轮[短测与对照](../acceptance/CODING_BASELINE.md) |
| `pnpm run verify` | 前四阶段回归、工程检查及各离线独立驱动 |

已构建时可直接运行 `pnpm exec vitest run tests/engineering/tree.test.ts` 等相关文件。提交前复跑受影响构建。真实模型和容器始终独立留证。

## 模型侧

1. 由可信宿主创建 `createModelHost(policy, now, usageJournal)`。配置明确指定项目、允许提供方、请求上限、Token、费用与到期时间。纯内存实验可以不传第三个参数。持久项目通过 `ledger.usageJournal(accountId)` 提供同一费用账户，账户 ID 必须跨重启稳定。一个账户只能交给一个模型宿主。
2. `registerProvider` 同时登记提供方、具体模型和价格。模型能力由受信探测或配置确认，缺失或未验证的能力不能承接要求它的角色。API 密钥仅以引用登记。切换端点要提高修订号并重新绑定。
3. `resolveProfile` 按受信候选顺序过滤健康、隐私、能力、上下文与价格。用 `createBinding` 固定角色和价格版本。Main 的工具表必须为空，授权配置不得由模型对话更新。
4. `bindProvider` 接收绑定、项目、执行者、逻辑会话、最终外发检查和取密钥回调。回环只接受明确的本机 HTTP，禁用凭证。外部绑定要求 HTTPS，适配器不追随跳转。OpenCode Go 只有匹配其配置的 Chat 模型才使用独立逻辑会话标识。
5. `assemble` 处理完整模型结果，增量只供显示。各协议按自身结束条件核对工具与参数。流中断不派发半个工具。每次请求先持久预留，收到用量按价格版本核销。旧进程未结算的预留在重开时记为未知，不补发或归零。收费统计以供应商实际账单校准。

参照[三协议回环用例](../../tests/models/providers.test.ts)及[带预算 OWA 的全链路用例](../../tests/engineering/owa.test.ts)。真实供应商测试只允许可信本机配置 `OPENCODE_GO_API_KEY`、`OMNI_LAB_COST_MICROS` 和 `OMNI_LAB_MAX_RATE_MICROS` 后显式运行 `pnpm run coding:live`。最后一个值为每百万 Token 计的保守计费上界，以美元微单位计，须覆盖输入、输出与缓存。未提供时拒绝，禁止通过写入项目文件来补齐。驱动只校验合成函数的操作符替换和结果反馈，不执行模型生成的任意程序。每轮最多 12 次请求、48000 Token、单次输出 2048 Token、两次修改尝试。该驱动的费用和用量是独立实验数据。

## 工程侧

| 使用者 | 模块与入口 | 持有的权限和数据 |
| --- | --- | --- |
| 可信装配 | `@omnioperator/composition/development-v1` 的 `createDevelopmentKernel` | 已探测镜像、受信执行描述、作用域复核、受管 Kernel 入口 |
| 可信装配 | `@omnioperator/engineering-host` 的 `createCodingHost`、`prepareIsolatedAction` | 绑定 Client、授权引用、工作目标、独立账本、受限投影和操作关联 |
| 可信装配 | `@omnioperator/engineering-host/inputs-v1` 的 `bindInputs` | 消费可信仓库观察快照、离线锁定依赖及原始回执验证器 |
| 可信装配 | `@omnioperator/engineering-host/workspace-v1` 的 `openCandidateWorkspace` | 选择性保留候选正文，检查项目、委派、操作、内容和当前读权 |
| 可信装配 | `@omnioperator/coding-pack` 的 `activateCodingPack`、`assemble` | 包清单、领域清单、OWA 与 RT 绑定、关闭及排空 |
| 普通调用端 | 预绑定的 `client(assignment)` 返回值 | 仅 `describe`、`inspect`、`report`，禁止把完整包宿主交给调用方 |
| Worker | 允许范围内的 `read`、`edit`、`test` | 限定路径文件、观察摘要、候选摘要和预登记套件结果 |
| 受信审查者 | `selectTests`、`fingerprint`、`deliveryBasis`、`reviewDelivery` | 从权威历史重建测试计划、来源和待决操作，独立计算预期依据 |

### 装配顺序

1. 首先恢复 Kernel、Sandbox 和 RT 的现有历史绑定。确认项目私有根与工作目录互不重叠。使用目录真实绝对路径。默认 `openEngineeringLedger` 只保存操作事实、摘要和预算。若宿主授权保留完整候选，改用 `openCandidateWorkspace` 取得同一账本，拒绝重复打开。Windows 的私有目录 ACL 由受信宿主保证。
2. 由受信观察器生成文件数组，每项为相对路径和文本。使用 `bindInputs.project` 校验来源操作、回执、仓库修订和内容摘要。严禁把任意宿主路径交给模型。WB 1.54 以上的 UTF-8 快照内存树至多 65,536 个文件、每个 256 MiB、总计 2 GiB。旧工作台版本按原锁保留 16,384 个文件、64 MiB 和 512 MiB。容器单次封装输入另有限制，工具参数仍按协议分段传输，结果最多 4000 字节。
3. 需要离线依赖时通过 `bindInputs.mount` 传入 CP04 环境、CP14 计划、受信的精确清单及解析器。本版支持最多 32 个无脚本、版本精确且可平铺的 JS 模块，可包含可达、无环的传递依赖，检查来源、锁、版本、内容摘要、工具链和读取范围。只展开 JS 与 JSON 数据。拒绝自带 node_modules、任意安装脚本、符号链接和隐式联网。解析器只可读取已核准的投影。
4. 将受信构建的 `development-guest.js` 固定为容器单一入口。宿主按[登记约束](../protocols/P15-V3.md)注册任务，发起者只取得绑定的 Client。审批人通过独立管理身份核对同一请求指纹。运行时只能追加已核准描述，不能选择程序、网络或挂载。
5. Worker 在一次分配内先读取再修改，摘要或观察过期即停止。测试目标按名字匹配宿主的受信命令。测试本身失败和实际命令未执行分别记录。受信一次性动作支持预登记命令、明确授权的短时 Shell、隔离 stdio 和私有 Git 工作树。每个动作须单独授权，模型工具表不提供任意命令。
6. 普通工具通过 coding-v2 绑定，内核使用 K12 独占、K06 结算及 SB 的停止证明。宿主复核私有输出文件身份、长度、回执摘要和结构后，才允许 RT 将有限结果作为不可信数据加入后续模型请求。不能用模型声称的成功生成证据。
7. 对照 [OWA 驱动](../../tests/engineering/owa.test.ts)复核完整候选。用冻结的任务修订、契约、权限和验证环境计算测试指纹。宿主从自己的事实记录生成 `deliveryBasis`，只允许独立验证者传入可信来源函数。合入、标签、远端发布逐项独立审批。

## 真实开发环境的复验

macOS 本次使用独立 Lima VZ 虚拟机，关闭用户目录挂载、SSH Agent 转发及业务端口转发，仅使用本机管理连接。直接运行在其中的 Ubuntu 24.04 arm64。虚拟机由受信宿主预置，断线核查走下方的开发桥。已受信的同等 Linux 实验环境可直接运行下列命令。

专用环境需要非 root 用户、可用的本地 Docker Unix 套接字、cgroup v2、锁定版 Node 和 pnpm，并预装 Git、dash、Python 3.12、Go 1.22、Rust 工具链、GCC 及 clangd-18。只允许使用测试环境内可信二进制。构建脚本按 Ubuntu 路径取依赖，产出本地镜像及一个新的清单，拒绝覆盖旧清单。镜像内容随受信环境变化，须重新登记镜像和程序摘要。

```sh
pnpm install --frozen-lockfile --ignore-scripts
lab="$(mktemp -d)"
bash scripts/build-engineering-fixture.sh "$lab/fixture.json"
OMNI_CONTAINER_FIXTURE="$lab/fixture.json" pnpm run test:engineering-isolation
```

真实测试由[隔离驱动](../../scripts/test-engineering-isolation.mjs)限定套件。普通 macOS 和 Windows 缺少容器能力时不执行用户命令。遇到镜像、目录、期限、挂载、停止证据或资源条件不满足时拒绝执行。试验结束检查 `docker ps -aq --filter label=omni.attempt` 并按试验清单核销临时环境。仅清理本次试验的资源。

## 恢复与停机

- 账本在私有根的 `engineering-v1` 子目录独占自己的 SQLite 存储。授权的候选内容写入独立私有工件，先校验再随操作意图登记。未登记的孤立文件在重新装配时清理。内容包含源码，存储没有应用层加密，应按项目数据保护。
- 重开先查看 `pending(workspace)`。通过 `recover` 的检查端口用原主体和键查内核。只接受最终回执、正确操作归属、清理完成和明确效果。成功仍需受信观察者验证实际结果。缺失、未停止、摘要不符和未知效果继续阻塞同一工作区。
- `restore` 只返回已结算的同范围候选。工作树提交的候选与主树分开保存，主树版本不随候选生成而改变。内容被篡改、任务修订变化、授权过期或其他写入尚未核销时拒绝恢复。
- Git 发布由 `preparePublication`、`advancePublication`、`reconcileRemotes` 通过注入端口推进。写前先记录发送意图，返回不明时只核对原操作和目标旧值。多个目标的结果分别保留。持久受管仓库另见下方 Git 工作台。公开服务端凭证不进入容器。
- 关闭时停止接单，核查未知状态，等待工作者和连接排空，再关闭包、内核和私有账本。普通工具停用和撤权不能替代底层清理。回滚时先归档未核销状态，切回旧装配入口。旧入口不可写入新项目事实。

## 扩展和语言支持

`cp-intelligence` 从已授权文件构建封闭 TypeScript 服务。只加载传入的 JS/TS 文件，禁用宿主隐式发现。类型库缺失时诊断能力受限。目录规范和技能均作为不可信正文，读取前重新验证作用域与摘要。`ex-core` 的 `httpTransport` 实现 [MCP 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) 单响应子集，实际传输依赖受信目标网关。HTTP 使用回环测试，另在受控容器实际启动 stdio 服务。未知结果不能重发，跨宿主或跨代次必须重新握手并重新确认授权。

## 补充入口与操作步骤

以下入口需用版本化子路径导入，原有 28 组基线未修改。新增[治理声明锁](../../coding/contracts/baselines/governance-1.0.0.json)和[依赖读取声明锁](../../coding/contracts/baselines/mirror-1.0.0.json)。跨层检查限制装配者，普通客户端不持有这些对象。

### 工具参数及检索

1. 只有 coding-v2 端口绑定的工具支持嵌套参数。对象每层显式封闭，最多 5 层、128 个声明节点，数组必须给出不超过 64 的 maxItems。嵌套字符串最多 8192 字符，实参数量受 512 节点和既有 Call 上限约束。拒绝重复字段、保留控制字段、不安全整数和不支持的 Schema 关键字。普通 RT 工具仍只接受标量字段。
2. openTree.search 在同一份有界快照上执行 CP09。text 是字面值，symbol 以 Unicode 标识符分词，不能据此认定语义引用。glob 以相对路径为单位，支持单段星号、问号和完整路径段双星号。regex 逐行处理锚点、字符类、点号和单字符量词，不支持分组、分支及回溯引用。计算超过预算时抛出 LIMIT，禁止向外部程序回退。权限或修订变化后从新首页开始。相同补丁键再查询也需拥有原路径权限。

### 依赖镜像

通过 `@omnioperator/engineering-host/mirror-v1` 的 mirrorApprovals 形成目标和凭证两项独立批准摘要。受信宿主保存原操作意图并以 acquire 一次性绑定已获准的 SB 通道，缺少权限拒绝。mountMirror 使用不同的代用检查路径及公开内容路径。前者只返回状态，后者只取不超过 16 KiB 的 JSON 文件对数组。核对锁定的树摘要、实际批准、目标和结算回执，再由 inputs-v1 装入一个无安装脚本的直接 JS 依赖。

此协议面向预登记的小型镜像，不处理 npm 压缩包、自动解析间接版本或通用安装。端口需要宿主按原请求键实现一次性受理、实际停止证明和未决效果核查。网络和代用测试使用本地 TLS、临时凭证及真实 SB 通道，未把测试的受理和结算替身作为 K06 实际许可。

### 规范、知识与本地技能

- `@omnioperator/coding-pack/context-v1` 的 bindKnowledge 接收该项目受信 OWA 控制端的 remember、find 和宿主绑定的 project。使用版本条件写入，通过 project 每次重新核对读取者、可见性、期限和关联工件。forget 创建无标签、无正文的替代版本，原有审计历史继续保留。禁止将其解释为数据库物理销毁或撤回先前外发信息。
- discoverSkills 只扫描已授权快照的 `skills/<name>/SKILL.json`。清单使用 EX06，同目录 SKILL.md 的摘要须一致。额外资源只允许明确列出的 Markdown、文本和 JSON，至多 16 个，每个不超过 16 KiB。撤权、任务变化、树修订和关闭后拒绝读取。只读文本不能提升权限或自动运行脚本。

### 候选集成、目标核查及测试发现

`@omnioperator/coding-pack/governance-v1` 提供三个行为。调用样例见[实际 Git 双端与恢复](../../tests/engineering/git.test.ts)和[套件发现](../../tests/engineering/catalog.test.ts)。

1. proposeIntegration 输入基线、当前和候选快照。只有同一基线下不相交的保守行区间才自动合成。删除和修改冲突、同名新增、重叠修改均返回冲突清单。解决意见须绑定三个摘要、相对路径及所选正文，输入变化后重新批准。合成的候选须独立复验，不能自行更改 Git 引用。
2. bindReferences 绑定工程账本、项目、仓库、原执行者、分配、代次、规则、期限和远端目录。prepare 只记录提议。独立授权通过后 advance 在发送前以条件更新登记目标占用。中断后重建同一绑定，用 inspect 取回原键，advance 只对 sent、review 进行权威查询。没有清理或结果证据时保持占用，其他远端独立推进。标签必须从零值创建。真实端口必须受微内核许可约束，禁止把测试的本机 Git 驱动用于用户仓库。
3. discoverSuites 在指定快照上识别 JS/TS、Python、Go、Rust、Java 及 CMake 框架线索。只有已登记且匹配工作目录的 CP20 套件可供选择。unresolved 保留无对应套件的线索，需进一步核查。禁止执行仓库声明的脚本或直接导入配置。共享锁文件和未归类改动要求全模块覆盖。

## Workbench V1 可信装配

由受信宿主通过 `@omnioperator/coding-pack/workbench-v1` 选择下列端口。普通客户端只消费已绑定的投影。一次受理固定项目、主体、任务、代次、策略、目标、截止时间及工作区。改变任一项都要新建装配。新增表在独立工程账本内按需创建。

| 入口 | 受信宿主步骤与恢复 |
| --- | --- |
| `observeDirectory` | 传入已批准的绝对物理根、相对文件清单和逐项读权限。只允许本主体所有的普通单链接 UTF-8 文件。每 64 个文件一个检索分块。WB 1.54 以上上限为 65,536 文件、单文件 256 MiB、总计 2 GiB，旧客户端按兼容锁使用较小上限。索引只保留身份和摘要。消费时按原路径重新核实，对外投影沿用同一候选容量 |
| `exchange` 和 `openPeer` | 由已认证连接提供双向通道。双方独立登记客户机、快照、程序、策略摘要和启动代次，每次交互只消耗一个挑战。断线后只用原键 inspect。收到 review、missing 或清理未知时不建立替代写入 |
| `prepareDownload` | 分开批准网络目标和代用。固定程序只输出请求行和返回的内容摘要。宿主在 GatewayBinding.open 内对实际操作和网络策略调用 connect。用户许可通过后 SB09 先核查身份，SB08 再从无凭证路径取包。inspect 确认 K06 结果和清理后才返回精确锁定的输入 |
| `openTaskWorkbench` | 固定调用方的 read、edit、test 与按范围筛选的 symbols、definition、skill、mcp_query 一起交给 Runtime Catalog。LSP 使用独立 clangd-18，每次调用重新 initialize，仅接受已给定的源文件和 UTF-16 坐标。技能仅以数据交付。MCP 的服务器、工具名和 Schema 全部由宿主预置。关闭先停止受理再排空原键，尚有在途工作时保持阻塞 |
| `openRepository` | 绑定专用容器入口、独占目标、合规署名和预先登记的两个本地远端。stage 只创建当前分配所属任务引用。refs.prepare 和 refs.advance 联合 CP19 意图、业务批准、内核许可及 Git 精确旧值检查。重开先对原 publication 调用 advance，禁止重新生成键或改绑目标 |

### 可重现的 macOS 开发桥

使用无共享挂载及端口转发的专属 Lima VZ 实例 `lab`。将同一提交导入客户机 `~/code`，冻结安装后在两端构建。只在客户机通过上述脚本构建镜像。客户机 `~/lab.json` 与本机 `OMNI_BRIDGE_FIXTURE` 指向的私有 JSON 需包含相同的 image、executableDigest、generation 正整数和 expires 毫秒截止时间。使用本次验证新分配的代次，预留足够的单轮时间。运行 `pnpm run coding:bridge`。驱动固定使用 Lima 管理连接及受控合成程序，不接收用户命令。在确认丢失后两次独立检查应得到同一回执，写出内容长度保持 1 字节。客户机内保留未核销目录直到查明效果，测试完成后按实例归属回收。

### 持久仓库和依赖

1. 使用 [repository-guest](../../sandbox/providers/src/repository-guest.ts) 编译后的文件作为专用工作区唯一 start.mjs。普通任务和开发程序不得复用它的 out 目录。Provider 只在入口逐字节匹配时接受 managed 子树，递归拒绝链接、越设备、异常属主及超额内容。当前开发入口上限为 65,536 项、单文件 256 MiB 和 2 GiB，总体仍受物理内存、磁盘与授权影响。所有输出按当前 WB 能力协商的上限校验，配额不足时先排空并核查历史。
2. 仓库采用独立裸库与按提交号命名的版本目录。多文件先建私有候选，完整同步后再移动引用。读取前验证 Git 树与实际文件，文件不一致阻止切换。只有持有整个受管快照读写权的宿主可以提交全量替换。旧值或祖先不匹配时保留原成果。归档和清理当前任务分支用同一引用事务，归档引用不可覆盖。永久技术快照拒绝修改。
3. 双远端验收用两个独立本地 Git 对象库。每端均独立审批、推送和观察。只有目标提交一致才可接受联合交付。此入口不携带公网凭证，不对任意用户脏工作树就地覆盖。现有用户仓库以明确清单导入，提交在上述独立库内完成。
4. 镜像传输只接受受信单包。离线安装按完整锁递归核对最多 32 个平铺的精确版本 JS 模块，拒绝缺失、环、游离项、脚本、同名多版本和未知来源。禁止隧道、任意 URL、执行安装脚本及解析浮动版本。

## 受信工程输入和按操作读取结果

按 [ADR-244](../decisions/README.md#adr-244-绑定工程快照执行事实和引用保护) 在受信装配中从 coding-pack/project-v1 打开 openProjectInputs。传入经原操作核实的 Snapshot、当前授权与基线回调。需要依赖时提供受信的 CP04、CP14 和逐包投影。返回的对象仅供工程装配，不得传给模型、网页或第三方插件。

1. read 只接受相对路径。下一页回传前页 cursor。单页 JSON 至多 4000 字节，按 Unicode 标量切分，start 是 UTF-16 偏移。引用绑定内容、来源、授权、环境和任务代次。换树后关闭旧对象再绑定。
2. preview 使用上次读取的 reference 和文件摘要。每批最多 64 个 CP10 区段，所有上下文必须在同一原文唯一、互不重叠。保留 BOM 和换行。依赖只读。预览产生的数据只供受信候选装配，执行与交付仍需各自审批、回执及隔离证明。
3. plan 按候选相对挂载树的实际差异选择套件。verify 重新计算，校验原项目、工作区、生产者、策略、依赖、候选和独立证据。只支持相同路径集，增删移动需另走原有路径。use 仅接受受信宿主提供的插件实现，核实 EX 登记、代次与工具许可。业务程序始终通过已绑定的隔离端口运行。先停新调用，再按 EX 禁用、排空、卸载，最后关闭输入。
4. 原模型工具在完整文件回执超过 4000 字节时可请求 sha256-v1。宿主只从已批准的输入或补丁预览复原内容，核对客体文件字节数、摘要及原执行回执后才投影。read 投影仍受 8192 字节限制，登记参数仍小于 24000 字节。observedActions 只读真实绑定的工具目标和套件，不向模型提供新的能力。
5. 受管引用使用 cp-core/refs-v1 中的六个快照名作为保护下限。仓库客体独立运行，check:engineering 核对其内置名单。普通名称仍须通过原有引用名、预期旧值及授权检查。
