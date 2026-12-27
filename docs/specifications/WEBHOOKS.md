# 外部渠道与 OWA Super Agent 接入规范

本规范定义外部消息如何进入项目宿主，并保持与普通 Super 会话相同的 Main 调度、Worker 执行、审批、预算、审计和恢复链路。外部渠道只负责认证和归一化，不能绕过产品宿主直接执行项目程序。

## 架构结论

OWA 已具备 Super Agent 所需的核心链路。目标和约束进入 OWA，Main 负责计划、派工和汇总，Worker 是可复用的执行会话，临时子代理只在 Worker 的授权范围内工作，工具和写回经过受信宿主。产品层的 `webhook.v1` 只增加消息入口，不增加第二套调度器。

本项目没有发现一个可直接当作“DeepSeek Super Agent 官方标准”的独立规范。DeepSeek Harness 的公开实现体现了插件化、渠道适配和事件归一化等实践，本项目吸收这些接口思想，但 OWA、PD、RT、CP 和 Sandbox 的权限与证据边界仍以本仓库的协议为准。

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

`startWebhookGateway` 是显式启动的独立监听器。每条路由固定一个项目和适配器，默认只监听回环地址。通用 HMAC 适配器默认对 `deliveryId + "\\n" + body` 签名，避免未签名的编号改变去重身份。GitHub 的标准签名只覆盖正文，因此适配器使用正文摘要作为内部去重编号，并把 GitHub 投递编号作为不受信事件字段保存。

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
