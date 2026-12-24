# 第五阶段评审 · 模型、插件与工程交付能力

[项目总览与验证](README.md) · [N65–N112](../roadmap/PHASE5.md) · [工程架构](../architecture/ENGINEERING.md) · [运行手册](../specifications/CODING.md) · [MD](../protocols/models/README.md) · [EX](../protocols/extensions/README.md) · [CP](../protocols/coding/README.md) · [场景证据](../acceptance/CODING_SCENARIOS.md)

**当前成果**　[串行优化后的复核](#串行优化后的复核) · [本阶段验收记录](../acceptance/PHASE5-OPTIMIZATION.md)。以下分析保留优化前的实验和判断，便于对照改进效果。

## 结论

**工程能力是当前最限制项目规模的一层。** 一次读改测可以证明小候选发生了指定变化。要做已有 React 项目的跨组件修复，还需要找到相关源码、读取片段、修改多个位置、还原依赖、运行项目检查、看到失败位置、修正并重测。当前几乎每一步都有一个更早、更窄的入口限制。

底座已有文件树、编辑、检索、测试选择、候选合成、包治理、模型路由。日常产品只装配其中一部分。对照 `coding-pack@ea060b7`，MD、EX、CP、GitAgent、TestAgent 本组 41 个非生成源文件内容完全一致。影响当前工程行为的后续变化不少在 RT、产品装配、客体和网页。单看第五阶段的 Git 差异会低估现状变化，单看第五阶段的能力清单又会高估日常入口。

## 逐节点核实

| 节点与历史记录 | 已实现的价值 | 当前落差 |
| --- | --- | --- |
| [N65](../acceptance/N65.md)–[N68](../acceptance/N68.md) | 12 份 MD、8 份 EX、24 份 CP Schema，按受信子入口扩展 P15、SB、RT 和 OW | 协议结构校验通过。跨阶段的 RT 工具结果投影声明检查仍失败，见[第三阶段](03-runtime.md) |
| [N69](../acceptance/N69.md)–[N70](../acceptance/N70.md) | [EX 宿主](../../extensions/core/src/index.ts)校验依赖、信任、权限、代次、排空。[CP 作用域](../../coding/core/src/scope.ts)按任务、路径、期限及输入校验 | `external` 明确拒绝。能装配内建包、技能及受控 MCP，不能承诺任意第三方包可直接装载 |
| [N71](../acceptance/N71.md)–[N76](../acceptance/N76.md) | [模型主机](../../models/core/src/index.ts)按已验证特性、隐私、健康、上下文及价格筛选。[适配器](../../models/providers/src/index.ts)处理三类协议和凭证引用 | 产品另经 RT 的模型目录及会话入口选择具体模型。MD 支持的路由和价格能力不能直接算成 Super 实际启用的能力 |
| [N77](../acceptance/N77.md)–[N82](../acceptance/N82.md) | [开发装配](../../kernel/composition/src/development-v1.ts)、[续期](../../infrastructure/execution/src/lease-v1.ts)、[受控动作](../../coding/host/src/actions.ts)、[下载](../../coding/host/src/services-v1.ts)分别约束执行、后台工作与代用 | 受信端可以准备命令、短 Shell 等一次性动作，常规 Worker 没有通用命令工具。续租机制不能自动延长固定套件超时 |
| [N83](../acceptance/N83.md)–[N88](../acceptance/N88.md) | [树与观察](../../coding/core/src/tree.ts)、[检索](../../coding/core/src/search.ts)、[输入](../../coding/host/src/inputs-v1.ts)、[候选恢复](../../coding/host/src/workspace-v1.ts)能校验内容、旧观察、冲突和重开 | 树支持新增、移动、删除、多个变更预览。标准工具表只提供单文件读取、一次精确替换、一个命名检查。产品新建程序借助模板 |
| [N89](../acceptance/N89.md)–[N94](../acceptance/N94.md) | [项目记忆及技能](../../coding/pack/src/context-v1.ts)、[语义](../../coding/intelligence/src/index.ts)、[MCP](../../extensions/core/src/mcp.ts)、[Coding Pack](../../coding/pack/src/index.ts)有独立边界 | 项目规则是数据，不能授予权限。产品只开放固定扩展槽位，语言分析与变更后重建仍有限制 |
| [N95](../acceptance/N95.md)–[N100](../acceptance/N100.md) | [引用意图](../../coding/host/src/references-v1.ts)、[Git 治理](../../domains/git-agent/src/index.ts)、[候选合成](../../domains/git-agent/src/merge-v1.ts)按精确基准、目标占用、分端核查处理 | 第五阶段验证的是临时仓库和两个文件型远端。产品另有宿主仓库适配，没有证据表明当前 Super 调用了自动多候选合成 |
| [N101](../acceptance/N101.md)–[N106](../acceptance/N106.md) | [套件发现](../../domains/test-agent/src/catalog-v1.ts)、[影响与证据](../../domains/test-agent/src/index.ts)、[交付意见](../../coding/pack/src/index.ts#L59)能区分生产者、验证者、有效期、依赖指纹及未决记录 | 产品有目录选测与独立复验，但标准路径未完整使用多套件影响图及 CP24 意见。与产品里的同名交付函数职责不同 |
| [N107](../acceptance/N107.md)–[N112](../acceptance/N112.md) | 历史有专用 Linux 工程测试、故障切点、三平台回归、模型和短测。此次工程与模型组 131 通过、18 跳过 | [N108](../acceptance/N108.md)中 JS、TS、Python 检查行为，Go 编译、Rust 元数据、C 语法。[N110](../acceptance/N110.md)是合成函数补丁，初次结束确认失败后复验成功。[N111](../acceptance/N111.md)是 33 文件短测。三类证据范围不同 |

## 从“能发现”到“能完成”的五处断点

### 1. 模型供应商与角色能力

MD 的 `resolveProfile` 要求已验证特性，按配置顺序选择首个可用项。`createBinding` 固定提供方、模型与价格修订，支持按输入、缓存读写、输出定价。重开时未结预留转未知。[当前产品](../../product/composition/src/main.ts#L50)走 `chat` 或 [providerSession](../../runtime/providers/src/catalogue-v1.ts)，在工程适配中按角色调整流式接收、工具描述、输出上限和报告格式。工程额度使用 [s.rate](../../product/composition/src/engineering.ts#L244)，产品另做[累计预留](../../product/composition/src/runs.ts#L300)。

**风险**是“能列出模型”“能完成对话”“能完整提交工具参数”“能在本轮余量内完成任务”被当成同一个可用状态。Go 和其他入口的单次输出配置分别为 2048、8192，编辑字段仍限 2048。模型输出放宽也不会改变工具约束。

**建议**让模型服务提供一份按角色解析的版本化绑定，RT 负责流、完整调用与实耗，Product 负责项目同意、额度和密钥引用。先旁路比对当前选择及费用上界。不得为验证连接擅自发起付费请求、自动更换接收源码的供应商，或让两套计费逻辑同时扣费。

### 2. 读改工具的真实容量

| 层次 | 当前上限或行为 | 对工程的直接影响 |
| --- | --- | --- |
| [CP 内存树](../../coding/core/src/tree.ts#L33) | 至多 256 项，单文件 1 MiB，总文本 4 MiB，修订、路径别名和换行检查 | 能做比一次工具请求更大的事务。无法代表整个仓库都可交给模型 |
| [产品输入](../../product/composition/src/engineering.ts#L137) | 普通项 < 3600 字节，所选条目 JSON 合计 < 20000 字节，复验也核对 | 6 个各 3400 字节的小文件已经在手动配置被 `BUDGET` 拒绝。把工程切成许多小文件仍有总量约束 |
| [目录与宿主](../../coding/host/src/index.ts#L43) | 每个字符串字段最大长度 2048，`before` 必须非空且唯一。按当前摘要匹配。读与改返回体 ≤ 4000 字节，计划 < 24000 字节 | 一次只替换一段。两处相距超过上限的改动要再次读取。即使很短的补丁，也可能因整个结果编码过大被拒 |
| [模型工具过滤](../../product/composition/src/main.ts#L218) | 简单单文件路径成功改完后先测试，测试通过后要求报告。多文件路径每批 1 个工具 | 单文件任务第一处改动通过语法检查后，可能没有继续读取修改第二处的机会。不能以单次检查成功推断所有语义目标完成 |
| [客体](../../sandbox/providers/src/development-guest.ts)及[回执投影](../../coding/host/src/index.ts#L202) | 测试主要返回状态、退出码、输出摘要和候选摘要 | 能复核身份，却缺少用于下一轮修复的行列、断言差异及安全裁剪后的原因 |

**本轮边界实验。** 在独立临时目录，用真实 `createCodingHost`、RT `Catalog.plan` 和绑定的 `read` 端口。登记替身只计数并返回拒绝，故没有内核执行。路径为 `index.js`，操作键 64 位，下面统计包含键、路径和文本的 JSON。

| 输入 | 原文 UTF-8 字节 | 返回体字节 | 到达受信登记次数 |
| --- | ---: | ---: | ---: |
| 3500 个英文字母 a | 3500 | 3613 | 1 |
| 3500 个双引号 | 3500 | 7113 | 0 |
| 3500 个换行 | 3500 | 7113 | 0 |
| 两个斜杠和 1100 个汉字 | 3302 | 3415 | 1 |

同批用有效编辑参数，仅改变 `after` 的 ASCII 长度。2048 可生成一个意图，2049 在目录即 `INVALID`。前表中到达登记与登记前失败都可返回 `DENIED`。这说明靠终态无法追溯哪一关拒绝。历史请求没有保留足以重建的参数，不能据此断言当晚那三次编辑的具体原因。

**优先改法**是把读取范围、文件版本和补丁作为一等输入。先支持按行读取、查找唯一上下文、多个不重叠区段的原子预览，再增加按批准清单的新建、移动、删除。变更只传片段及受控内容引用，沿用 CP 树和候选账本。每一步保留实际字节、上限、是否登记、是否执行。编辑失败只能在已知未提交或已确认无效果时按原规则纠正。

### 3. 依赖与项目运行

[输入装配](../../coding/host/src/inputs-v1.ts#L56)支持最多 32 个唯一名称的精确版本模块，允许平铺的可达传递依赖图，拒绝环、游离项、同名多版本、带作用域的包名、脚本、bin、peer、optional 和开发依赖等模块元数据。包内容限 JS、CJS、MJS、JSON。[镜像入口](../../coding/host/src/mirror-v1.ts)另有单包和小型响应限制。手册前段写“无传递依赖”，末段及当前实现已支持受限递归检查，建议统一文档与测试措辞。

即使能找到 `@playwright/test` 或 `vitest`，也未必有可装载的依赖树、二进制和浏览器进程。当前产品的普通工程路径没有直接调用 `bindInputs.mount`。专用镜像预装程序、可信装配导入依赖、日常 Worker 自行安装是三件不同的事。

建议把依赖解析与执行分开。按锁文件、平台、镜像、工具链和信任域生成只读依赖快照。由获准的下载服务取内容，校验完整性。构建用私有增量目录。需要安装脚本的包在独立、限时、无宿主凭证的构建环境生成可审查工件。先验证一个离线 pnpm 多包样例，再逐个接入 Python 和 Go 的锁定缓存，避免模型拿到包管理器或宿主命令入口。

### 4. 插件、语言服务和 MCP

[基础包](../../coding/pack/src/index.ts#L17)固定列出三种工具和两个领域。[产品装配](../../product/composition/src/engineering.ts#L630)在普通模式用 `pack.attach`，复验或附加工具路径直接装配 `createCodingHost`，再从 [Workbench](../../coding/pack/src/workbench-v1.ts)挑选工具。扩展名、参数、客体支持、模型提示、批准摘要和结果解释分散在多处。增加一种语言通常要同时改这些位置。

**远端模型能否使用插件。** [工程声明](../../product/composition/src/environment.ts#L97)限两项扩展、种类唯一、非技能端点最多一个。用相同的测试模型名，仅调用 [validForModel](../../product/composition/src/environment.ts#L156)，给 DeepSeek 分支提供匹配的供应商、模型名和远端披露标记。下表每行单独改变一项。未建立真实连接，未装载扩展。表中“通过”仅指这一个判断。

| 声明 | 本地模型分支 | DeepSeek 分支 |
| --- | --- | --- |
| 仅基础工具 | 通过 | 通过 |
| 带工作区镜像摘要 `inventoryDigest` | 通过 | 拒绝 |
| 启用 clangd | 通过 | 拒绝 |
| 启用一项技能 | 通过 | 拒绝 |
| 启用一个标准输入输出 MCP 端点 | 通过 | 拒绝 |

原因在产品的外发规则。[模型适配器](../../product/composition/src/main.ts#L117)也只为本地模型放入附加工具。即使供应商协议支持函数调用，当前组合仍受双重限制。建议先把“允许在本地运行”和“允许把什么结果发给指定模型”分开。首批让本地插件生成受控的诊断类别、位置与命中数，按当前项目、接收方、用途和字段核对外发许可。未获准的正文继续留在本机。切换供应商后旧批准失效。通过本机拦截测试检查实际请求正文、工具参数和后续历史，确保未授权字段零外发。

- [任务工具](../../coding/host/src/task-tools-v1.ts#L77)把符号、定义、技能和 MCP 的可用性绑定到原树摘要。编辑后摘要变化，原扩展不能继续沿用。应按新候选重新建立只读服务绑定，禁止用旧索引回答新文件。
- TypeScript 的封闭语言服务、C/C++ 源上的 clangd 和字面或符号检索能力不同。若缺类型库、构建参数或生成文件，展示“局部索引”及缺失项。不要把词匹配报告为完整引用图。
- 技能按登记读取，不运行任意脚本。当前 [HTTPS MCP](../../product/composition/src/mcp.ts)为固定 IPv4、路径、证书、签名、参数的只读查询，另有独立意图记录。隔离选择器成功仅能证明本地步骤，远端响应还需另查。普通开发程序没有取得网络能力。

建议以 EX 清单声明贡献与依赖，CP 描述其工具输入、使用的内容、成本、观察失效和结果类型，RT 投影给对应角色，宿主提供可信实现。进程内只装配已审查插件。外部工具经独立进程或受控客体接入。首个试点为只读项目检索，要求卸载、撤权和切换候选后旧引用不可复用。

### 5. 测试证据和 Git 交付

[发现器](../../domains/test-agent/src/catalog-v1.ts#L54)可识别 Vitest、pytest、Cargo、Maven 等线索。`selectTests` 从变更模块反向追踪依赖方。`evaluate` 校验候选、证据身份、有效期、指纹、数量及未知历史。[产品入口](../../product/composition/src/engineering.ts#L150)有显式命令时跳过发现，否则要求无未解析线索且恰好选出一套，最后统一注册为 `unit`。通过同一套件的独立复验也不会扩大覆盖面。

本地用三个模块各配一套，`client` 依赖 `core`，`docs` 独立。调用真实 `selectTests` 得到如下结果。

| 修改 | 选择 | 判断 |
| --- | --- | --- |
| `core/a.ts` | core、client | 反向依赖有效 |
| `core/a.json` 或 `core/poetry.lock` | 全部三个 | 共享输入规则可能对普通 JSON 过宽 |
| `core/go.sum` 或 `core/requirements.txt` | core、client | 仅按模块传播。若它们实际上是全局输入，需要项目显式建模 |
| `outside.md` | 全部三个 | 未归类文件保守扩选，随仓库增长会增加成本 |

建议分列语法、类型、构建、单测、集成和浏览器行为。计划时根据预期文件算最小集合，验收时按实际改动重新算。缺少覆盖必须是显式事实。测试返回入口、范围、数量、失败定位、候选及环境摘要。编译检查不伪造用例数。若新增检查超出批准范围，等待新增批准。

**跨层规则偏移。** 仅调用 `refName`，`refs/heads/coding-pack` 返回 `PROTECTED`，`refs/heads/omnicode` 通过名称校验。[GitAgent](../../domains/git-agent/src/index.ts#L14)和[受管仓库客体](../../sandbox/providers/src/repository-guest.ts#L130)保留第五阶段的五个名称，[产品写入端](../../product/composition/src/repository.ts#L33)还列出第六个。没有尝试修改任何引用，不能推断产品允许写受保护分支。应使用一份受信、可版本化的保护策略，按仓库绑定并在各入口验证，既有保护作为下限。任意用户仓库恰好有同名分支时也应解释策略来源。

## 优化顺序及退出条件

| 优先级 | 牵头与改动 | 验收与回退 |
| --- | --- | --- |
| P0 | CP 和 Product 给 OWA 返回每个目标的读写可行性、最低工具数、套件覆盖和不足项。修正保护策略偏移，推进 RT 投影兼容性评审 | 报告四文件预算、错文件、转义膨胀和不支持的依赖。不同入口对六个保护名、安全普通分支和精确旧值行为一致。兼容检查通过前不覆盖旧锁 |
| P0 | TestAgent 提供覆盖解释，产品仅展示已证实的检查层级与未测项。失败诊断按授权裁剪 | 改 d 只查 a，不能给出 d 已验证。缺套件、过期证据、测试数为零、候选又变、失败后重试均有独立状态 |
| P1 | CP 增加分块读取、多区段补丁、内容引用与独立验证描述。SB 提供可执行工具链，EX 贯穿撤权与排空 | 在临时仓库覆盖大文件、中文、CRLF、BOM、TSX、多个同名符号、并发修改与中断。合成前无原件写入，失败可恢复到原基线 |
| P1 | 优先跑通有真实离线依赖的一个多包项目。先有可复现失败，再修复和独立验证 | 验证冷暖缓存、缺锁、多版本、污染、服务取消和未决核查。停用新适配器后旧任务仍可查证 |
| P2 | 按角色统一模型特性解析。增加受控插件进程和多候选集成 | 新增一门语言不修改 K01–K15、OWA 调度器与页面专用判断。插件异常退出不得留下活动写者。合并后的新摘要需要新的独立测试 |

回归入口见[树](../../tests/engineering/tree.test.ts)、[输入](../../tests/engineering/inputs.test.ts)、[扩展](../../tests/engineering/extension-ports.test.ts)、[工作台](../../tests/engineering/workbench.test.ts)、[选测](../../tests/engineering/catalog.test.ts)、[证据](../../tests/engineering/evidence.test.ts)、[Git](../../tests/engineering/git.test.ts)和[模型](../../tests/models/providers.test.ts)。新能力按清单版本启用，旧作业仍用原绑定和原规则完成核查。如何让用户在接单前看懂限制、在完成后拿到结果，见[第六阶段](06-product.md)。

## 串行优化后的复核

[受信输入](../../coding/pack/src/project-v1.ts)把已验证的项目、锁定依赖、分块读取与多处修改预览接到同一个基线。CP10 继续负责唯一上下文和数据边界。初次测试用两个相距数千行的区段，重叠和歧义均不会产生半成品。重新装配后，JavaScript 导出的值由数字变为字符串，TypeScript 使用方的 2322 错误消失。插件排空时到达的旧结果被拒绝。依赖快照只读，TestAgent 按候选实际差异及反向依赖复算。详见[专项](../../tests/engineering/project.test.ts)。

[工程宿主](../../coding/host/src/index.ts)保留原小回执。3500 个引号会超过旧回执限制，新描述支持核对文件字节数和 SHA-256。模拟客体的正确回执投影原文件，错误回执保持待核查。真实 Linux 客体尚待专机联验。GitAgent 和受管仓库已覆盖 omnicode。现有永久分支和已冻结声明未改变。

[使用边界](../specifications/CODING.md#受信工程输入和按操作读取结果)仍包括输入授权、已核准的单版本依赖、同一路径集、有限文本树和可用的后端。私有预览不自动开启模型的大文件编辑。多套件选择说明声明的影响，独立结果要看逐项回执。仍需评估多版本锁、增量物化、按需语义索引与多候选集成。[验收记录](../acceptance/PHASE5-OPTIMIZATION.md)分列各类证据。
