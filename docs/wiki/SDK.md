# SDK 指南

## 使用范围

仓库内的 SDK 包目前全部标记为 `private`，它们是 pnpm workspace 的受控入口，不是已经发布到 npm 的公共包。外部项目要集成时，应通过复制受支持的适配器、建立 workspace 依赖或等待正式发布说明，不能假设 `npm install @omnioperator/...` 已经可用。

## SDK 入口

| 包或入口 | 用途 |
| --- | --- |
| `@omnioperator/product-sdk` | 连接本机产品守护进程、打开项目、创建会话、提交运行、读取事件、审批和模型设置 |
| `@omnioperator/product-sdk/model-v1` | 读取模型绑定，配置本机或 Go 模型及可选的项目预算 |
| `@omnioperator/product-sdk/workbench-v1` | 调用版本化 `workbench.v1` 本机入口 |
| `@omnioperator/product-sdk/webhook-v1` | 创建并派发已归一化的外部事件 |
| `@omnioperator/product-sdk/operator-v1` | 受信宿主的交付、核查、撤回和修复命令 |
| `@omnioperator/product-sdk/collaboration-v1` | 查询和修改 ARCS 协作关系 |
| `@omnioperator/workbench-client` | Web 与桌面共享客户端门面和宿主接口 |
| `@omnioperator/owa-sdk` | OWA 项目客户端和目标、计划、任务、检查点操作 |
| `@omnioperator/rt-sdk` | Runtime 会话、运行、事件、工具结果和恢复操作 |
| `@omnioperator/ex-market-sdk` | 插件清单和签名发布请求 |
| `@omnioperator/protocols` | 公共协议类型、Schema 辅助函数和 `app-host.v1` |

包的真实导出以各自 `package.json` 的 `exports` 和 `src/index.ts` 为准。

## 模型与预算

通过 `projectModel(client, project, root)` 读取当前模型，通过 `configureProjectModel(project, configuration, root)` 保存。两者使用与客户端相同的本机档案目录。项目须已授信，授权变化后重新打开项目。配置传入 `key`、`revision`、`provider`、`endpoint`、`model`。可选的 `tokens` 和 `cost` 分别控制项目累计 Token 和微美元上限，首次默认为 0，切换时保留省略项。费率 `rate` 为每百万 Token 的微美元数，首次默认 1,000,000。相同请求用相同的键和原始修订查询回执。旧 `model.set` 依旧要求三项均为正数。

## 产品 SDK 最小流程

下面的代码展示真实的 `@omnioperator/product-sdk` 客户端形状。它不会绕过项目授信、审批、隔离或交付门禁。

```ts
import { randomUUID } from 'node:crypto';
import { connect } from '@omnioperator/product-sdk';

const client = await connect({ root: process.env.OMNICODE_HOME, start: true });
try {
  const project = await client.projects.open({ path: '/absolute/path/to/project' });
  const session = await project.conversations.create({ title: '首页改版' });
  const run = await session.submit({
    mode: 'build',
    text: '先检查现有入口，再提出并实现首页改版。完成后报告修改文件和检查结果。',
    requestKey: randomUUID(),
  });

  for await (const event of run.events()) {
    console.log(event.kind, event.text ?? '');
  }
  const result = await run.result();
  console.log(result.state, result.answer ?? result.reason ?? '');
} finally {
  client.close();
}
```

`connect` 默认使用本机档案。`start: false` 只连接已经运行的守护进程。`projects.open` 使用绝对路径并返回项目身份。`conversations.create` 支持 `parent` 以建立展示上的父会话关系。`submit` 必须传入 `ask`、`plan` 或 `build` 模式和稳定 `requestKey`。

## 运行控制

`run.status()` 读取当前状态。`run.events(after, signal)` 按事件游标读取该运行的事件。`run.result(signal)` 会等待 `queued` 或 `running` 结束。`run.control('pause' | 'resume' | 'cancel', revision, key)` 通过版本和请求键执行控制。控制调用返回新的运行记录，调用方应保存新的 `revision`。

项目会话还提供 `approvals()`、`decide()`、`checkpoint()`、`inspect()`、`status()` 和 `trust()`。项目权限撤销后，正在运行的任务会按产品协议进入撤销或核查路径。

## Webhook SDK

```ts
import { dispatchWebhook } from '@omnioperator/product-sdk/webhook-v1';

await dispatchWebhook(process.env.OMNICODE_HOME!, {
  project,
  delivery: {
    kind: 'website',
    source: 'support-site',
    deliveryId: 'ticket-123-update-4',
    thread: 'ticket-123',
    receivedAt: Date.now(),
    event: { title: '需要检查首页', text: '请修复登录页的错误提示' },
  },
});
```

`dispatchWebhook` 接收已由 Provider Adapter 验证并归一化的事件。相同来源、类型和 `deliveryId` 会复用原回执。事件内容有深度、字段数和 1 MiB 负载限制。适配器不应把凭据或未筛选的原始载荷送进模型。

## 工作台客户端

`WorkbenchClient` 通过注入的 `WorkbenchTransport` 访问工作台协议，通过 `HostTransport` 访问桌面宿主能力。它提供 `request`、`hostCapabilities`、`hostInvoke`、`subscribe`、`observeHost` 和 `close`。宿主事件使用递增序列，出现缺口时抛出 `WorkbenchError('CONFLICT')`，调用方应重新读取状态。

稳定错误类别包括 `LOCKED`、`DENIED`、`CONFLICT`、`BUDGET`、`VERSION`、`INVALID`、`UNAVAILABLE`、`APPROVAL`、`REVIEW`、`INTERRUPTED`、`TIMEOUT` 和 `UNKNOWN`。`UNKNOWN` 表示结果不能证明，不能自动重试写入。

## OWA 和 Runtime SDK

OWA 的 `bindProject` 为目标、计划、任务、暂停、恢复、取消、干预、证据、检查点和报告提供显式方法。Runtime 的 `bindSession` 提供提交、引导、订阅、暂停、恢复、取消、检查点和清理。两个绑定器都只转发公开方法，不把宿主对象通过对象展开泄露给调用方。

## 插件作者 SDK

`createPluginManifest` 只创建 `external` 且 `isolated` 的清单。`createPublishRequest` 计算 `market.manifest.v1` 摘要，构造固定签名载荷并调用注入的 `sign` 函数。SDK 不保存私钥，不执行制品，也不替代安装授权。

```ts
import { createPluginManifest, createPublishRequest } from '@omnioperator/ex-market-sdk';

const manifest = createPluginManifest({
  id: 'acme.review-helper',
  version: '1.0.0',
  content: contentDigest,
  schemaDigest,
  contributions: [{ kind: 'skill', name: 'review', version: '1.0.0' }],
  permissions: ['project.read'],
});

const request = createPublishRequest({
  manifest,
  publisher: 'acme',
  keyId: 'acme-signing-key',
  artifact: { digest: artifactDigest, size: artifactSize, mediaType: 'application/zip' },
  summary: '代码审查助手',
  description: '提供受控的审查建议',
  sign: (payload) => signer.sign(payload),
});
```

示例中的 `contentDigest`、`schemaDigest`、`artifactDigest` 和 `signer` 由作者工具提供。不要用占位字符串绕过 Schema 或签名检查。
