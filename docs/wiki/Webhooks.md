# 外部渠道与 Webhook

Webhook 是外部事件进入 Super 的适配层。它让 GitHub Issue、Pull Request、自建网站、飞书、QQ 或其他系统把已验证的事件送到项目中的同一 Main 链，而不是为每个渠道复制一套调度器。

## 事件链路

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

通用 HMAC 适配器默认按 `deliveryId + "\\n" + body` 验证签名。路由默认绑定本机回环地址和一个项目。`thread` 用来把同一个外部工单持续投递到原 Super 会话。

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

Webhook 网关只在显式启动时监听，默认使用回环地址。密钥应由本机凭据端口或受管环境注入，不能写入仓库、URL 或事件正文。生产部署还需要独立的反向代理、来源白名单、速率限制、密钥轮换、回执审计和健康检查。

每个渠道都应覆盖签名错误、重复投递、正文冲突、线程连续性、项目撤权、网关重启和未知结果。真实 GitHub、飞书、QQ 账号回调以及整日稳定性需要单独取证，离线模拟不能替代这些证据。
