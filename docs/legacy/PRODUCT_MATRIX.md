# 产品入口参考矩阵

固定版本沿用[编程参考矩阵](CODING_MATRIX.md)。只读源码，其他仓库的运行配置、指令和依赖不进入产品。

| 来源与固定位置 | 采用方式和边界 | 复验场景 |
| --- | --- | --- |
| DSH bb6cdc38 · apps/cli/src/bin.ts、packages/bundle/headless/src/json-stream.ts | 流式事件和终态分离，输出受限，退出只断开客户端 | 后台任务、机器输出、断流 |
| DSH · packages/fs/tool-fs/src/patch/preflight.ts、packages/terminal/terminal-bash/src/session.ts | 预检和执行归属分离，禁止复用宿主 Shell | 并发改写、撤权 |
| DSH bb6cdc38 · packages/fs/fs-observation-policy/src/index.ts | 按主体和资源记录观察结果。项目重开后仍须核查物理身份和内容摘要，内存引用不能代替复核 | 同内容替换、过时扫描、分块不一致 |
| OpenCode ea5c2690 · packages/core/src/session/run-coordinator.ts | 按会话串行，不同会话并行。同一项目的工程工作另设单独名额，取消只针对原运行 | 同会话 FIFO、双会话独立、取消与重启 |
| Codex 640a5d9e · codex-rs/app-server-daemon/src/backend/pid_identity.rs、app-server/src/lib.rs | 实例争用使用独占锁和活连接，拒绝凭 PID 杀进程 | 多客户端竞启、失联 |
| Codex · codex-rs/tui/src/app/pending_interactive_replay.rs、thread_event_buffer.rs | 可恢复确认与持久游标，终端视图无状态决定权 | 重连和重复确认 |
| OpenCode ea5c2690 · packages/client/src/shared-events.ts、service-contender.ts、packages/server/src/event-feed.ts | 有界重放，安全重连，跨项目隔离 | 慢读、过期令牌 |
| OpenCode · packages/core/src/pty/ticket.ts、packages/process-daemon/src/ownership.rs | 票据限时且一次有效，输入权绑定代次 | 旧代次写入 |
| 旧工程 0bd67365 · agent/tests/v2/core/test_v2_event_stream.py、test_v2_delivery_faults.py | 按持久事实核查，断线不重做 | 已提交但确认丢失 |
| OpenCode ea5c2690 · packages/core/src/mcp/lifecycle.ts | 连接失效要显式呈现。未采用调用时隐式重连，已送出的工具查询必须保留未确认记录，按运行防重 | TLS 证书、服务声明、取消、重定向、重开 |
