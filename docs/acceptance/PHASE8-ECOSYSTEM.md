# 第八阶段插件生态验收记录

本记录只覆盖第八阶段新增的插件市场基础，不把本地目录测试标记为公共市场或三平台发行验收。

## P8-N01 · 插件协议、作者 SDK 与安装门禁

### 交付

- `extensions/market-contracts` 提供独立 `market/1.0.0` Schema、运行时校验、兼容基线和公共端口。
- `extensions/market-core` 提供提交、审核、发布、搜索、下架、撤销、恢复、持久化注入和安装授权。
- `extensions/market-sdk` 提供 Super 可调用的清单和发布请求构造器，签名端口由调用方注入。
- 依赖表、架构检查、工程检查和文档登记已更新。

### 本机验证

环境为 macOS ARM64、Node.js 24.16.0、pnpm 11.25.0，使用本地测试签名回调和内存或注入存储。

```text
pnpm run check:marketplace
pnpm run check:arch
pnpm --filter '@omnioperator/ex-market-contracts...' run typecheck
pnpm --filter '@omnioperator/ex-market-core...' run build
pnpm --filter '@omnioperator/ex-market-sdk...' run build
pnpm exec vitest run tests/engineering/marketplace.test.ts tests/engineering/marketplace-sdk.test.ts
```

市场专项测试覆盖严格字段拒绝、外部隔离要求、清单与制品摘要分离、发布者命名空间、签名回调、审核回调、重复发布、默认已发布搜索、分页、下架、撤销、重启恢复、调用方副本隔离和安装计划权限核对。

### 未测范围与风险

- 未连接公共插件市场、真实发布者账号、支付系统或 CDN。
- 未在真实三平台安装包中执行第三方插件。
- 真实签名密钥、密钥轮换、远程审核和制品扫描仍由后续平台适配器提供。
- 当前注入存储端口是同步接口，产品持久化接入需要单独事务和崩溃恢复验证。

### 回退

关闭市场入口即可继续使用现有 EX01–EX08 和内置扩展。市场记录和审核证据保留，已安装扩展仍由原有受信宿主管理。
