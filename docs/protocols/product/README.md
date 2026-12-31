# PD · 产品边界协议 1.0.0

本页索引线上的 JSON 数据和本机调用约束。各行链接指向权威 Schema。基础标识、时间、摘要沿用 P01。应用数据不得携带核准令牌、任意宿主代码或可选择的隔离后端。

| 编号 | 类型 | 字段，包括可选项 | 行为及拒绝条件 |
| --- | --- | --- | --- |
| [PD01](../../../product/contracts/src/schemas/1.0.0/pd01.json) | ProductError | code, request | 错误类别映射命令退出码，未识别异常丢弃正文并归入 FAILED。 |
| [PD02](../../../product/contracts/src/schemas/1.0.0/pd02.json) | Installation | version, platform, arch, digest | 分发包按系统、架构、版本和内容摘要定位。不能以可运行推断隔离。 |
| [PD03](../../../product/contracts/src/schemas/1.0.0/pd03.json) | ProductConfig | revision, locale, schema | 本机配置以版本和修订比较交换，未知语言拒绝。 |
| [PD04](../../../product/contracts/src/schemas/1.0.0/pd04.json) | ClientIdentity | id, project, scope, expires | 回环读者绑定唯一项目和到期时间，撤销即断流，令牌不入库。 |
| [PD05](../../../product/contracts/src/schemas/1.0.0/pd05.json) | RpcRequest | jsonrpc, id, method, params | JSON-RPC 2.0 仅允许登记方法，参数按同名 Params 再校验。越权字段拒绝。 |
| [PD06](../../../product/contracts/src/schemas/1.0.0/pd06.json) | DaemonStatus | id, pid, started, version, hosts | 实例状态只读，连接复核版本。进程号用于诊断，不能单凭它接管。 |
| [PD07](../../../product/contracts/src/schemas/1.0.0/pd07.json) | ProductProject | id, path, identity, revision, trusted | 登记时解析物理根，每次请求重验。别名冲突或路径被替换均拒绝。 |
| [PD08](../../../product/contracts/src/schemas/1.0.0/pd08.json) | Conversation | id, project, revision, title, state, parent, created | 创建、分支、归档、恢复、清除均受项目和修订限制。分支最多复制十二条历史。 |
| [PD09](../../../product/contracts/src/schemas/1.0.0/pd09.json) | ProductInput | project, session, mode, text, key | 同一请求键绑定完整输入。重试读回原编号，异内容拒绝。单条输入最多八千个 UTF-16 单元。 |
| [PD10](../../../product/contracts/src/schemas/1.0.0/pd10.json) | ProductRun | id, project, session, mode, state, revision, created, key, reason, answer | 每次转换检查修订，已完成、取消、失败和待核查均不能自动重入。 |
| [PD11](../../../product/contracts/src/schemas/1.0.0/pd11.json) | ProductEvent | sequence, project, session, run, kind, at, revision, subject, text | 单项目顺序递增，按 after 排他读取。清除后保留编号与状态，移去文本。 |
| [PD12](../../../product/contracts/src/schemas/1.0.0/pd12.json) | ProductApproval | id, project, run, action, digest, expires, revision, state | 外发或工程审批绑定内容、配置、有效期和修订，超时和拒绝均不执行。 |
| [PD13](../../../product/contracts/src/schemas/1.0.0/pd13.json) | ModelSettings | project, revision, provider, model, endpoint, tokens, cost, rate | 本机只接受显式 IPv4 回环地址，Go 地址和模型由受信适配器固定。费用使用微美元。 |
| [PD14](../../../product/contracts/src/schemas/1.0.0/pd14.json) | Disclosure | project, session, content, model, expires, approved | 外发证明约束内容摘要及模型。实际外发以 PD12 的完整审批记录为准。 |
| [PD15](../../../product/contracts/src/schemas/1.0.0/pd15.json) | WorkspaceItem | file, size, digest | 相对路径、原始字节摘要、大小在消费前复验。更改后需要重新索引。 |
| [PD16](../../../product/contracts/src/schemas/1.0.0/pd16.json) | ExecutionEnvironment | id, platform, state, proof | 环境声明需要实际证明。未探测、过期、撤销和能力不足都不得执行。 |
| [PD17](../../../product/contracts/src/schemas/1.0.0/pd17.json) | TerminalLease | project, owner, generation, expires, operation | 终端需原始操作、所有者、执行代次及租约。当前只提供数据契约。 |
| [PD18](../../../product/contracts/src/schemas/1.0.0/pd18.json) | DevelopmentService | id, project, port, lease, state | 服务依附有效租约，端口不构成授权。当前未开通转发。 |
| [PD19](../../../product/contracts/src/schemas/1.0.0/pd19.json) | ChangeReview | id, project, base, candidate, evidence, state | 候选评审引用基准、结果和原始证据，单元通过后仍需单独决定交付。 |
| [PD20](../../../product/contracts/src/schemas/1.0.0/pd20.json) | Delivery | id, project, base, candidate, approval, state | 写回、撤销分别复核审批、目录、索引、引用和内容。停止未知时保持原意图。 |
| [PD21](../../../product/contracts/src/schemas/1.0.0/pd21.json) | Publication | id, project, remote, commit, previous, state | 分别记录远端目标和变更前后的提交。单端失败只对已证明未提交的一端重新审批。 |
| [PD22](../../../product/contracts/src/schemas/1.0.0/pd22.json) | ExtensionSettings | id, project, kind, revision, enabled, digest | 扩展按摘要和修订固定，登记不等于允许加载。当前只装配内置 Coding Pack。 |
| [PD23](../../../product/contracts/src/schemas/1.0.0/pd23.json) | ProductUsage | project, tokens, cost, requests, reserved, unknown | 消费只计一次。进行中及不可核销的用量继续占用额度。 |
| [PD24](../../../product/contracts/src/schemas/1.0.0/pd24.json) | Diagnostic | component, status, detail | 诊断只显示状态和固定说明，不输出环境变量、凭证和原始错误。 |
| [PD25](../../../product/contracts/src/schemas/1.0.0/pd25.json) | RecoveryPoint | project, cursor, generation, digest, unresolved | 重启先检查用户版本、事件连续性和最近有效检查点。中断运行转核查。 |
| [PD26](../../../product/contracts/src/schemas/1.0.0/pd26.json) | ClientPresentation | locale, width, height, view | 显示尺寸和语言限于客户端，不影响工作归属。终端控制字符不得直接回显。 |

