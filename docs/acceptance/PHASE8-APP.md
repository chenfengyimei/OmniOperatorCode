# 第八阶段 App 节点验收记录

本记录只保存已经完成的 App 子节点。它不替代第八阶段总验收，也不把离线合同测试标为桌面真机验收。

## P8-A1 · `app-host.v1` 与共享客户端基础

状态：已完成协议骨架与纯客户端基础，尚未开始 Electron 打包。

### 交付

- `protocols/src/app-host.ts` 定义版本化宿主能力、请求、响应、事件、错误和能力发现类型。
- `@omnioperator/protocols/app-host-v1` 提供边界校验，不授予项目执行、数据库或宿主密钥权限。
- `interfaces/workbench-client` 提供 Web 与桌面端共用的请求门面、宿主调用、事件游标和错误映射。
- 依赖表和架构检查登记 `workbench-client`，禁止从共享客户端绕过产品协议。

### 验证

```text
pnpm --filter @omnioperator/protocols run build
pnpm --filter @omnioperator/workbench-client run build
pnpm run check:arch
pnpm exec vitest run tests/unit/app-host.test.ts
```

结果：通过。验证环境为 macOS ARM64、Node.js 24.16.0、pnpm 11.25.0。

### 未测范围

- Electron 主进程、Preload、安装包和三平台原生能力尚未实现。
- 真实 Web/App 双端联动、断网恢复和签名更新尚未验收。

### 回退

回退到 App 阶段基线提交即可移除本节点，不改变既有 Web、Product、OWA、Runtime 或 Sandbox 状态机。

### A1 兼容性补验

在 3f7671c 上追加的兼容检查发现根入口变更。删除该导出，仅保留版本子入口，未修改兼容锁。收紧宿主动作、关联 ID、错误与事件序列校验，禁止请求读取剪贴板、传入本地路径或自动重发结果未知的操作。共享客户端通过注入生成 ID。

同一 macOS 环境重跑 `pnpm run check:protocols`（101 项）、`pnpm run check:arch` 和 `pnpm exec vitest run tests/unit/app-host.test.ts tests/architecture/dependencies.test.ts tests/contracts`（294 项）通过。
