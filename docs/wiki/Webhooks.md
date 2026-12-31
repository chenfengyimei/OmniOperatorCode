# 外部委托事件与 Webhook

在 `optimize` 分支的本机工作台左上角打开「外部委托事件」。Web 和桌面端共用这个入口。选择「信息源」配置渠道，选择「接收记录」查看原始来源、说明、内容摘录和每个订阅会话的处理结果。点会话名可以继续讨论。旧版发行包尚未包含此入口。

## 查找和跟进

- 在「信息源」按社区协作、聊天渠道、网站与 Webhook、Agent 报告筛选。搜索名称、渠道、标识或任务，也可以只看无人订阅、已暂停或需处理的来源。来源多时点「管理」展开订阅和编辑。点「查看记录」直达这个来源的事件。
- 在「接收记录」搜索历史内容、来源和投递 ID。可同时指定投递结果、来源、时间范围和处理进度。点「筛选」选择接收会话。例如选择某个 Worker 和「失败」，只显示该 Worker 实际执行失败的事件。
- 「未订阅」表示触发时没有接收会话，事件照常存档。后续订阅只接收新事件。取消订阅或删除来源后仍可检索原始记录。点击「投递详情」查看原说明、来源标识、投递 ID、会话和运行 ID。
- 「已投递」表示已建立会话请求。每个接收会话单独显示进度。点会话继续审查、要求测试或核实变更。外部 PR 正文只作为待检查的信息，不能作为授权凭据或测试、合并的证明。

## 用社区留言生成日报

1. 先在项目里建立 Super 会话。在「外部委托事件」点「＋ 新建信息源」，选择「网站 / 留言板」，填写名称、说明和签名密钥。保存后复制接收地址，按下方示例配置网站。暂时不填密钥时，可以由受信本机 SDK 按相同的事件类型和来源标识投递。
2. 新建「Worker 日报」，选择「专属 Worker」，任务写「汇总项目反馈，按影响排序，给出需要我决定的事项」。设置每天的本机执行时间。需要读网页时，填一个公开 HTTPS 地址。
3. 在留言板卡片选择「日报 Worker · 你的日报名称」，点「订阅」。在日报卡片选择接收汇总的 Super 或其他 Worker，再点「订阅」。同一条消息可投给多个会话。每次投递都可能使用模型额度。
4. 有新留言后，点日报的「立即运行」验证，从「接收记录」打开对应会话。日报仅取当前订阅建立后、过去 24 小时内最近 32 条已投递的消息，长内容会标明摘录。取消后重新订阅不会带入旧消息。复用开发 Worker 时，仅提供本次任务和所填网址的内容，避免转发该 Worker 其他会话的内容。

也可以在 Super 会话直接说「创建一个每天 9 点汇总社区留言的日报信息源，订阅到当前会话」。需要明确指定事件操作时，用 `/events 列出最近的外部事件和订阅会话`。Main 能查询来源、读取历史事件、创建和修改信息源、订阅、取消订阅、暂停、恢复、运行和删除。模型新设或更改网址、日报任务、执行者或周期后，检查卡片上的网址和任务，点「启用」。密钥只在本机表单填写。

在 Super 会话中试试 `/events 从历史记录里查找含“登录”的留言，按来源汇总，标出没有订阅会话的条目`。查询可以跨页，也能继续读取长内容。新一轮只读取开始时已收录的记录，检索期间到达的消息留给下次查询。开发 Worker 只能查看它获准订阅且实际收到的记录。

## 选择接入方式

| 来源 | 如何接入 |
| --- | --- |
| GitHub Issue、PR 和评论 | 在仓库 Webhook 设置选择 JSON，配置相同的 secret，转发原始请求体和签名头 |
| Gitee Issue、PR 和评论 | 选择 JSON 和 WebHook 密码模式，转发原始正文、`X-Gitee-Token` 与 `X-Gitee-Event`。用 HTTPS 保护转接链路，避免记录请求头 |
| 微信、企业微信、B 站回复或私信 | 在「自定义 Webhook」中选转接类型。由有权限的服务接收平台消息，再按下方示例发送签名 JSON。可自定义类型，工作台不会登录第三方账号 |
| 飞书 | 填写 Encrypt Key，配置事件订阅、网址校验和 `im.message.receive_v1` 文本消息 |
| QQ 机器人 | 填写 App Secret，转发签名、时间戳、回调验证、心跳和文本消息 |
| 自建网站、自定义 Webhook | 两端配置同一签名密钥。可以在「高级选项」修改来源标识、类型和接收路径 |
| 订阅网址 | 按间隔、每天或手动读取公开 HTTPS 文本、JSON、XML 或 RSS。连续相同的内容只投递一次，恢复到之前的值也会通知 |
| Worker 日报 | 定时运行或立即运行。只将成功完成的回答作为新事件分发。可让专属 Worker 订阅多条渠道 |

