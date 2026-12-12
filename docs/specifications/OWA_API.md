# OWA 和 ARCS 公开接口与接入边界

2026-12-13 · 1.0.0 · 对应 1525d04。[最小装配](../../scripts/owa-lab.mjs)和[运行手册](OWA_RUNTIME.md)配套使用。下表按使用者列出入口。类型细节以入口的声明为准。工作区包前缀均为 `@omnioperator/`。

## 权限和版本

| 持有者 | 公开入口 | 接入规则 |
| --- | --- | --- |
| 类型消费者 | [ow-contracts](../../owa/contracts/src/index.ts)、[ar-contracts](../../arcs/contracts/src/index.ts) | 使用各自的 validate、check、transition 校验数据和边。ID 只标识对象，授权由绑定的宿主和微内核判定 |
| 项目所有者的会话 | [owa-sdk](../../owa/sdk/src/index.ts) | 接收项目宿主返回的 ProjectClient。不能接触 Runtime、数据库、治理端或其他会话原文 |
| 受信项目宿主 | [owa-composition](../../owa/composition/src/index.ts) | 保管 createOwaHost、openProject 返回值与授权检查函数。每个项目单独构造运行时和私有目录 |
| 受信运维 | [owa-composition/control-v1](../../owa/composition/src/control-v1.ts) | control(host) 只接受实际宿主句柄。actor 必须来自已验证的上游身份，禁止按模型回包赋值 |
| 关系参与者 | [arcs-sdk](../../arcs/sdk/src/index.ts) | 独立运行使用 createArcs(options, governance)，集成使用 project.arcs(actor)。宿主完成身份认证后仅交出对应绑定视图 |
| 领域扩展 | [contract-governance](../../domains/contract-governance/src/index.ts)、[acceptance-governance](../../domains/acceptance-governance/src/index.ts) | 内置 manifest 与 assess。签署意见、发布契约、接受成果均由外部权威复核 |
| 受信适配 | [owa-adapters](../../owa/adapters/src/index.ts) | runtimeAdapter 按分配 ID、档案和工作区取得 HostConfig。bindKernel 绑定 SDK 能力，channel 封装 P09。Main 工具列表及绑定均为空 |
| Runtime 宿主 | [rt-composition/managed-v1](../../runtime/composition/src/managed-v1.ts) | createManagedRuntime 后先 openDormant，只读 observe、inspectOperations 与 subscribe。协调完成后 activate。pause、resume、notify、checkpoint、cancel、idle、drain、release 各自负责单次分配 |
| 供应商适配 | [rt-providers/go-v1](../../runtime/providers/src/go-v1.ts) | goSession 由受信配置注入。普通 Chat 入口不携带该会话字段 |

## 受限项目端

| 场景 | 调用 | 必须复核的事实 |
| --- | --- | --- |
| 会话和需求 | openMainSession、submit、createGoal、reviseGoal | 调用者显式给出咨询、状态、提示或目标语义。目标正文须与结构化目标相符。目标受理返回 ID，后台继续规划 |
| 计划和任务 | getGoal、getPlan、getPlanHistory、listTasks、getTask、explainTask | 读取时注意目标修订、任务修订和执行代次的区别。读后修改使用相应修订 |
| 控制 | pause、resume、cancel、reprioritize、requestIntervention | 暂停请求不证明已经停止。取消不得消除未知效果占用。主分配只能由可信端更换 |
| 成果 | getArtifact、getEvidence、getReport | 前两者复核工件状态、摘要或证据有效性。报告保留历史意见，复用须重新验证。普通端不返回私有路径和原始标准输出 |
| 订阅和恢复 | subscribe、checkpoint、inspect、close | 保存最后成功处理的事件序号。断线重订阅，去重后更新游标。close 断开本连接 |

项目宿主先等待 ready，再调用 connect。手动装配可以通过 plan、commitPlan、link、tick 控制派发，通过 observe、allocations、usage、valid 查询状态，使用 summarize 汇总已验证的当前计划。stop 紧急阻断新增工作，close 协调关闭。治理和介入通过 governance、intervention 子端口提交，messages 处理受限收发。运维入口的 explain、health、remember、find、pending、acknowledge 用于追溯来源、核对预算和通知、按有效期读取知识。不要把管理句柄封装进普通 SDK 返回值。

## ARCS 绑定视图

| 场景 | 方法 | 拒绝条件 |
| --- | --- | --- |
| 主体与关系 | registerSubject、proposeRelationship、activateRelationship、suspendRelationship、resumeRelationship、closeRelationship、getRelationship、getHistory | 跨项目、自引用、无权代表来源、旧修订、过期、未清义务 |
| 拓扑与依赖 | queryGraph、analyzeImpact、dependency、getDependencies、obligation | 遍历截断时不得据此自动发布。Mock 只用于允许的早期阶段，最终验收要求更高 |
| 契约与协商 | getContract、validateContract、proposeChange、getChanges、submitOpinion、approve、publishVersion | 重复表决、基础摘要漂移、影响清单变动、未同意、未获批准、超时 |
| 同步与联合成果 | synchronize、ack、createGroup、getGroup、changeMembership、integrate | 非成员、失效订阅、未决义务、无独立集成验证器、证据或版本不匹配 |

主会话计划和契约发布都须先提交意图。请求键限定在同一项目与主体内，复投内容冲突时返回 KEY_CONFLICT。STALE 或 PLAN_CONFLICT 要重新读取版本。REVIEW、HOLD、EFFECT_UNKNOWN 要按原操作核查，禁止换键重试。出现 DENIED 时回到权限与作用域检查。成功提交的通知仍需消费者确认，不能用收到消息替代成果验证。

## 兼容与回退

[OW 协议](../protocols/owa/README.md)和[AR 协议](../protocols/arcs/README.md)各自生成类型并锁定结构。[主声明锁](../../owa/contracts/baselines/public-1.0.0.json)固定 12 份声明，[运维增量锁](../../owa/contracts/baselines/control-1.0.0.json)独立固定两个文件。已有 RT 和更低层检查保持。新增可信入口须经版本评审，禁止在原处重建既有锁。撤下适配前关闭新增受理，按原绑定核销占用，保留项目库、事件和原始证据。