## 传输与恢复

[端口定义](../../../product/contracts/src/ports.ts) 提供 34 个请求方法。认证 IPC 每连接一条请求。双方核对挑战与应答，长度头使用四字节大端序。报文不超过 2 MiB，非法编码、重复字段、超时或认证失败时断开。已提交后丢失响应时按原键查询。项目和会话编号不得跨项目使用。

[状态表](../../../product/contracts/src/transitions.json) 定义 RunStatus、DecisionStatus 和 DeliveryStatus 的全部有向边。模型无权创建新转换。状态变更和事实事件同事务提交。重复命令只返回已提交的引用。队列按会话保序，审批等待阻塞同会话后续请求。取消可能已产生效果的工程运行时保留核查屏障。待核查没有自动重放边。

[只读 API](../../../interfaces/api/openapi.json) 使用限期 Bearer 和受限的十种查询。请求需要本机正确的 Host，无浏览器来源。SSE 的 Last-Event-ID 为上次已处理序号。慢读断开后按持久游标继续。HTTP 状态投影隐藏对话正文、批准范围、操作明细和差异。完整用户数据仅通过认证的本机 SDK 展示。

## 兼容性和复验

初始登记 1.0.0。使用 `pnpm run generate` 生成类型，运行时按版本和闭合结构校验。[数据指纹](../../../product/contracts/baselines/1.0.0.json) 和 [公开声明指纹](../../../product/contracts/baselines/clients-1.0.0.json) 分开校验。修改已有使用方可见行为须提交兼容评审和迁移方案，使用新版本登记。原锁保留。

[契约样例与拒绝测试](../../../tests/product/contracts.test.ts) 覆盖全部类型、版本与额外字段。并发、断流与恢复见[产品验收](../../acceptance/PRODUCT.md)。已定义的记录只约束对应数据，生产接入以[节点表](../../roadmap/PHASE6.md)为准。

### 工程授权与执行兼容

PD12 的工程批准绑定任务、项目、模型配置和待执行描述。描述含工作区修订、清单、工具链、可写子集、基础内容、测试命令及期限。跨机时附带桥接环境，显式申请镜像时还锁定清单摘要、块布局、数量及字节数。扫描在项目私有状态保存物理标识和块摘要，发送前按原身份重读。扩大范围、来源被替换或过期都须重新检查，已经批准的摘要不会随操作改变。

[P15 V4](../../../protocols/src/isolation-v4.ts) 是新增的受信描述和内容读取契约，产品侧由 [engineering.ts](../../../product/composition/src/engineering.ts) 对接。[独立兼容锁](../../../product/contracts/baselines/execution-4.0.0.json) 固定公开声明指纹。运行行为另由[引用契约测试](../../../tests/product/reference.test.ts)验证。执行沿用 K16 与 P15 V3 正式门禁。旧协议、微内核和公开 SDK 无数据迁移。未获准的镜像文件不能经由小文件操作列表访问。

