# OmniOperatorCode 第一至第六阶段架构评审

2026-12-23 · 开发线 `dev@8ca8a11` 加本地工作树 · 覆盖 N00–N162 · [第七阶段](../roadmap/PHASE7.md)仅作为当前产品消费者复核

## 串行优化结果

**第一至第六阶段依次通过本机验收。** 最终 `pnpm run verify` 退出码 0，1245 项通过、40 项按条件跳过。另在 Chromium 通过 Super 的发送、审批、Main 回复、Worker 记录、差异、重载、复验、确认写回与后续两文件只读分析。浏览器和临时项目的文件写回为实测，使用了本机回环模型和合成执行回执。没有重发历史请求。详见[串行计划](../roadmap/PHASE1-6-OPTIMIZATION.md)。

| 阶段复核 | 已经验证的改进 | 仍需单独验证或推进 | 验收记录 |
| --- | --- | --- | --- |
| [一 · 微内核](01-kernel.md#串行优化后的复核) | 两个独立内核在受信装配下按物理身份互斥，保留原键、围栏、停止和核查事实 | 跨库崩溃保守阻断，跨主机协调未测 | [K12、K13、K16](../acceptance/PHASE1-OPTIMIZATION.md) |
| [二 · Sandbox](02-sandbox.md#串行优化后的复核) | 负载选择、依赖快照、单任务缓存、受限服务。真实 macOS 只读 SQLite 就绪、续期、检查、停止与销毁 | 专用容器资源、通用项目服务和生产依赖未联验 | [隔离与负载](../acceptance/PHASE2-OPTIMIZATION.md) |
| [三 · Runtime](03-runtime.md#串行优化后的复核) | 恢复 projection-v2 行为，V3 单列。按尝试定位拒绝、预算、执行效果和停止证据 | 旧任务缺证无法补算，未知用量仍保留 | [调用与恢复](../acceptance/PHASE3-OPTIMIZATION.md) |
| [四 · OWA 与 ARCS](04-owa-arcs.md#串行优化后的复核) | 绑定必改目标、检查、预算和分配。部分完成不能提前宣布成功，额外总结失败时仍有事实答复 | 多写者合成和真实项目的检查覆盖仍有限 | [Main 与 Worker](../acceptance/PHASE4-OPTIMIZATION.md) |
| [五 · 工程能力](05-engineering.md#串行优化后的复核) | 受信分块读取、多区段候选、依赖与插件核对、紧凑回执、六个永久引用保护 | 工程层能力需逐项接入产品，真实 Linux 客体另验 | [工程与扩展](../acceptance/PHASE5-OPTIMIZATION.md) |
| [六 · 产品宿主](06-product.md#串行优化后的复核) | 发送前预检，审核目标冲突与检查缺口。明确只读调查、原键恢复、可核对的用户答复及交付 | 仍有单文件 3600 字节边界，真实供应商和三平台联验另计 | [产品与工作台](../acceptance/PHASE6-OPTIMIZATION.md) |

**全项目判断。** 同一微内核可继续承担本机授权、受管操作、租约、审计及核查。受信宿主负责组合能力，工程输入、语言服务、测试和隔离后端按版本化入口扩展。当前最影响普通仓库使用的是标准编辑路径的容量、依赖装配和行为验证。优先让受信的分块输入、候选和选测贯通一次真实多包任务，按同一摘要复验和交付。下文的拟议多包场景仍待专项实测。

**证据时间点。** 每份报告末尾提供优化后的复核。下文保留初评时的实验、规模和建议，定位修复前的问题。初评两项失败已分别在第三阶段和第六阶段解决。各阶段文件指纹对应当时的内容，共用的架构检查和测试文件可能在后续阶段继续变动。最终工作树按以下命令复核，1068 个文件的 SHA-256 为 `67add39f45b655f8092a296fccf4cdf194c8b10274f1b806ec897e6e240aa6fe`。包含本地已有改动，排除文档目录、根 README、忽略的构建产物和本地参考目录。

```sh
git ls-files -z --cached --others --exclude-standard | node --input-type=module -e '
import { readFileSync, lstatSync } from "node:fs"
import { createHash } from "node:crypto"
const paths = [...new Set(readFileSync(0, "utf8").split("\0"))].filter(p => p && p !== "README.md" && !p.startsWith("docs/") && !p.startsWith("xuexi/") && lstatSync(p, {throwIfNoEntry:false})?.isFile()).sort()
const hash = createHash("sha256")
for (const p of paths) hash.update(p).update("\0").update(readFileSync(p)).update("\0")
console.log(paths.length, hash.digest("hex"))
'
```

## 初评时建议先做的决定

**保留一套微内核，先修产品接单与 Main 调度，再扩工程工具和沙盒。** 现有内核能支持本地单机的身份、授权、执行、租约与核查。完整的通用编程助手还缺少一条从用户目标到可执行计划、再到可验证交付的稳定路径。短板最集中在第四、五、六阶段的交界。

判断依据有三条。

1. **很多任务还没进入沙盒就被限制了。** 用本项目 300 个非生成 TS/TSX 文件做样本，195 个达到或超过 3600 字节。默认只选中一个 ARCS 协议入口文件。明确点名会话界面和工程调度源码均在预检返回 `TARGET_SCOPE`。见[原项目源码样本与最小对照](06-product.md#对这个项目自身的适用性实验)。
2. **计划、过程提示和最终验收用的完成条件不一致。** 逐文件读改再做最终检查，四个必改文件至少调用 9 次工具。现有扩展额度为 8，实测第 9 次被预算函数拒绝。[两文件对照](04-owa-arcs.md#为什么两个文件也可能提前结束)中，只改一个文件再输入测试通过的回执，系统就催 Worker 交报告。另一个样本只要求改 d，检查仍是对 a 做语法检查。见[派工约束与复现](04-owa-arcs.md#已复现的不可完成计划)。
3. **检查结果、任务完成、用户看到回复和原目录改变是四件事。** 当前 Web Super 已增加 Main 总结和按记录生成的回答。失败、部分完成、无证据和跨重启核查缺少同等细致的说明。历史上出现过检查通过却改错文件的情况，见[历史记录](../acceptance/WEB.md#super-调度与结果回报)。这不能用增加模型请求次数解决。

以下结论区分本轮代码观察、离线复现、历史验收和建议。报告没有改变项目协议、源代码、权限、快照或阶段状态。建议的优先级供后续立项和验收使用。

## 六份阶段报告

按节点分别核对阶段承诺、当前实现、产品接入、实验证据和后续方案。评估标准为“能否在真实本地项目稳定完成用户目标”，不对已经确认的阶段重新打分。

| 阶段 | 当前可依赖的能力 | 主要局限与下一步 | 优先级 |
| --- | --- | --- | --- |
| [一 · 微内核](01-kernel.md) | 单活动存储内的授权、去重、效果记录、资源占用与受信裁决 | 每作业内核无法天然互斥其他作业。先贯通原键核查和物理资源映射 | 先接通核查，暂缓改核心 |
| [二 · Sandbox](02-sandbox.md) | 有专用后端证明的短时隔离操作、停止、恢复和受控网络 | 产品路径资源过小，缺项目依赖、长构建和服务生命周期。按负载声明与实测选环境 | 先解释拒绝，再扩后端 |
| [三 · Runtime](03-runtime.md) | 工具计划、预算、完整模型流、会话、检查点与受管 Worker | 准入失败折叠、上下文口径不齐，工具投影兼容检查失败。先补分段事实和兼容性 | P0 |
| [四 · OWA 与 ARCS](04-owa-arcs.md) | 计划图、分配、契约、验收、介入和有限返工 | 产品固定一名开发者，缺最低成本预检和持续目标。统一计划、派工、验收及回报 | P0 |
| [五 · 工程能力](05-engineering.md) | 模型服务、扩展清单、候选、语言与测试治理、Git 意图 | 底层支持多项能力，常规工具及套件未完整使用。先解决检查覆盖和内容传输 | P0 → P1 |
| [六 · 产品宿主](06-product.md) | 本地认证、项目库、多端接入、审批、桥接、写回与撤销 | 目标识别、默认选材、模型配置和结果解释集中在宿主。先修错误范围和不透明失败 | P0 |

## 当前整条链路在哪里收窄

下图是运行时协作关系，箭头表示调用或事实反馈。静态导入方向以[依赖表](../architecture/DEPENDENCIES.md)为准。

```mermaid
flowchart TD
    UI["现有工作台"] --> GW["本机 Web 网关"]
    GW --> SDK["认证 SDK / IPC"]
    CL["CLI 与 TUI"] --> SDK
    SDK --> PD["Daemon 与项目宿主 · 受理和授权意图"]
    PD --> Scope["范围和预算 · 当前先选文件与检查"]
    Scope --> OW["OWA · Main 规划和分配"]
    AR["ARCS · 协作义务"] --> OW
    OW --> RT["Runtime · Worker 和工具意图"]
    Provider["模型适配与绑定"] <--> RT
    RT --> CP["Coding Pack · 观察和候选"]
    EX["EX · 已批准贡献"] --> CP
    CP --> Kernel["绑定 Client → 微内核统一门禁"]
    Kernel --> SB["受信适配器 → Sandbox"]
    SB --> Evidence["效果、停止、候选和测试证据"]
    Evidence --> Acceptance["工程验证与 OWA 验收"]
    Acceptance --> Report["项目宿主 · 结果与可选 Main 总结"]
    Report --> UI
    Acceptance --> Review["候选复验与交付审批"]
    Review --> Delivery["受信写回、撤销、提交或发布"]
    Delivery --> Report
```

这是工程路径的简图。Work 省去模型规划，仍按固定计划派发。Chat 不进入开发链。复验用受信的只读测试控制器。原目录交付和受管工具调用分属不同入口。不能由一次隔离执行回执推出原目录已经改变。

| 具体场景 | 当前最先遇到的问题 | 应由哪一层解决 |
| --- | --- | --- |
| “核实发送失败原因”，只需调查 | Chat 无项目开发工具，工程模式又要求编辑和测试。缺少项目只读调查路径 | Product 识别只读目标，OWA 选只读角色，CP 提供受信检索。无编辑也能凭证据完成调查 |
| 修改已有 TSX 界面并验收交互 | 自动范围、整文件大小和套件先受限。即使过关，固定语法检查也不能验证交互 | CP 与产品先支持按范围读取及项目套件，SB 再提供浏览器、限时服务和缓存 |
| 新建多个文件的工程 | 单模板、目标歧义和目录准入先阻断，标准工具缺少通用创建能力 | CP 采用清单式项目变更，OWA 在授权边界内分组，Product 展示变更范围 |
| 修改四个现有小文件 | 计划最低成本超过开发者额度 | RT 提供实际成本边界，OWA 在派发前算下界，宿主明确分批或新增预算 |
| 加入外部工具或一门语言 | EX 有清单，CP 和产品仍枚举部分工具、语言、参数和显示规则 | 提供受审查的插件贡献，按版本绑定实现。新语言不进入内核与通用调度器 |
| Worker 有回报，用户只看到状态 | 可选总结与工程事实分离，失败未统一形成完整答复 | 宿主对每个终局生成可核对的结果。Main 可解释，页面按授权渲染 |
| 关闭后继续任务 | 持久化了产品事实，作业内存中的推理状态不一定存在。费用、效果、停止各有未决 | 先按原键查证，显示缺口。仅在权限和原绑定允许时恢复安全步骤 |

## 六个阶段实际怎样相互依赖

以当前源码逐包检查。下表**行是引用方，列是被引用方**。格内是不同包之间的直接引用数，同一对包无论引用几次都只计一次。对角线是阶段内部的包依赖。例如第一行第二列的 1 是 K16 装配引用执行适配器。第二行第一列的 12 都指向共享协议。阶段之间可以双向出现数字，实际包依赖仍无环。

| 引用方 | 包数 | 一 | 二 | 三 | 四 | 五 | 六 | 当前 Web |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 一 · 协议、内核与适配 | 9 | 19 | 1 | 0 | 0 | 0 | 0 | 0 |
| 二 · 隔离与执行 | 12 | 12 | 21 | 0 | 0 | 0 | 0 | 0 |
| 三 · Runtime | 17 | 3 | 0 | 38 | 0 | 0 | 0 | 0 |
| 四 · 调度协作 | 11 | 7 | 0 | 3 | 20 | 0 | 0 | 0 |
| 五 · 工程、模型与扩展 | 12 | 9 | 0 | 4 | 5 | 19 | 0 | 0 |
| 六 · 产品 | 10 | 3 | 3 | 3 | 3 | 6 | 25 | 4 |
| 当前 Web 协议、网关与前端 | 3 | 0 | 0 | 0 | 0 | 0 | 2 | 2 |

口径为下文七组路径的 74 个工作区包，排除 `testing`。用 TypeScript 语法树读取各包 `src` 下的 TS 和 TSX，含生成代码。收集静态导入、再导出、类型导入、字面量动态导入和 `import.meta.resolve` 中的工作区包名，子入口归并到所属包。共 **212 对直接引用**，其中 28 对只有显式类型引用。它反映修改可能影响的范围，无法证明某个分支在一次实际请求中执行过。跨进程消息、依赖注入和外部程序也要另查。

**三个对设计有直接影响的观察**

1. **内核的依赖方向值得保留。** [核心包](../../kernel/core/package.json)只直接引用 protocols 与 contracts，OWA 核心也未引用 CP 或产品。真正的工程装配集中在 [product-host](../../product/composition/package.json)，它引用 21 个工作区包，单个 [engineering.ts](../../product/composition/src/engineering.ts) 就涉及其中 16 个。应把业务判断从该文件逐步归还各领域，保留少量受信装配函数。
2. **有些已验收能力没有直接进入当前宿主。** 从 `product-host` 沿包引用递归可达 61 个包，含自身及纯类型引用。未到达的前五阶段包恰有六个，分别是 MD 的 contracts、core、providers，以及 cp-intelligence、sb-network、sb-credentials。产品另走 [RT 供应商入口](../../product/composition/src/main.ts#L49)、[客体工具](../../coding/host/src/task-tools-v1.ts)、离线策略和[单独的 MCP 通道](../../product/composition/src/mcp.ts)。这些专项能力各有[模型](../../tests/models/providers.test.ts)、[语义](../../tests/engineering/intelligence.test.ts)、[网关](../../tests/integration/isolated-gateway.test.ts)等证据。决定接入前应逐项检查实际收益与边界，不能把所有服务一次性接进每次会话。
3. **网页协议已经影响到产品内部。** 第六阶段指向 Web 的四对引用分别来自 [产品核心](../../product/core/src/index.ts#L14)、[项目宿主](../../product/composition/src/settings.ts)、[SDK](../../interfaces/sdk/src/workbench-v1.ts)对 WB 契约的引用，以及 [CLI](../../interfaces/cli/src/index.ts)对网关的引用。产品宿主 39 个源文件中有 16 个直接引用 WB，包括模型设置、工程调度和环境判断。这里没有依赖 React。风险在于修改网页传输形状时可能连带改变非网页流程。先把现有 WB 校验保留在入口，核对通过后只把任务实际需要的字段传入执行函数，逐步用同一份领域事实生成各端视图。协议仍保留一个定义来源。

## 保持一个内核，哪些部分适合插件化

一个内核意味着**相同的受管操作只有一套授权、占用、效果和核查规则**。单机产品可以按隔离域建立不同实例，同一物理写目标仍要有一致所有权。若独立作业共用原目录，须先证明交付互斥和基线检查，才能增加写并发。把全部模块合在一个进程，或者给每个插件各建一张授权表，都无助于这个目标。

| 边界 | 唯一负责的事实 | 可替换部分与接入方式 |
| --- | --- | --- |
| K01–K16 与 P01–P20 | 可信身份、能力、门禁、尝试、审计、租约、效果和裁决 | K16 注入已验证的存储及执行端口。K14 只装配受信进程内插件。保留现有 SDK 和兼容锁 |
| SB | 工作环境、进程、网络、凭证代用、资源强制和停止证明 | 按平台提供后端和实测能力。缺少隔离证明时停在准入，不切到宿主直跑 |
| MD 与 RT | MD 管模型特性、价格和路由，RT 管会话、完整调用、工具阶段和实耗 | 模型适配器、上下文策略、角色配置按版本选用。应用保存具体同意和额度，只有一笔费用归账 |
| OWA 与 ARCS | OWA 持有目标计划、分配与验收，ARCS 持有版本关系、依赖和共同义务 | 领域插件提交计划建议、成本和验证意见。只有调度器能正式分配，协作关系不会授予权限 |
| EX、CP、GitAgent、TestAgent | EX 管贡献，CP 管观察和候选，Git 与测试领域描述引用和验证依据 | 语言、检索、补丁、构建、测试、技能和 MCP 可以独立装配。未受信代码只在隔离环境内执行，经受限端口与宿主交互 |
| PD 与 WB | PD 持有用户请求、审批、可见投递和交付意图。WB 按权限提供界面数据 | 同一事实支持工作台、CLI、TUI 和只读 API。旧协议继续可读，只有一套工作台入口 |

**插件的最小接入过程。** 以新增 TypeScript 项目检查为例。受信安装者登记版本、来源和工具链摘要。EX 发布贡献，CP 提供输入快照、工作目录、必要依赖、可执行检查、输出类型和估算成本。SB 提供可强制的资源和平台声明。宿主求交集，授权后将不可变绑定交给 RT。OWA 只依赖“能否验证这些目标”及所需预算。完成后，TestAgent 按候选摘要与检查范围给出结论。撤权或升级先停接、排空、核查旧操作，再启新代次。普通插件不持有管理令牌，未授权能力不向页面枚举。

这份能力视图从既有来源按次计算，不能成为另一张可独立修改的授权表。宿主负责组装与呈现，各层仍在执行前复核自己的条件。预检成功只能证明当时存在可行路径。

## Main 的目标、调度和回复如何闭合

1. **保存本轮目标。** 分清调查、修改、创建、验证与交付。保留明确文件、禁止项、数量、必须通过的检查和未确定项。旧对话只能提供背景。“继续”关联此前未完成的目标与原运行，不能变成盲重试。
2. **先验证是否做得到。** 以当前授信下的索引发现候选文件。按角色核对模型特性、工具、工作区、套件、执行环境、费用和时间。对明确不可行的任务先返回原因。估算不足以拒绝的任务先做获准的只读调查，禁止静默降级目标。
3. **计划与实际派工一致。** 把需求修订、计划、可写集合、检查描述和预算绑定。对必改文件数、读取次数、修正空间、模型步骤、总结用量分别计数。批准后若要扩大读写或外发范围，先提供差异并重新取得相应批准。
4. **按现有标识串起证据。** 从产品会话、请求键和 Run 关联 OW 任务及分配代次，再到 RT Step 与工具意图键、K06 操作、SB 尝试与停止证明、候选、测试、PD 交付票据。关联表只存引用与可见范围，绝不根据时间相近、同名工具或调用 ID 单独配对。
5. **按实际变更验收。** 目标集合和结果集合比较后，重新计算必需检查。固定编译检查、开发者自测、评审建议、独立行为复验分别展示。候选合成、基线变化或环境变化时重算有效性。
6. **每个终局都有答复。** 先依据事实生成“要求、实际改动、验证范围、未完成项、原目录状态、下一步”。仅在批准和余量内请求一次无工具总结，任何时候都能回退到事实答复。刷新只读原记录。候选与费用已知部分不能因总结失败被抹掉。

例如，用户要求改 d、实际套件只检查 a 时，建议用户看到的答复如下。

> 已在隔离候选中修改 d.js。当前只对 a.js 做了语法检查，尚未验证 d.js。原目录未改动。需要补跑覆盖 d.js 的检查后才能验收。

这里示范的是期望输出。实验证明了套件错配，未实际执行或写回 d.js。

## 建议实施顺序

P0 处理已经能构造出的错误计划、错误成功信号、核查缺口和回归阻断。P1 解决真实项目容量和单写者下的持续开发。P2 推进需要额外隔离与协调证明的扩展。编号只在本报告内表达先后，未改动[阶段计划](../roadmap/PHASE7.md)或[决策登记](../decisions/README.md)。

| 顺序 | 牵头与依赖 | 可交付增量 | 通过标准与暂停条件 |
| --- | --- | --- | --- |
| P0 先校正验证依据 | RT、CP、Web 测试 | 恢复旧版投影的约定，为整轮投影单列兼容入口。聊天测试显式选择 Chat，另测 Super 默认和环境缺失。复核保护分支名单来源 | 原版声明和行为、增量声明和行为均有正反例。禁止改写历史指纹。普通分支和六个保护名在各自适用入口行为一致 |
| P0 接单与进度核对 | Product 牵头，OWA、CP、RT、SB 提供已有事实 | 先旁路计算目标与授权差异、最低工具数、检查覆盖和环境缺项。每次候选变动后重算未完成目标 | 四文件需要 9 次但只给 8 次时零错误派工。两文件只改一处不能提示全部完成。新建同名文件不自动改成覆盖，改 d 查 a 不能给出完成结论。误报时退回仅解释，所有执行门禁保留 |
| P0 统一结果与核查 | Product、OWA、RT、K16 | 关联每个动作的准入、操作、效果、停止、候选、复验和交付。每个终局都生成事实回复。先做只读核查 | 成功、部分、失败、未决、撤销均可复读。模型总结调用每项至多一次。重启和断线不重发。未知效果仍锁定相关目标 |
| P1 能处理普通仓库 | CP、TestAgent、SB、EX | 先做只读调查，再做片段补丁、跨文件事务、按实际改动选测和安全诊断。增加锁定依赖快照和按负载分档的专用环境 | 单包 → 有共享依赖的多包 → 浏览器交互。每种负载都有真实失败样本、修复及独立复验。缺能力时能指出具体不可运行项 |
| P1 连续任务 | OWA、ARCS、Product | 持久化目标修订和任务引用。并行只读分析、单写候选、独立验证，按批次结算预算 | 进行中换目标、撤权、迟到回报、模型中断、候选过期和重开均不串单。跨作业资源域未证明前不开放并行写 |
| P2 扩展与多写者 | 工程插件、平台适配、K16 | 受控插件进程、限时服务、独立候选及冲突处理。先验证跨进程互斥，再评估跨主机 | 同一文件冲突必须显式解决。合成后重测。旧进程未停、效果未明或新平台缺证明时禁止接管 |

### 横跨模块的迁移约束

- **先观测，再切换。** 首批计算只消费现有记录。对比预测与实际失败阶段，区分硬上限和概率估计。只有确定不可行的计划才直接拦截。旧记录没有观察值时标记缺证。
- **版本按使用方演进。** 新投影要复核 RT 工具、Loop、Coding Pack 和供应商传输。新增范围和测试描述要复核 CP、OW、产品审批摘要与独立复验。新增只读视图要复核 PD/WB、SDK、网关、工作台与终端。涉及 P15 或 K16 稳定界面时按[基线](../specifications/KERNEL_BASELINE.md)另行评审。
- **在途作业留在原版本。** 新能力仅用于新授权任务。撤回先停接新任务，等待排空或转核查，保留旧绑定和证据读取。所有迁移先在私有副本验证。旧程序不得写新库，旧授权不能跨版本自动转授。
- **控制新增耦合。** 先在已有包和受信装配点分离计算与执行。确需新增跨包接口，再一起更新职责表、依赖规则、允许及拒绝测试。禁止为一个插件把平台和工程实现导入内核。

### 第一条建议验收的完整工程任务

选一个临时、锁定依赖的 pnpm 工程，含共享库、React 页面、单测和浏览器检查。复现“切换模式导致草稿丢失”，同时要求保留既有用户修改。固定一份能失败的行为用例。先用只读调查找出受影响文件，由 Main 给出带检查范围和成本的计划。分批改动四个文件，冻结候选，重新运行受影响单测与浏览器用例，然后让用户看到证据和差异。批准写回后重开，再验撤销。

| 验收维度 | 必须记录的结果 |
| --- | --- |
| 目标和预算 | 预期与实际文件集合、计划所需的最少工具次数及实际调用次数、模型次数及已知或未知用量。额度不足必须在下发相应批次前解释 |
| 验证真实性 | 修复前行为失败、修复后同一用例通过，候选与独立复验摘要一致。只通过语法检查不能代替行为结果 |
| 用户可见性 | Main 答复、Worker 记录和代码差异指向同一候选。中断和失败仍显示已证实事实。写回、提交、发布独立可辨 |
| 安全和恢复 | 注入丢失确认、旧回报、并发原件修改和撤权。各重开两次，重复写入、未授权外发和误报交付均为零 |
| 成本和扩展 | 分开测排队、探测、读取、模型、构建、复验时延及峰值资源。对比冷暖缓存。增加检查插件不改 K01–K15，也不要求独立页面 |

这是**拟议验收**，当前尚未通过。第一轮只用本机模型与专用隔离环境。平台、发行包和外部模型的结果继续分开记录。

## 证据、复核方法和限制

核对六张节点表及对应验收记录、[模块职责](../specifications/MICROKERNEL.md)、[依赖方向](../architecture/DEPENDENCIES.md)、[安全模型](../architecture/SECURITY.md)、[协议治理](../protocols/GOVERNANCE.md)、[风险登记](../risks/REGISTER.md)和当前工作台的[运行手册](../specifications/WEB.md)。对照六个本地冻结分支的源码对象，按真实调用路径复查关键实现与测试。协议数量和源码规模用于定位，不能据此推断运行质量。没有对所有平台、每条代码路径或任意第三方仓库作出完整可用承诺。

**代码口径。** macOS 27.2.1 arm64，Node.js 24.16.0，pnpm 11.25.0，TypeScript 6.0.3。基础提交 `8ca8a11b8e67e78e799058a16b7834ad63355217`。复核时除本评审目录外有 139 项本地变更及未跟踪文件。以下各组限表内目录的 `src` 下非生成 `.ts`、`.tsx`，排除 `generated.ts`、依赖和构建输出。计数包括当前未跟踪源文件。按组内路径排序，依次拼接相对路径、零字节、文件原文、零字节。工作树和测试副本的 SHA-256 均为 `ca01f0c4c44c78c2016195e802b6040cbeec257572714303588a43be4b2132d7`。该值不覆盖文档、测试、脚本、样式与生成物。

| 比较基线 | 统计路径 | 快照 → 当前文件 | 原文件改动 / 新增 | 当前行数 |
| --- | --- | ---: | ---: | ---: |
| `microkernel@6566ec3` | protocols、kernel、infrastructure 下的 diagnostics、storage、platform | 32 → 40 | 3 / 8 | 5343 |
| `sandbox@e539f84` | sandbox、infrastructure/execution | 22 → 27 | 3 / 5 | 4898 |
| `agent-runtime@8f0d2a0` | runtime | 22 → 34 | 6 / 12 | 6182 |
| `owa@be8b21b` | owa、arcs、两类 contract/acceptance 领域、infrastructure/project-store | 27 → 27 | 1 / 0 | 4084 |
| `coding-pack@ea060b7` | models、extensions、coding、domains 下的 git-agent 和 test-agent | 41 → 41 | 0 / 0 | 5626 |
| `omnicode@073d1f8` | product 下的 composition、contracts、core、persistence、delivery，services 下的 daemon、transport，interfaces 下的 api、sdk、cli | 40 → 62 | 24 / 22 | 14591 |
| 当前消费者 | product/web、services/web、interfaces/web | 69 | 单独观察 | 28882 |

**本轮离线验证。** 独立副本中完成冻结依赖安装、`pnpm run check:arch`、`pnpm run build`。按下表逐组运行 `pnpm exec vitest run` 加对应目录。首份临时副本遗漏 `.gitignore` 和 `.github/workflows/ci.yml`，第一至第三组初次报文件缺失。按原工作树补齐副本后复跑，以下为完整副本结果，没有删用例或改断言来统计通过数。

| 组别 | tests 下目录 | 测试文件 | 通过 | 条件跳过 |
| --- | --- | ---: | ---: | ---: |
| 内核及基础 | architecture、contracts、integration、platform、resilience、security、unit | 29 | 364 | 4 |
| 隔离 | sandbox、recovery | 11 | 56 | 1 |
| 运行时 | runtime | 17 | 94 | 1 |
| 调度协作 | owa、arcs、domains | 14 | 103 | 1 |
| 工程能力 | engineering、models | 28 | 131 | 18 |
| 产品 | product | 13 | 78 | 9 |
| 六组总计 | 独立目录口径 | 112 | **826** | **34** |
| 原生隔离追加项 | isolation/native.test.ts、isolation/standalone.test.ts | 2 | **7** | **0** |
| 当前网页另计 | web | 19 | **326** | **0** |

- 原生隔离追加项独立于前六组测试文件。第一组中另有 K16 与 macOS 原生固定程序的执行、停止和[同目标竞争](../../tests/integration/contention.test.ts)。本轮确实覆盖了这部分原生隔离，不能作为当下 Super 通过专用 Linux 环境实际读改测的证据。
- 条件跳过包括 Linux 容器网关、未知效果、专用 Linux 崩溃与恢复、工程镜像、租约、客体、仓库和产品平台专项。未启动 Linux 工程容器、VZ、WSL2 或用户引擎，未调用外部模型、发布到远端或做跨平台发行、压力、长稳验证。历史对照见 [N04](../acceptance/N04.md)、[N17](../acceptance/N17.md)、[N32](../acceptance/N32.md)、[N64](../acceptance/N64.md)、[N112](../acceptance/N112.md)、[N162](../acceptance/PRODUCT.md#n162)。
- [产品 API](../../scripts/check-product.mjs)的 5 份声明与 10 个只读方法通过。[产品检查](../../scripts/product-checks.mjs)涉及桥接、计量、续期、撤权与介入。协议族结构及兼容样例按当前锁检查，WB 检至 1.18。架构检查通过，覆盖 76 层、75 个包、493 个文件。N00、N01、N05 资料检查通过。
- 运行 `node scripts/web-build.mjs`、[供应商适配](../../scripts/web-worker-provider.test.mjs)、[Main 宿主](../../scripts/web-main.test.mjs)和[浏览器链路](../../scripts/web-main-ui.test.mjs)。浏览器 Super 发送、审批、一次 Main 总结、Worker、变更、刷新、只读复验、确认写回后，临时 `rain.txt` 有 10 行。另测[权限恢复](../../scripts/web-permissions.mjs)和[侧栏](../../scripts/web-sidebar.mjs)。网页构建 `7a2b06d2b54a451d2db5969a7d26450c7dc60e136cbbfabead8ad94d7054c0fc`。使用真实浏览器和本机服务、测试模型与合成执行回执，没有重发历史需求。
- **初评失败一，已修复**　`node scripts/check-engineering-apis.mjs` 当时报 `Engineering API drift`。见[原差异](03-runtime.md#已发现的兼容检查失败)及[第三阶段复验](../acceptance/PHASE3-OPTIMIZATION.md)。
- **初评失败二，已修复**　`node scripts/web-model.mjs` 在缺工程环境的临时档案里默认进入 Super，聊天脚本等待发送超时。显式选择 Chat 并核对新默认值后跑通。见[第六阶段复验](../acceptance/PHASE6-OPTIMIZATION.md)。以上两项不计入初评的 Vitest 统计。

<details>
<summary>展开复现实验。源码样本、目标偏差、文件上限、检查错配和四文件预算</summary>

在相同工具版本、已构建的独立 macOS 副本根目录中，以 `node --input-type=module` 从标准输入运行以下代码。只读取样本源码，在新建的临时目录使用测试声明和内存库，结束时仅移除本段创建的目录。没有调用模型、容器或 Git 写操作。每组先输出文件数、达到大小上限的数量和通过大小与后缀两项筛选的数量。预算部分仅调用真实计数判定，不能视为模型跑完四文件任务。

```js
import { createHash, randomUUID } from 'node:crypto'
import { globSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { openJournal } from '@omnioperator/product-store'
import { allowBatch } from '@omnioperator/rt-budget'
import { fixtureEngine } from './scripts/web-main-fixture.mjs'
import { inventory, publishIndex } from './product/composition/dist/workspace.js'
import { setupView, defaultsView, prepareDefaults, configureBuild } from './product/composition/dist/build-setup.js'
import { prepareBuild, engineeringLimits } from './product/composition/dist/engineering.js'
import { checkable } from './product/composition/dist/build-files.js'

const groups = [
  'protocols kernel/* infrastructure/diagnostics infrastructure/storage infrastructure/platform',
  'sandbox/* infrastructure/execution',
  'runtime/*',
  'owa/* arcs/* domains/acceptance-governance domains/contract-governance infrastructure/project-store',
  'models/* extensions/* coding/* domains/git-agent domains/test-agent',
  'product/composition product/contracts product/core product/persistence product/delivery services/daemon services/transport interfaces/api interfaces/sdk interfaces/cli',
  'product/web services/web interfaces/web'
]
const hash = createHash('sha256')
const sample = new Map()
for (const group of groups) {
  const files = group.split(' ').flatMap(dir => globSync(dir + '/src/**/*.{ts,tsx}'))
    .filter(file => !file.endsWith('/generated.ts')).sort()
  for (const name of files) {
    const bytes = readFileSync(name)
    sample.set(name, bytes)
    hash.update(name).update('\0').update(bytes).update('\0')
  }
  console.log(files.length, files.filter(f => sample.get(f).length >= 3600).length,
    files.filter(f => sample.get(f).length < 3600 && checkable.test(f)).length)
}
console.log(hash.digest('hex'))

const model = {provider:'local', model:'offline', endpoint:'http://127.0.0.1:11434/v1',
  tokens:10000000, cost:10000000, rate:1, revision:1}
function probe(files, messages, manual = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'omni-review-')))
  const id = randomUUID(), directory = join(root,'projects',id), guest = join(root,'guest')
  const p = {id, path:join(root,'sample'), trusted:true, revision:2}
  const db = openJournal(':memory:', id)
  try {
    for (const dir of [directory, guest, p.path]) mkdirSync(dir, {recursive:true, mode:0o700})
    fixtureEngine(root, guest)
    for (const [name, data] of files) {
      const path = join(p.path, name)
      mkdirSync(dirname(path), {recursive:true})
      writeFileSync(path, data)
    }
    db.atomic(() => {
      db.put('project', id, p)
      db.put('settings','model',model)
      publishIndex(db,p,inventory(p.path))
    })
    const get = key => db.need('workspace',key)
    const index = get('index'), ids = index.map((_,i) => i)
    const view = () => defaultsView(db,p,directory,() => true,false)
    const {stamp,state} = view()
    console.log('index',index.length,state)
    if (manual) configureBuild(db,p,directory,{files:ids,writable:ids,check:0,stamp,duration:'hour'},() => {})
    else if (state === 'prepare') prepareDefaults(db,p,directory,{stamp,key:randomUUID()},() => {},view,() => {})
    else return
    console.log('scope',setupView(db,p,directory).files.map(i => index[i].file))
    for (const message of messages) {
      try {
        const {spec} = prepareBuild(directory,p,index,model,get('revision'),get('identities'),
          get('chunks'),undefined,undefined,message,undefined,false,{journal:db,mainReport:true})
        console.log(message,spec.target,spec.writable,spec.suite.args.at(-1))
      } catch (e) { console.log(message,e.message) }
    }
  } finally {
    db.close()
    rmSync(root,{recursive:true,force:true})
  }
}
probe(sample,['核实为什么发送失败','修改 product/composition/src/engineering.ts','修改 interfaces/web/src/conversation.tsx'])
probe(new Map(['a','b','c','d'].map(c => [c+'.js',c])),
  ['修改 d.js','修改 a.js、b.js、c.js 和 d.js','新建 a.js'],true)
probe(new Map([['index.js','x'.repeat(3600)]]),[])
probe(new Map(),['新建 src/main.ts','创建 a.js 和 b.js','创建 notes.txt，写一百行','创建 notes.txt，写100行'])
for (let n = 1; n <= 5; n++) {
  const {limits} = engineeringLimits(model,n>1)
  const intents = []
  let result = 'OK'
  try {
    while (intents.length < 2*n+1) {
      allowBatch({limits,intents},1)
      intents.push({})
    }
  } catch (e) { result = e.message }
  console.log(n,2*n+1,limits.tools,intents.length,result)
}
```

</details>
