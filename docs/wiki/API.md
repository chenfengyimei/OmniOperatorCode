# 本机 API

## 入口选择

按用途选择入口。工作台和渠道使用独立的认证机制。

| 入口 | 用途 | 是否适合网页直连 |
| --- | --- | --- |
| 本机 IPC 和 `@omnioperator/product-sdk` | 产品会话、运行、事件、审批、模型和项目操作 | 由工作台或受信本机客户端使用 |
| `workbench.v1` | 工作台分页、差异、工具链、布局和状态投影 | 通过本机网关使用 |
| 临时 HTTP API | 有限的脱敏只读查询和事件流 | 只监听 `127.0.0.1`，默认关闭 |
| [外部委托事件](Webhooks.md) | 签名回调或本机 SDK `webhook.v1`，支持同一来源投给多个会话 | 供服务端使用，不接受浏览器跨域请求 |

浏览器和桌面 App 不持有宿主凭证。请不要把守护进程 IPC、一次性令牌或本机端口暴露到局域网。

## 临时 HTTP API

`@omnioperator/product-api` 的 `startApi(project, seconds, dispatch)` 显式创建一个短期只读 API。TTL 必须大于 0 且不超过 3600 秒。返回值包含 `url`、Bearer `token`、项目身份和 `close`。调用方负责在不用时关闭 API。

### `POST /v1/rpc`

请求体是 JSON-RPC 2.0。必须使用 `Content-Type: application/json`、短期 Bearer token、`Host: 127.0.0.1:<port>`，并且不能带 `Origin` 或 `Sec-Fetch-Site`。单个请求体不超过 64 KiB。

只允许以下方法。

- `runs.list`
- `runs.get`
- `events.list`
- `tasks.list`
- `workers.list`
- `usage.get`
- `conversations.list`
- `conversations.get`
- `approvals.list`
- `project.inspect`

这些方法只读。响应会移除输入、回答、历史、正文、请求键、提示词、目标、干预、评审、操作和标题等敏感字段。HTTP API 不能创建会话、提交运行、修改模型、授信项目、批准写入或执行命令。

```ts
const response = await fetch(apiUrl + '/rpc', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + token,
  },
  body: JSON.stringify({
    jsonrpc: '2.0',
    id: crypto.randomUUID(),
    method: 'runs.list',
    params: { project },
  }),
});
```

### `GET /v1/events`

事件流使用 Server-Sent Events。`Last-Event-ID` 必须是非负整数，服务端会从该序号后继续读取。事件采用 `visibleEvent` 投影，不包含原始正文。TTL 到期、调用 `close` 或连接断开后，服务端结束流。

## 工作台协议

WB 1.44 在本机直连工作台增加信息源目录 `externalSources` 和按游标读取的 `externalEvents`。创建、编辑、暂停、删除、订阅和立即运行分别由项目宿主核对操作键和版本。接入指引见[留言板推送示例](Webhooks.md#留言板推送示例)，字段见 [WB 1.44](../roadmap/phase7/CONTRACTS.md#wb-144--外部委托事件)。

`workbench.v1` 使用项目 ID、授信修订和代次绑定请求。工作台 SDK 的 `workbench(params, root)` 只负责构造 JSON-RPC 请求并通过本机传输发送。页面、差异、工具链和布局命令的完整联合类型位于 `@omnioperator/wb-contracts`，不要手写未登记的命令。

每次读取都要携带当前 generation。遇到 `CONFLICT` 或版本变化时，重新打开工作台并从新代次读取。分页差异必须核对运行 ID、页码、变更 ID 和摘要，不能把单页内容当作完整差异。

## Operator 与 Collaboration

`operator.v1` 只给受信宿主使用，包含准备、审批、核查、交付、回撤、修复和保存命令。普通网页和插件不能直接调用它。

`collaboration.v1` 用于 ARCS 关系查询和修改。它要求项目、trust 修订、请求键、动作和数据对象，并限制动作集合和载荷大小。新集成应优先使用 `@omnioperator/product-sdk/collaboration-v1`，不要直接拼 JSON。

## 错误和幂等

错误代码来自产品协议和工作台客户端。调用方应区分 `DENIED`、`CONFLICT`、`BUDGET`、`APPROVAL`、`TIMEOUT`、`UNAVAILABLE` 和 `UNKNOWN`。所有有副作用的调用都要使用稳定请求键。回执不明时先查询原请求键、运行或事件，不要用新键重放。