## 本机操作扩展 V1

[权威定义](../../../product/contracts/src/operator.ts)与[声明及 Schema 指纹](../../../product/contracts/baselines/operator-1.0.0.json)由 `node scripts/check-product.mjs` 复核。仅有受信本机连接可以向 `operator.v1` 发送闭合对象，由项目宿主重新检查登记与信任。PD05、旧版 SDK 和只读 HTTP 仍按原锁运行。测试覆盖额外字段、越权转发和伪造对象。

- draft、save 按会话和版本读取与条件保存，search 按已授权索引读取。terminal、take 仅读取或按代次领取终端观察权。
- prepare 返回申请及摘要。approve、reject 和 resolve 绑定原申请、摘要和请求键。inspect 只读。pending 可以被拒绝或进入 writing，完成后按动作进入 applied、restored、committed。丢失确认转 review，有完整证据才允许 resolve 核销。超时不能代替停止证明。
- publish 创建独立双端意图，withdraw 后不可发送，新申请获得新编号和摘要。send 首次提交，reconcile 只读回远端。repair 需重新审批，并且只能针对有证据证明未送达的一端。复用旧键不得新增副作用。未知结果维持 review。

## 本机 collaboration.v1

[独立的请求 Schema 与 TypeScript 类型](../../../product/contracts/src/collaboration.ts)和[初始兼容锁](../../../product/contracts/baselines/collaboration-1.0.0.json)定义产品所有者的协作命令。保留 PD01–26 与 operator.v1。通过 `@omnioperator/product-sdk/collaboration-v1` 的 collaborate(project, command, root?) 发起。command 包含 action、trust、key 和 data。请求采用本机认证通道的 JSON-RPC 2.0 信封，限制 32768 个序列化字符和 24 个一级业务字段。拒绝未知操作、伪造身份和直接写入生效结果。HTTP 及模型均不暴露该命令。

18 个编辑与 12 个查询的名称以 edits、queries 为准。具体语义见[手册](../../specifications/PRODUCT.md)与[产品适配器](../../../product/composition/src/collaboration.ts)。底层关系、契约版本、表决、交付仍按 AR01–15 校验。写入重用原键须保持原请求一致。旧信任修订拒绝，命令结果丢失时先查询历史。intervene 限制在所属会话，申请只改变下次双 Worker 构建的审批内容，不能改变已有派发。接管先核销旧审查员，介入依据缺失时不得将该项标记为完成。

## 本机 model.configure.v1

[模型配置请求](../../../product/contracts/src/model-v1.ts)沿用 PD05 的本机与 Go 目的地、请求键和修订，增加项目授信代次 `trust`。仅在认证 IPC 的 `parseLocal` 解码。可省略 `tokens`、`cost` 和 `rate`，由宿主在命令事务中继承项目现值。新项目两项上限为 0，估算费率为每百万 Token 1,000,000 微美元。前两项允许显式 0，费率必须为正。三个值均不得超过 1,000,000,000。

项目宿主在授信变化、修订冲突或有待处理运行时拒绝新写入。原请求键绑定方法和完整入参，原键原参读取旧回执。响应使用 WB 1.47 的 `ModelBinding`，由 SDK 核对项目、修订、目的地和指定预算。[独立兼容锁](../../../product/contracts/baselines/model-1.0.0.json)覆盖请求和 SDK 声明。PD05、PD13、只读 HTTP 与通用 SDK 保持原契约。该入口不接受凭证，不触发模型调用。

## 本机 webhook.v1

外部渠道使用独立的 [webhook-v1 子入口](../../../product/contracts/src/webhook.ts) 和 [外部渠道规范](../../specifications/WEBHOOKS.md)。请求仍是本机认证 IPC 的 JSON-RPC 2.0 信封，参数包含固定项目、请求键和已验证的 `WebhookDelivery`。`event` 只允许闭合 JSON，限制深度、条目、字符串和总字节数。未知字段、访问器、循环对象、原型对象、无效数字和不受信的额外载荷均拒绝。

`WebhookAdapter` 在守护进程中完成供应商认证与字段归一化。Project Host 将请求键、授信修订、外部来源、会话、运行和线程映射放进同一事务。重复投递按原键返回原结果，正文变化产生冲突。该入口只创建普通 Super 或受规则约束的 Work 运行，不能替换 OWA、审批、预算、Sandbox、交付和恢复状态机。旧只读 HTTP 不获得写入能力。
