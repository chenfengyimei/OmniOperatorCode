# 外部渠道与 OWA Super Agent 接入规范

本规范定义外部消息如何进入项目宿主，并保持与普通 Super 会话相同的 Main 调度、Worker 执行、审批、预算、审计和恢复链路。外部渠道只负责认证和归一化，不能绕过产品宿主直接执行项目程序。

## 架构结论

OWA 已具备 Super Agent 所需的核心链路。目标和约束进入 OWA，Main 负责计划、派工和汇总，Worker 是可复用的执行会话，临时子代理只在 Worker 的授权范围内工作，工具和写回经过受信宿主。产品层的 `webhook.v1` 只增加消息入口，不增加第二套调度器。

本项目没有发现一个可直接当作“DeepSeek Super Agent 官方标准”的独立规范。DeepSeek Harness 的公开实现体现了插件化、渠道适配和事件归一化等实践，本项目吸收这些接口思想，但 OWA、PD、RT、CP 和 Sandbox 的权限与证据边界仍以本仓库的协议为准。

## 工作台管理的信息源

[使用指南](../wiki/Webhooks.md) · [WB 1.44](../roadmap/phase7/CONTRACTS.md#wb-144--外部委托事件) · [ADR-404](../decisions/README.md#adr-404-外部委托事件与会话订阅)

项目宿主把来源绑定到项目授信代次和 `kind + source`。受管来源按订阅分发，未订阅的消息只进入收件记录。无密钥来源可供本机受信适配器经 `dispatchWebhook` 投递。启用内置签名回调后，旧适配器不得按无密钥路径投递。旧的未登记来源仍按线程规则运行。暂停、删除和旧授信不会触发默认新建会话。

- `ExternalPort.listen` 负责本机独立回调端口，`read` 负责读取公开 HTTPS 文本。守护进程装配实现。监听地址绑定到项目，重启时优先恢复原端口。占用时显示不可用。签名回调在解析路由和接收消息时核对当前凭据与来源修订。某来源的凭据缺失或不可用时立即拒绝该来源的回调，目录隐藏它的地址，其他有效来源继续共用端口。凭据只保存在本机凭据库，模型不可读取或替换。
- 回调由 GitHub HMAC、Gitee WebHook 密码、飞书签名及加密载荷、QQ 签名或通用 HMAC 适配器验证。网址仅允许公开 IPv4，解析后固定到已检查的地址并保留原主机名校验证书。直接读取按上一次成功提交的内容去重。请求超时为 15 秒，响应限 1 MiB。
- 宿主在同一事务内登记消息、初始订阅名单、各目标运行及去重结果。每个订阅使用独立保存点。收件编号由项目、授信、来源 ID 与投递编号决定，重新投递不追加新订阅者。单个目标拒绝会记录原因，运行完成与否按本机运行状态另查。
- 定时器按本机时间处理手动、每天和分钟间隔。离线跨过多个周期后按已持久化的到期槽启动一次。待执行的读取和模型运行保留身份，重启不重发未知请求。暂停或修改后，迟到的旧结果不能发布到新版本。已有运行仍受原审批与预算控制。
- 专属日报 Worker 可以作为其他来源的接收者。只索引当前订阅期间实际投给它的消息，聚合最近 24 小时内最多 32 条，保留来源和时间。取消再订阅从新修订开始。复用开发 Worker 时不会把它原有的其他订阅或会话历史转发出去。手动或定时完成的报告才产生新事件，收到消息本身不会循环发布。
- Main 通过 `list_external_sources`、`list_external_events` 和 `manage_external_source` 处理事件请求。使用确认时的快照，管理动作再次核对当前授信与修订。开发 Worker 只能读取与自己相关的快照。外部通知和日报运行不提供管理工具，正文不提升为后续用户指令。接入方应在发送前主动移除不需要的敏感数据。

### 受管通知与日报的上下文

宿主在每个接收会话的模型绑定完成后，按该次窗口估算系统消息、转义后的 UTF-8 字节和回复空间。通知只在必要时缩短正文，保留首尾、来源和收件编号前缀。仓库元数据很长时，优先保留仓库、编号、提交和状态。收件箱仍按来源脱敏并保存最多 24,000 个 Unicode 码点。来源本身截断与本次模型摘录分别标明。

日报保持完整任务，按时间倒序选取消息。网页与各条消息共用剩余空间，未能纳入的条数会写进输入。若任务本身已经超过窗口，执行仍会报告上下文不足。模型接收的输入与本次 PD09 记录、PD12 披露文本一致。预览和授权后重新启动都不会重新拼接正文或重新读取网页。普通用户输入、未登记来源和后续工程任务不使用这套摘录规则。

[WB 1.48](../roadmap/phase7/CONTRACTS.md#wb-148--外部事件检索) 将收件查询和分类放在项目宿主。Gitee 的 `createGiteeWebhookAdapter` 使用密码模式，检查 `X-Gitee-Token`，不支持签名密钥模式。GitHub 与 Gitee 均从原始正文生成稳定投递标识。自定义 HMAC 中继可以用 `wechat`、`wecom`、`bilibili.reply`、`bilibili.message` 等类型标明来源，或用 `chat.*` 和 `community.*` 声明分类。类型不改变校验方式或授信。

[ADR-439](../decisions/README.md#adr-439-agent-的外部事件历史读取) 的 `list_external_events` 允许传入 query 和来源 ID source。使用返回的 next 作为 offset，即使该页为空也要继续至 next 为 null。单条消息可传 sequence 与 nextContent 对应的 start，按 Unicode 码点读取余下的已保存内容。宿主在批准的收件序列范围内查找，不读取授权之后的消息。旧审批只读原有摘录。

两个查询工具都接受 `category`、`source` 和 `recipient`。后者是完整会话或 Worker ID。在 `list_external_sources` 中查的是批准时的订阅及本轮修改，可指定 `adapter`、启停状态 `state` 和 `subscription`。传 `mine` 查当前会话的订阅，`subscribed` 和 `none` 分别查询有、无可见订阅的来源。关键词还可以匹配已批准的接收路径、网址、任务和接收者 ID。

在 `list_external_events` 中查的是当时的实际投递。筛选使用 WB 1.50 的 `externalEvents.filter`。时间 `since` 是含起点的 Unix 毫秒数。`state` 为整次投递结果，`progress` 为处理请求的运行状态。指定接收者后只匹配同一目标的进度。Worker 只能查看授权内实际投给自己的消息及结果。没有订阅的历史仍可由 Main 用 `state=received` 检索。先前批准的状态不会被后来的运行覆盖。指定进度时，`unknownProgress` 计入本次扫描中因缺少运行状态而未能判定的事件数，不代表执行失败。

### 从工作台会话读取一次投递

[WB 1.53](../roadmap/phase7/CONTRACTS.md#wb-153--通知与接收记录) 的本机直连客户端可用会话 `thread.items[].externalEvent.id` 查询 `externalEvents`，传 `after: 0` 与完整 `event`，省略 `filter`。返回当前项目和授信内唯一匹配记录，`next` 为空。缺失时查询失败，不以模糊搜索替代。`preview` 来自脱敏收件内容，`input` 仍是投给该会话的原消息。此读取不会追加任务、改变订阅或授权。模型工具继续按已批准的可见范围查询。

### 信息源详情分页

需要名称、状态、标识与订阅人数时，优先单独调用 `list_external_sources` 并传 `summary=true`。摘要含来源 ID、名称、修订、类别、适配器、状态、可见订阅数 `subscriptionCount` 和当前会话是否订阅 `mine`。摘要不返回订阅者 ID、任务正文或网址。用完整来源 ID 作为 `source`，省略 `summary` 即可查询详情。两种列表均先筛选后分页，传入相同条件和 `offset=next` 读取下一页。只要 `next` 非空就还有匹配项。本轮管理操作改变目录后，重新从首条查询。

单个来源超过窗口时，保留 ID、名称、修订、适配器、状态和可见订阅数。将 `more` 中每一项原样传回同一工具，分别读取订阅名单和配置。订阅按完整记录返回。配置按 Unicode 码点分段，将同一来源的 `metadataJSON` 按 `start` 顺序拼接后解析。每一部分单独跟随其后续 `more`。不要把详情的 `cursor` 与列表偏移或摘要模式混用。授权失效或本轮可见记录变化后旧位置失效。

### 事件详情分页

单独调用 `list_external_events` 时，工具按模型窗口调整本页大小。列表的 `next` 是下一条未读记录的位置，沿用原筛选条件作为 `offset` 继续查询。正文的 `nextContent` 是本条事件内的 Unicode 码点位置，与原 `sequence` 一起作为 `start` 续读。正文分页结束时仍要区分传输结束与来源已截断。

当一条事件容纳不下，`more` 中的每个对象都可以原样传给同一个工具，包含 `sequence`、`part` 和 `start`。每次查询均受原审批与实际接收者限制。以下各项独立续读。

- `targets` 沿原顺序补齐接收者。摘要的 `targetCount` 是可见接收者数。
- `actions` 按最新在前返回处理记录，标注 `newestFirst`。摘要的 `actionCount` 只统计当前获准的记录。工作台的历史范围仍为每条事件最近 256 个任务。
- `metadata` 按 `start` 顺序拼接 `metadataJSON` 后解析来源和仓库字段。片段只含元数据，不含正文、接收者和操作列表。

### 仓库回调

[WB 1.50](../roadmap/phase7/CONTRACTS.md#wb-150--社区事件与提交查询) 支持用 `topic` 和提交号查找单次投递。Main 和有读取权限的 Worker 在 `list_external_events` 中使用相同主题和搜索规则，授权快照、订阅与实际收件范围不变。日报把远端报告的结论和提交号放进对应消息的摘录。

GitHub 和 Gitee 内置接收器只从通过渠道校验的正文提取字段。单个 PR、Issue 或评论可按仓库和编号关联。检查同时指向多个 PR 时只记录提交，未合并状态下不采信测试用的合并提交号。平台报告、投递状态和本机测试回执分开存放。工作台只按已检查的仓库、编号和提交构造官方站点链接。回调没有授予拉取、执行、发布或合并权限。

已配置凭据的内置 HTTP 接收器重收旧版 PR 或 Issue 时，只有原始正文字节生成的编号和旧版整条归一记录摘要都匹配，才可读取旧回执。不能还原旧投影时返回冲突并保留旧记录。受信本机 SDK 同编号不同内容仍拒绝。不会回填旧事件、补投或替换凭据。

### 跟进已投递的 PR

[WB 1.51](../roadmap/phase7/CONTRACTS.md#wb-151--pr-处理记录) 把跟进请求与接收回调分开。Web 和 App 可点「处理 PR」。Main 在外部事件管理轮次可先用 `list_external_events` 查收件，再调用 `manage_external_source`，参数为 `operation=task`、原事件 ID `event`、`taskOperation` 和可选收件会话或 Worker。未指定时使用当前会话。只能选择当时收到该条 PR 的 Super 或开发 Worker。点击处理或 Main 派工后，当前权限、预算与披露规则仍适用。收件通知和日报没有这个管理权限。

- `review` 核验事件的源提交、本机 HEAD、基准提交、唯一共同祖先和公开工作区字节。系统 Git 仅读取本机对象，使用临时元数据，不加载项目配置、钩子和远端。模型只能收到通过范围与敏感内容检查的只读差异，不能调用工具。
- `test` 再核验工程索引和文件身份，走已声明的隔离检查。可写文件和新建目录范围均为空，不产生候选和写回。运行完成可能有非零退出码。
- `merge-plan` 不调用模型。按同一投递和收件人读取最新完成情况，核对提交、工作区、审查完整性与隔离回执。证据缺失、失败、过期、检查输入漏掉仍存在的变更文件，均建议暂缓。即使输入齐全，也只证明本次配置的检查结果。平台最新状态、远端 CI 和分支保护需要另行核对。

管理工具的处理记录按批准时间冻结。旧审批不能发起新增动作。收件记录中的「处理进度」筛选原始投递的会话请求，「处理记录」显示后续任务。切换目标不会带入其他接收者的测试和审查结论。

## 入口分层

1. **Provider Adapter** 在 `@omnioperator/product-daemon/webhook-v1` 中验证来源签名、读取有限 JSON，并生成 `WebhookDelivery`。GitHub 使用专用归一化适配器。用户网站、飞书、QQ 或自建系统可以实现 `WebhookAdapter`，或者使用通用 HMAC JSON 适配器。
2. **本机认证通道** 使用现有双向认证 IPC。`webhook.v1` 是独立版本化子入口，旧 PD 根入口和只读 HTTP API 的指纹不变。
3. **Project Host** 按项目路径、授信修订、规则和请求键受理。会话创建、运行提交、外部来源记录和线程映射在一个 SQLite 事务中完成，提交后才返回受理回执。
4. **OWA/Runtime** 继续处理 Main、Worker、子代理、工具、审批、预算、验证、写回和恢复。外部事件不会获得宿主凭证、绝对路径或新的工具权限。

## 公开扩展点

### 发送已经归一化的事件

```ts
import { dispatchWebhook } from '@omnioperator/product-sdk/webhook-v1';

await dispatchWebhook(root, {
  project,
  delivery: {
    kind: 'my-site',
    source: 'production-site',
    deliveryId: 'event-123',
    thread: 'ticket-7',
    event: { title: 'New request', text: 'Please inspect the failing page' },
    receivedAt: Date.now(),
  },
});
```

重复投递使用同一来源、类型和投递编号时返回原会话与运行。相同编号携带不同正文会被拒绝。`thread` 用于把同一个外部 Issue、PR、工单或聊天线程继续投递到原 Super 会话。

### 自建 HTTP 渠道

`startWebhookGateway` 是显式启动的独立监听器。每条路由固定一个项目和适配器，默认只监听回环地址。通用 HMAC 适配器默认对 `deliveryId + "\n" + body` 签名，避免未签名的编号改变去重身份。GitHub 的标准签名只覆盖正文，因此适配器使用正文摘要作为内部去重编号。

```ts
const gateway = await startWebhookGateway({
  root,
  routes: [{
    path: '/hooks/site',
    project,
    adapter: createHmacJsonAdapter({
      kind: 'website',
      source: 'site',
      secret: process.env.SITE_WEBHOOK_SECRET!,
      thread: (event) =>
        event && typeof event === 'object' && !Array.isArray(event) &&
        typeof event['ticketId'] === 'string' ? event['ticketId'] : undefined,
    }),
  }],
});
```

自定义适配器必须验证供应商签名、限制正文大小、只保留明确字段，并把外部文本当作不受信数据。不得在适配器内执行命令、写项目文件、读取宿主凭证或把整份供应商原始载荷直接当作系统提示。

## 受理与失败语义

- **已受理** 表示来源记录、会话、运行和去重键已持久化。它不代表模型已经完成任务。
- **已完成、审批、待核查、失败** 继续使用普通运行状态和事件记录，外部渠道可以用 SDK 查询原运行。
- 签名错误、项目未授信、旧授信修订、规则不存在和重复键正文冲突会明确返回错误。未知写入或模型回执不会自动重放。
- 默认规则把事件交给普通 Super 会话。自定义规则可以选择 `ask`、`plan`、`build` 或 `work`，但仍受原有会话族、审批、预算、Sandbox 和交付边界约束。

## 与 OWA 的长期边界

渠道适配器、事件路由和会话映射属于产品扩展层。OWA 内核只接收结构化目标、任务图、策略事实、分配和结果，不依赖 GitHub、飞书、QQ、HTTP 或某个模型供应商。未来增加新来源时只新增适配器和规则装配，不复制调度器、授权表、状态机或数据库 Schema。

本节点已在本机回环模型验证通用 HMAC 渠道、GitHub 归一化、重复投递、正文冲突、线程连续性、项目授信和独立 HTTP 网关。真实 GitHub、飞书、QQ 账号回调、整日运行和付费模型自主规划仍需单独取证。
