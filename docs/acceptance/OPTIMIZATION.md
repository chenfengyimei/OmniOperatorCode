# 全链路优化实测记录

[范围与续接](../roadmap/OPTIMIZATION.md) · [风险](../risks/REGISTER.md#r319-全链路优化复核)

## O00 快照与范围

2026-12-29，macOS ARM64，Node.js 24.16.0，pnpm 11.25.0。GitHub、Gitee 和本地 `snapshot/pre-optimize-81acf23` 均解析为 `81acf23ef787de20109848ec02fe8ec15c847158`。创建时两端的 `optimize`、`dev` 和 `main` 均指向此提交。复现时从标签新建本地工作树，保留当前工作目录。

- `pnpm run verify` 在基线通过，149 个测试文件通过、7 个跳过，1,498 项通过、41 项跳过。未把跳过项计入验收。
- `pnpm run test:web-modules` 通过。Chromium、网关和临时项目实跑，模型和客机为本地替身。同一 Super 从空目录开发、丢失提交响应、三次写回、复用 Worker 续改、HTTP/DOM/SVG 的值从 12 变成 76、恢复和拒绝冲突均通过。跨小时为模拟时钟。
- `pnpm run test:web-main` 在浏览器的分批执行场景超时。单独观测 WB 的 `overview` 和侧栏 DOM，第二个 Worker 被测试闩锁暂停时为 `running`，`attention` 为 null，解除后为 `completed`，标记清除。旧断言要求在解除前清空全部标记。原失败保留，修复及复验计入 O01。
- 原有 243 个 Markdown 中只有第八阶段计划没有其他 Markdown 入链。它仍在用，已从首页补链。本次未发现可直接归档的文件。未移动历史评审、验收、协议或快照。
- `pnpm run audit:scope` 和 JSON 清单纳入 82 个组件、81 个包、631 个源码及协议相关文件、163 份 JSON Schema 和 64 份锁或基线。13 个手写文件超过千行，另有 1 个千行生成文件。这里只统计范围，实际行为逐项验证。`pnpm run check:arch` 与 `pnpm run check:docs` 通过。
- 本轮没有调用付费模型、真实外部渠道、远程 CI 或三平台安装。完整 Super 的真实模型与真实隔离组合仍待独立取证。
- `pnpm run check:clean --fresh-store` 在标签提交的独立导出通过。两次完整检查均为 1,498 项通过、41 项跳过，正确拒绝类型错误、跨层 SQLite 导入和注入失败，锁文件不变。另在临时仓库验证清单能拒绝组件重复、遗漏、未知组件以及断开的 Markdown 链接。

## O08 工作台版本映射和网关拆分

基于 `d54eede`，同 O00 环境，工作台构建 `8cd947d2b6baaa72189ac22a18a846008713058e2101f23229861cc666b5bb2d`。见 [ADR-320](../decisions/README.md#adr-320-工作台版本与网关响应)。

- 重构前 `pnpm exec vitest run tests/web/contracts.test.ts tests/web/direct.test.ts tests/web/host.test.ts` 通过 244 项。拆出响应投影后 `gateway.ts` 从 1,247 行减至 695 行，网关版本判断只接受有登记的完整版本。
- `pnpm run generate` 后锁及生成类型无差异，`check:protocols`、`test:contracts` 253 项、`check:web` 和根类型检查通过。复核公开版本、畸形版号、未知版本、配对、重放拒绝和项目隔离。
- `pnpm run test:web` 首次执行时源码启动器检测到文件更新，输出“正在构建本机工作台”，超出测试等待时间。构建完成后保持原超时，`pnpm exec vitest run tests/web tests/unit/workbench-client.test.ts` 399 项全部通过。
- `web:smoke` 首轮点击筛选栏首个按钮导致原会话正文不可见。改为选择宿主已核对的会话 ID 后 Chromium 12 个检查点通过。`test:web-arcs` 浏览器 1 项通过，另外 4 项未选。没有运行正式平台包或实网模型。

## O01 会话目录、活动状态与复用

基于 `286ca34`，同 O00 环境。Chromium 149.0.7827.55 与 Electron 源码窗口使用本机工作台构建 `718ea326141fc3ff9a6607cf0d825aa78f1cabb94d3ad245f05baf3bb7fb1b42`，见 [ADR-321](../decisions/README.md#adr-321-按会话和派工标识显示执行状态)。

- O00 中分批回报的失败拆成三步复验。待批准时显示决策，第一位回报后只有第二位仍在执行，结束后两者均清除。分别对照总览、团队步骤和侧栏筛选，保留更早一页的待办。原先复用同一 Worker 时，来自旧 Super 的续聊还会覆盖当前任务地址。新增内存日志测试在修复前读到旧运行号，修复后进入新派工，失败结束后仍能找到旧续聊。还核对了旧授信、失效来源、评审、未分派、暂停和排队。
- `pnpm run generate`、`check:protocols`、`app:build`、`check:web`、`check:product-api`、根类型检查、格式和 lint 通过。WB 1.0–1.40 锁无改动。Web、客户端、存储和契约 665 项通过。修正复用优先级后复跑其中 262 项全部通过。128 行分页与旧客户端切换复验通过。
- `test:web-main`、`web:model`、`web:smoke` 12 个检查点通过，`test:web-arcs` 选中 1 项通过、其余 4 项未选。本地模型、合成执行端和临时项目验证了丢失响应、重启、双 Worker、分批与六路并发、插队、子代理中断续接、复验、写回和 Main 单次总结。
- `pnpm run app:journey` 前台复制用例超时。单独确认测试窗口未取得焦点，宿主按预期拒绝复制。保留正常用例，另以 `pnpm run app:journey --background` 在测试进程中模拟前后台焦点和剪贴板，拒绝与允许两种结果以及后续完整 Electron 旅程均通过。未触碰系统剪贴板或削弱正式窗口保护。真实前台焦点、实网模型、真实隔离和其他平台未在此节点取证。
