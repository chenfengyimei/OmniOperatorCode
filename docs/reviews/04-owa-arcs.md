# 第四阶段评审 · Main 调度、Worker 协作与结果回报

[项目总览](README.md) · [节点 N33–N64](../roadmap/PHASE4.md) · [OWA 架构](../architecture/OWA.md) · [ARCS 架构](../architecture/ARCS.md) · [OW 协议](../protocols/owa/README.md) · [AR 协议](../protocols/arcs/README.md) · [故障表](../acceptance/OWA_FAULTS.md)

**当前成果**　[串行优化后的复核](#串行优化后的复核) · [本阶段验收记录](../acceptance/PHASE4-OPTIMIZATION.md)。以下分析保留优化前的实验和判断，便于对照改进效果。

## 最重要的判断

**底层有任务图、预算、Worker、验收和总结，当前 Super 只使用其中一个固定的工程流程。** Main 按作业运行。产品在各次作业中重建调度与模型环境，再用产品数据库把消息、候选和回执连成一段对话。小任务可以走完。对长期需求，产品缺少可持续演进的目标版本、开工前的可行性检查、任务分解和失败后的统一回报。

最优先的修复是让 Main 在接单前回答三个问题。

1. 用户指定的操作、文件和验收条件是否都能保留？
2. 当前工具、权限、环境、时间和预算有没有一条能走完的执行路径？
3. 即使没有生成候选、没有总结用量或发生断线，用户最后能看到什么确定事实？

## 逐节点看底座与产品之间的距离

| 节点及历史证据 | 实际模块与优点 | 当前产品的收窄或风险 |
| --- | --- | --- |
| [N33](../acceptance/N33.md)–[N35](../acceptance/N35.md) | OW 30 份、AR 15 份协议，运行与协作独立 | 覆盖的是事实表示与约束，任务能否真正启动取决于宿主绑定 |
| [N36](../acceptance/N36.md)–[N38](../acceptance/N38.md) | [受管适配](../../owa/adapters/src/index.ts)、[项目事务](../../infrastructure/project-store/src/sqlite.ts)支持休眠、先观察、稳定键、事件、独占和重开 | 产品工程未传 OWA 存储目录，RT 使用内存。跨次恢复粒度降至产品保存的记录 |
| [N39](../acceptance/N39.md)–[N41](../acceptance/N41.md) | [目标与计划](../../owa/core/src/registry.ts)、[图验证](../../owa/core/src/graph.ts#L64)按修订提交，拒绝丢边、循环、未知引用。图验证最多 64 个任务，默认深度 5 | 产品每次以 Run 为工程项目，固定任务形状，无法据此承诺一个长期需求能跨轮保有完整 DAG |
| [N42](../acceptance/N42.md)–[N46](../acceptance/N46.md) | [Main](../../owa/core/src/main.ts)串行规划，最多初次加两次结构纠正。[调度器](../../owa/core/src/scheduler.ts)检查模型、能力、工作区、版本、容量和预算，优先级随等待时间调整并轮转目标 | 实际 Super 要求一个开发者，可加一位给建议的评审。预算通过只代表可预留，不能保证任务在工具次数内完成 |
| [N47](../acceptance/N47.md)–[N49](../acceptance/N49.md) | [策略治理](../../owa/core/src/policy.ts)、[契约](../../domains/contract-governance/src/index.ts)、[验收](../../domains/acceptance-governance/src/index.ts)分担收紧、撤销和证据检查 | [装配](../../owa/composition/src/index.ts#L88)固定启用两类可信领域。增加另一个领域仍需设计受信接入和依赖拓扑 |
| [N50](../acceptance/N50.md)–[N55](../acceptance/N55.md) | [ARCS 核心](../../arcs/core/src/index.ts)及[SDK](../../arcs/sdk/src/index.ts#L136)提供关系、义务、同步、影响分析、各方同意、成员退出和联合验收 | 产品按授信修订保存协作库，[委托检查](../../product/composition/src/collaboration.ts#L276)核对关系。关系存在不能自动产生一个可执行 Worker 或授权 |
| [N56](../acceptance/N56.md)–[N59](../acceptance/N59.md) | [通信](../../owa/composition/src/communication.ts)、[证据](../../owa/composition/src/evidence.ts)、[介入](../../owa/composition/src/intervention.ts)分别处理去重、成果有效性与交接 | 产品的接管示例专门替换无工具评审。没有两名真实写者的在线接管证明。给出检查建议也不等于独立复验 |
| [N60](../acceptance/N60.md)–[N62](../acceptance/N62.md) | [工作提议、返工与等待环](../../owa/core/src/proposals.ts)和[停滞检查](../../owa/core/src/watchdog.ts)有边界。恢复要对照原分配和 Runtime | 产品角色的 `canPropose` 为假。底层允许有限提议，当前工程不会由 Worker 自动展开新的多层任务 |
| [N63](../acceptance/N63.md)、[N64](../acceptance/N64.md) | 当时真实模型完成规划、两名 Worker 和 Main 汇总，共 4 次调用、1830 Token，无工程工具。真实隔离另用本地模型流 | 本轮第四组 103 项通过、1 项真实崩溃专项跳过。历史模型和工程两条证据不能合并成任意复杂任务成功率 |

与 `owa@be8b21b` 对比，同口径 27 个源文件中仅 [scheduler.ts](../../owa/core/src/scheduler.ts#L343)变更，保留已知的 `NO_PROGRESS` 终态。更多用户可见的调度变化发生在 Product。修改 OWA 算法前必须查清产品是否真的调用了它。

## 实际链路逐段审查

| 顺序 | 现在怎么走 | 可能断在哪里 |
| --- | --- | --- |
| 1. 进入会话 | [宿主入口](../../product/composition/src/index.ts)经原键受理，[运行协调器](../../product/composition/src/runs.ts#L93)绑定会话、模型、授信、模式 | 输入已受理仅证明命令有记录。等待项目构建槽、前序审批、历史未决都可能尚未请求模型 |
| 2. 确定任务 | [prepareBuild](../../product/composition/src/engineering.ts#L77)在规划请求前取目标、文件、检查套件及当前声明。审批绑定这个范围 | 规划模型看到的可写范围可能已经选错，Main 无权临时增加文件。应先给用户看目标与范围的差距 |
| 3. 规划与分配 | Super 经 `host.plan`，Work 经 `host.commitPlan` 创建固定任务。OWA 生成 OW13，RT14 绑定工作区和能力。[代码](../../product/composition/src/engineering.ts#L955) | “Main 已派工”事件在计划提交后产生，不能当作 Worker 已开始工具调用。Work 仍受审批、授权与验收约束 |
| 4. 形成实际指令 | [模型适配](../../product/composition/src/main.ts#L166)在明确目标时用当前输入及强制条件替换拟议的 objective 与 criteria，否则附加 currentRequest。观察器记录开发者收到的内容 | OWA 契约中的计划文字与实际模型所见可以不同。当前修正确实能防历史覆盖，也让事后对齐两份目标更困难 |
| 5. 运行与核查 | [RT 循环](../../runtime/loop/src/index.ts)、CP、K16、SB 完成读改测。[调度器](../../owa/core/src/scheduler.ts#L323)结算分配，校验 Worker 输出后进入 verifying。验证器核对真实候选、结果、停止和最后测试 | 工具请求、执行回执、Worker 最终报告、验收完成为四种事实。已知无改变和效果未知需要不同处理 |
| 6. 产生工程结论 | [工程收尾](../../product/composition/src/engineering.ts#L1153)要求目标完成、验收数量正确、候选账本无未决，返回 `Verified isolated candidate <摘要>` | 这个值供 PD 校验。还需要一次面向用户的解释。此处并未自动调用通用 OWA 的 `summarize` |
| 7. 回答与交付 | [运行协调器](../../product/composition/src/runs.ts#L446)核对目标与实际变更，可调用无工具的 Main 总结。[读取](../../product/composition/src/main-report.ts#L112)按最新记录追加复验、写回或撤销状态 | 模型总结有前提。复验、写回、提交分别发生，不能把早先的说明固定为“已交付” |

### 已复现的不可完成计划

用独立临时项目建 `a.js` 至 `d.js`，各 1 字节，手动批准范围允许四个文件，固定检查项为 `a.js`。调用真实 `configureBuild` 和 `prepareBuild`，不批准执行。输入“修改 a.js、b.js、c.js 和 d.js”得到包含全部四个文件的可写范围，未提前报告工具预算不足。

当前基础工具每次读一个文件，编辑须绑定最近一次对应读取，编辑后观察失效。[过滤规则](../../product/composition/src/main.ts#L204)和[进度计算](../../product/composition/src/main.ts#L338)决定先读再改。[精确目标核对](../../product/composition/src/build-target.ts#L154)要求所有点名文件都改到。按一次编辑完成每个文件、最后只测一次的最佳情况，最低工具调用数为 **2 × 文件数 + 1**，尚未计算失败修正、基线测试和额外检索。

| 必改文件数 | 最少工具数 | 现有开发者额度 | 本轮调用真实 `allowBatch` 的结果 |
| --- | --- | --- | --- |
| 1 | 3 | 6 | 预算可容纳 |
| 2 | 5 | 8 | 预算可容纳 |
| 3 | 7 | 8 | 只剩一次，无法再完成一整组读改测 |
| 4 | 9 | 8 | 第 9 次即最终测试被 `BUDGET` 拒绝 |
| 5 | 11 | 8 | 第 9 次读取已超限 |

测量用[实际配置](../../product/composition/src/engineering.ts#L244)和[预算函数](../../runtime/budget/src/index.ts#L113)，未调用外部模型或后端。此结论针对标准工具与当前策略。文件列表上限 128 不能转化成一轮可改 128 个文件的承诺。另一方面，仅输入“修改 d.js”也得到可写集合 `[d.js]`，检查仍为 `node --check ./a.js`。所以少量修改同样可能出现**检查成功而未覆盖修改处**。

### 为什么两个文件也可能提前结束

**两个文件至少要 5 次工具调用，额度有 8 次，但给 Worker 的指令在第一处修改后已经出现矛盾。** 我用“修改 a.js 和 b.js”调用真实的 [目标解析](../../product/composition/src/build-target.ts#L78)和 [engineeringSource](../../product/composition/src/main.ts#L49)。沿用[供应商测试](../../scripts/web-worker-provider.test.mjs)的内存传输方式，拦截全部请求，逐步输入配对的合成回执，检查适配器组装的系统消息和工具列表。四次组装中始终有“两个文件都要改”的要求。

| 已输入的回执 | 当步可用的工具 | 同一条系统消息末尾的指令 |
| --- | --- | --- |
| 无 | read、test | 读取一个可写文件 |
| 读到 a | read、edit、test | 立即改 a |
| 改好 a，尚未读 b | read、test | `Run test on the changed candidate now.` |
| 只改 a 后测试通过 | read、test | `The changed candidate passed. Return the JSON report now.` |

[进度计算](../../product/composition/src/main.ts#L338)只保留最近的读取、是否发生过编辑和末次测试结果。它无法回答“b 还没改吗”。[RT 必需步骤](../../runtime/loop/src/index.ts#L254)检查 edit 后是否有 test，未绑定文件集合。[工程验收](../../product/composition/src/engineering.ts#L749)核验候选、非空变化、测试及停止证明。到[产品收尾](../../product/composition/src/runs.ts#L449)才用 [candidateFacts](../../product/composition/src/review.ts#L106)核对明确目标。直接调用同一 `targetMismatch`，只传 a 返回 `TARGET_MISMATCH`，传 a 和 b 则通过文件集合核对。

本轮复现的是**指令冲突和判断时点**。读工具仍在，模型可以继续读 b。未测试真实供应商会选择哪个动作，也没有在原项目执行修改。提高预算无法消除这组矛盾。

**建议把进度判断放到派工与验收共用的目标核对中。** 对明确要求的文件，CP 从当前候选相对基线的实际差异计算已改集合，OWA 依据批准目标计算剩余项。改完又改回原文的文件重新列为待办。中途测试仅覆盖当时的候选。仍有目标未满足时，下一步应提示剩余文件、可用检查和剩余额度。额度不足或用户中断时给出部分结果。允许任务报告未完成，禁止直接转成功验收。首先回归 a → 测试 → b → 重测，以及 a → 回退 a → b 两种顺序。

### 为什么 Worker 有回报，用户却只看到一句状态

通用 [OWA.summarize](../../owa/composition/src/index.ts#L518)是显式操作，调用前后会检查成果。工程完成后该次 OWA 实例关闭。当前 Web Super 在宿主另外调用 [main.consult](../../product/composition/src/main.ts#L541)，新建无工具的短时 Main，根据已核准请求、Worker 简报和核实结果生成解释，封印后单独保存。**两个调用点不能同时发起总结**，否则会产生额外用量和可能冲突的回答。

- 历史 [23:06 案例](../acceptance/WEB.md#super-调度与结果回报)中，Main 排除了明确要求的新文本文件，Worker 只改网页。网页检查和写回是真实记录，原需求依然没有完成。现有目标核对及回报已经修正一部分路径，不能把旧模板当作所有当前任务的行为。
- [报告输入](../../product/composition/src/main-report.ts#L14)要求确有编辑、末次测试匹配、无目标偏差、有可用简报。请求超过 4000 字符、组合体超过 6500 字符或简报被过滤时不发总结。还要求已知计量、剩余至少 16384 Token、启动数小于 12、剩余审批时间足够，总结最多等待 20 秒。Work、复验和普通 PD 工程不触发该 Web 总结。
- 合理的兜底已经存在。无总结时读出实际文件、检查和交付状态。薄弱处是失败、部分完成和未派发路径没有同等详细的用户解释。`explanation` 会过滤多种交付承诺，但本地传入“已经通过了全量回归测试”仍被接受。这只证明过滤器不验证事实，不能推断真实模型已经输出过这句话。
- [Worker 会话](../../product/composition/src/worker-thread.ts#L132)是只读投影，记录一个开发者、可选评审、至多 32 条模型工具请求。完成且证据配对才列出操作详情，失败时[界面](../../interfaces/web/src/worker-chat.tsx)另查配对数量。没有完整的跨层调用标识时，不应依位置猜测哪一条被拒。接入多开发者前还要把固定角色槽改为按分配和代次查询。

### 组织级调度与恢复

独立 OWA 可持久化、重开和核对 Runtime。实际 [工程装配](../../product/composition/src/engineering.ts#L557)选 `memory: true`，`openProject` 使用作业 ID，未提供目录时[存储](../../infrastructure/project-store/src/sqlite.ts#L49)选内存。产品保留[任务和分配投影](../../product/composition/src/engineering.ts#L918)、运行、桥接和候选证据。ARCS 则按产品项目与授信修订持久化。这些数据可以核查已发生的事，但没有证据表明重启后能从最后一个推理步骤原地继续整个工程 DAG。

`concurrency: 2` 也不意味着两名开发者同时改代码。评审只收到检查建议任务且没有工具，验证器接受至少 12 字符、没有遗留请求的建议摘要。开发者占有唯一候选工作区，模型通道串行，项目同时只运行一个构建。真正的复验是[对冻结候选另外运行只读套件](../../product/composition/src/verification.ts#L447)，应向用户分别说明建议、复验和实际覆盖范围。

## 推荐方案与验收顺序

| 优先级 | 责任与改法 | 必须通过的反例 |
| --- | --- | --- |
| P0 | 宿主从当前消息保留原始目标和不确定项。OWA 在提交计划前比较拟议任务、已准范围和最低资源需求，RT/CP 提供工具成本及证据要求。不可行就解释、申请新范围或提出分批计划 | 四文件预算不足时零工具、零错误写入。缺少可覆盖套件不能宣称验收。历史网页不得替换本轮指定文件。变更授权范围后重新审批 |
| P0 | 项目宿主以现有 Run、验收和交付事实构造一份稳定结果，明确“要求、已做、验证了什么、没完成什么、下一步”。总结只可补充说明，状态、交付、测试范围由代码生成 | 成功、无改动、未提交、拒绝、检查失败、结果偏离、撤销、费用未知、断线重开均有可读答案。一个运行最多一次获准总结，刷新不补发 |
| P0 | 记录计划版本与实际派工之间的差异。若需纠正，先修订并锁定执行契约，再给 Runtime。Worker 视图保留实际输入、回报和动作阶段，失败也提供经核验的部分结果 | 同任务换代、迟到回报、缺一条回执、相同工具名多次出现，不串单、不补造正文、不把请求数当执行数 |
| P1 | 持久化项目目标和阶段进度。先试同一目标下的并行只读分析、单个写候选、独立验证。ARCS 负责版本义务和验收依赖，OWA 负责拓扑、预算和分配。任务提议需复核，不开放 Worker 任意再委派 | 两读一写、跨模块等待、冲突后返工、目标替换、撤权、旧分配释放失败。下一批引用已验证的前一批候选，整体验收前不写回原目录 |
| P2 | 在独立候选、共享基线、冲突检查和交付互斥完成后再支持多写者。插件可以提供成本或任务建议，只有原调度器能预留与派发 | 同文件竞争只能生成待解决冲突，不能静默覆盖。不同文件合成后必须重测。接管必须证明旧执行者撤权、停止、效果已结算且工作区已释放 |

**迁移与回退。** 先旁路计算可行性并与实际拒绝原因核对，再对确定不可执行的情况启用前置拒绝。旧会话只读既有事实，不补发、不改写历史。新增结果字段、分配列表或提议类型先审 OW、RT、PD、WB 的消费方与兼容性。回退停止创建新计划，保留原作业核查入口，不能把未结算的分批任务重新当作单任务派发。

回归依据包括[调度](../../tests/owa/scheduler.test.ts)、[自治](../../tests/owa/autonomy.test.ts)、[协调恢复](../../tests/owa/coordination.test.ts)、[介入](../../tests/owa/intervention.test.ts)、[协作契约](../../tests/arcs/collaboration.test.ts)、[宿主](../../scripts/web-main.test.mjs)和[浏览器](../../scripts/web-main-ui.test.mjs)。工具和套件如何扩展见[第五阶段](05-engineering.md)。

## 串行优化后的复核

本轮在[现有计划提交与调度](../../owa/composition/src/index.ts)接入[受信范围检查](../../owa/composition/src/work-v1.ts)，未另建调度器。一个必改项按一次读和一次改估算，独立检查和最终报告另计。四文件九次工具在原八次额度下，Main 规划和 Worker 都是零请求。两文件中途测试通过时仍会列出第二项，重新编辑使旧测试失效。原提议不完整时，日志保留提议摘要，已提交计划和实际派工都绑定本轮目标。实际差异、调用键、停止后的回执、检查覆盖与独立验收缺一不可。

[阶段实测](../../tests/owa/work.test.ts)还覆盖先回报再断开、两次重开、撤权、协作关系换代、缺回执及候选变化。主会话先从已核实记录产生可读答复，额外总结失败不会覆盖该答复或自动重发。额外总结内容本身仍是模型意见，交付、验收和用量要读取各自的事实。旧记录缺少逐项证据时无法补算历史调用。

该入口限一位负责实际工作的执行者与若干无工具顾问，普通 OWA 仍支持任务图。具备多写者一致性的合成、真实项目套件和产品工作台对当前目标的接入分别由后续阶段核对。当前两文件过程使用合成工具，另有真实 macOS 只读隔离专项，两种结果分列。