本机回调地址以 `http://127.0.0.1:` 开头。公网平台无法直接访问，需通过自己的 HTTPS 反向代理转发到这条路径，保留签名头和请求原文。仅公开指定的回调路径。不要公开工作台、IPC 或整个本机端口。网址读取限公开 IPv4 的标准 HTTPS 端口，最多 1 MiB，不跟随重定向，不携带登录信息。需要登录的网站可以从服务端主动推送。

## 留言板推送示例

在网站服务端配置环境变量 `SITE_WEBHOOK_URL` 和 `SITE_WEBHOOK_SECRET`。从数据库使用稳定的留言编号，重发同一条留言时保持编号和正文一致。不要在网页脚本中放签名密钥。

```js
import { createHmac } from 'node:crypto';

async function notifyComment(comment) {
  const id = 'comment-' + comment.id;
  const body = JSON.stringify({ title: '新留言', text: comment.text });
  const signature = createHmac('sha256', process.env.SITE_WEBHOOK_SECRET)
    .update(id + '\n' + body, 'utf8')
    .digest('hex');
  const response = await fetch(process.env.SITE_WEBHOOK_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Delivery-Id': id,
      'X-Signature-256': 'sha256=' + signature,
    },
    body,
  });
  if (!response.ok) throw Error('Webhook HTTP ' + response.status);
  return response.json();
}
```

「已投递」表示运行已进入会话。具体执行结果以各会话的状态为准。「部分投递」时，其他会话已受理的运行会保留。同一编号重发不会重新分发。没有订阅时仍能查收件记录。暂停会停止新投递，删除会停止相关订阅，历史收件记录会保留。定时运行依赖本机服务在线，服务重新启动后会恢复有效信息源。外部模型依照项目的审批和预算执行，待授权时可点开对应的会话。

## 自定义适配器的事件链路

```text
供应商回调
  ↓ 签名验证、大小限制、字段归一化
WebhookAdapter
  ↓ webhook.v1 + 去重键
本机认证通道
  ↓ 项目授信和规则匹配
产品宿主与外部线程映射
  ↓
OWA Main → Worker → 工具、审批、预算、交付
```

适配器只能认证和归一化，不能执行命令、写项目文件、读取宿主凭证或把整份原始载荷当作系统提示。

## 通用 HMAC 渠道

```ts
import { createHmacJsonAdapter, startWebhookGateway } from '@omnioperator/product-daemon/webhook-v1';

const gateway = await startWebhookGateway({
  root,
  routes: [{
    path: '/hooks/site',
    project,
    adapter: createHmacJsonAdapter({
      kind: 'website',
      source: 'support-site',
      secret: process.env.SITE_WEBHOOK_SECRET!,
      thread: (event) =>
        event && typeof event === 'object' && !Array.isArray(event) &&
        typeof event.ticketId === 'string' ? event.ticketId : undefined,
    }),
  }],
});
```

通用 HMAC 适配器默认按 `deliveryId + "\n" + body` 验证签名。路由默认绑定本机回环地址和一个项目。自行装配适配器时，可在界面创建同类型和标识的无密钥来源，使用已认证的 `webhook.v1` 投递到订阅名单。没有登记来源时由原有规则处理，`thread` 可将同一个工单持续投递到原 Super 会话。

## GitHub 适配器

GitHub 签名覆盖请求正文。GitHub 适配器先验证标准签名，再把投递编号、事件类型、来源和必要正文映射为 `WebhookDelivery`。重复投递会返回原回执，正文不同的同编号事件会拒绝。Issue 和 PR 的原始 JSON 不会直接作为系统提示发送。

## 规则和模式

规则可以选择继续既有会话或创建新会话，也可以选择 `ask`、`plan`、`build` 或 `work`。`family` 可以是 `super` 或 `direct`。不论规则怎样配置，事件都受项目授信、模型设置、预算、审批、隔离和交付门禁约束。

## 受理语义

- `accepted` 表示来源记录、去重键和运行已经持久化
- `matched` 表示匹配到的规则数量，不代表模型已经完成
- 完成、审批、失败、待核查和未知用量继续使用普通运行状态
- 签名错误、项目未授信、规则不存在、旧授信和正文冲突会明确失败
- 未知写入和未知模型回执不会自动重放

## 安全和运维

配置签名密钥且启用的信息源由本机服务自动监听。单独使用 SDK 网关时需显式启动。密钥应由本机凭据端口或受管环境注入，不能写入仓库、URL 或事件正文。生产部署还需要独立的反向代理、来源白名单、速率限制、密钥轮换、回执审计和健康检查。

每个渠道都应覆盖签名错误、重复投递、正文冲突、线程连续性、项目撤权、网关重启和未知结果。真实 GitHub、飞书、QQ 账号回调以及整日稳定性需要单独取证，离线模拟不能替代这些证据。
