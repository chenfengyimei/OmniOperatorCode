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

## O02 持久消息与恢复

基于 `4a93d4d`，同 O00 环境，见 [ADR-322](../decisions/README.md#adr-322-收件证明与投递轮次)。只影响 K11 私有实现。

- 修改前运行契约、安全、集成、恢复和平台用例，335 项通过、4 项跳过。P09 替身已拒绝未经消费的轮次，真实 K15 客户端的内存与 SQLite 测试均返回了成功。另在墙钟不动、单调时间前进 20 毫秒后，连续两次提交旧确认，第二次成功。将已投递一次且正在等待重投的消息上限降到一次，恢复后仍为 pending。四个新增断言分别复现。
- 修正后复核旧格式收件记录、两次重启、补发确认、已确认重复响应、两轮计时、发送撤权、恢复时额度先减后增，以及 OWA 与 ARCS 丢失发送响应和丢失确认的组合。SQLite 中只保留一条原始消费记录，首次时间未改。独立内核驱动以 Mock 执行一次、无残留关闭。
- 第一次扩展回归的 N17 源码检查按预期拒绝 K11 差异。增加逐行差异与历史指纹双重检查，原始补丁用 `git diff --full-index -U0 microkernel -- kernel/services/src/messaging.ts` 比对一致。未登记行、行号漂移、已登记内容被更换均有反例。
- `pnpm run check:protocols`、全工作区构建、根类型检查、格式、lint、依赖表通过。`pnpm exec vitest run tests/security tests/integration tests/resilience tests/contracts tests/platform tests/architecture tests/owa/communication.test.ts` 387 项通过、4 项跳过。真实隔离专用环境和其他平台未计入。P03、P04 和 P07 的组合仍需复核。

## O02 授权、派工和结算

基于 `0cc7297`，同 O00 环境，见 [ADR-323](../decisions/README.md#adr-323-原授权期限贯穿受理与排队)。按[微内核模块清单](../specifications/KERNEL_BASELINE.md#按模块核查)复验生产装配，契约、授权、恢复和平台按不同场景计数。

| 组件 | 本机证据与结果 |
| --- | --- |
| protocols、contracts、sdk | P01–P20 Schema、往返及语义测试，K15 绑定与声明、注入权限、未知版本和越权反例均通过。历史源码及公开声明单独核验。 |
| core、composition | K01–K06、K16 启动与关闭交错、观察订阅释放、重复受理、版本冲突、撤权、延迟探测、原审批与排队截止。新加 4 个组合场景，修复前 3 个失败。时钟不同步时旧审批误获同意，原授权到期在错误时点拒绝，同目标排队项实际执行两次而预期仅第一项执行。修正后原期限前 1 毫秒可执行一次，到界拒绝且无新派工。 |
| services、diagnostics | K07–K14 配置校验、审计故障、诊断脱敏、任务重试、消息确认、插件代次与并发卸载、占用及停止证明。未决写入保留原回执，迟到证据不导致重放。 |
| storage、platform | 内存和 SQLite 事务、重启高水位、身份和硬链接、并发锁、八处中断及双重启、协调账本跨数据库互斥。 |
| K16 与执行端 | macOS 有限原生执行实测 I13、I14，核实一次物理效果、撤权、取消、超时、租约、关闭、策略过期和数据库跨配置恢复。 |

`pnpm run test:integration` 48 项通过、4 项跳过。另跑 O02 的安全、集成、恢复、契约、平台、架构和 OWA 消息联合命令，391 项通过、4 项跳过，包含前述集成用例。独立 Mock 驱动执行一次、关闭无残留。协议、类型、格式、lint、架构及声明检查通过。四个跳过项是专用容器及其网关用例，仍列入 O03。未把 macOS 子集计作完整容器隔离或三端真机。

## O03 启动前拒绝与回收

基于 `ff4e5b5`，同 O00 环境，见 [ADR-324](../decisions/README.md#adr-324-启动前拒绝与停止证明)。按[固定矩阵](../legacy/AGENT_MATRIX.md)只读核对 12 个源码引用。采用按次隔离策略、受信启动请求和带代次的归属检查，不引入上游守护进程或扩大文件权限。

| 组件 | 复现与复验 |
| --- | --- |
| execution、sb-sdk、sb-core | 修复前两条 K16 写请求在 SQLite 已有未执行与停止证明时均误入 review。macOS 原生实测中，容量不足连续两次返回 LIMIT，同键查询复用结果。ready 后更改策略返回 STALE，恢复策略并重新批准后仅有一次运行和实际写入。 |
| sb-process、sb-resources、sb-recovery | 修复前六个创建异常测试失败，资源查询抛错时没有销毁动作。改后七例涵盖创建中到期、资源查询拒绝及异常、代次错配、销毁失败、审计失败和矛盾结果。前三例释放，其余保留占用。原生 SDK 实测已创建句柄在登记失败后记录 creating → stopping → destroyed，下次可以执行。另验过期、预算耗尽、进程中断与日记重放。 |
| sb-contracts、sb-policy、sb-workspace | SB01–12 校验及迁移表、能力缺失、策略收窄、路径别名、物理身份和输入变更反例通过。 |
| sb-network、sb-credentials、sb-providers | 本机临时 HTTPS 服务测试固定目标、重定向、响应上限、代用、过期、轮换、在途撤销和 SQLite 脱敏。macOS 有限原生测试覆盖实际进程、取消、受信构建和只读数据库服务。 |

`pnpm run test:integration` 50 通过、4 跳过。沙盒、恢复、架构、租约、安全和韧性联合测试 168 通过、3 跳过。`test:isolation` 10 通过、6 跳过。`sandbox:smoke` 一轮和 `sandbox:stability` 三轮均无残留。SB 与协议检查、41 组工程声明、架构、类型、格式、lint 通过。当前未配置独占 Linux 容器环境，相关进程树、受控联网、代用、续租和故障重启仍需在该环境复验。未使用个人容器引擎或外部服务。

## O04 模型拒绝与计量

基于 `268fdf0`，同 O00 环境，见 [ADR-325](../decisions/README.md#adr-325-供应商拒绝与重发)。对照[固定矩阵](../legacy/RUNTIME_MATRIX.md)中 N19 和 N23 的组装、用量与错误分流，保留完整流结束条件，不把供应商私有字段带入通用会话。

- 改前 `check:runtime`、`test:runtime` 208 项、9 会话离线冒烟通过。运行时集成通过 4 项，专用容器崩溃用例跳过。新增本机 HTTP 反例发现余额不足、额度与限流混合、未知错误码、空体、截断、超限、阻塞七种 429 均请求了两次。团队调度把无法识别的 429 加入重试集合。另一次 SDK 历史压缩在摘要被拒后仍发送了决策。
- 将供应商分类从传输与流解析中提取。修复后七种拒绝只请求一次，均结算为零，持久记录不含私有错误码。两次明确临时限流后第三次成功，仅计入成功用量。摘要遇到已耗尽重试或不可重发的限流时停止本轮，普通摘要生成失败仍可裁剪。主会话与团队原有禁用底层重试的配置保留。
- `check:runtime` 和 `test:runtime` 217 项通过，依赖与工作台中断恢复另 40 项通过。`node scripts/web-team.test.mjs` 覆盖同键重试、拒绝、取消、部分流、结算失败、团队并发与子代理。9 会话离线冒烟、架构、根类型、格式和 lint 通过。没有访问实网供应商。

## O04 与 O05 受管并发与 Main 响应

基于 `698a14b`，同 O00 环境，见 [ADR-326](../decisions/README.md#adr-326-main-响应与-worker-并发)。按[运行时矩阵 N29](../legacy/RUNTIME_MATRIX.md)和[协作矩阵 N36、N42](../legacy/OWA_MATRIX.md)核对启动归属、关闭与取消的区别。沿用原有分配、授权和账本，名额不承担目录互斥。

- 原有 OWA、ARCS、领域与受管用例 155 通过、1 跳过。五个新增用例全部复现。默认派出五人时三人停在 launch 核查，显式上限二人时仍提前占用其余三人的分配。只剩一个名额时 Main 咨询失败。自动审批轮询越过项目上限。先 drain 再 release 的已完成任务仍然占用工作目录。
- 改后默认五人同时进入，运行时上限二人时只预留两人，其余人依次完成。满载期间 Main 同键两次咨询只调用一次。项目并发一、运行时并发四时等待审批的任务让出名额，另一人结束后才继续决策，两次独立读取均只提交一次。第一版测试中第二人未使用声明的工具，验收拒绝后修正测试让双方都读取，保留原验收门禁。
- 另复现过期休眠句柄释放新一代同名任务的占用，改为核对同一次持有记录。未结算暂停不能释放目录。模拟时钟覆盖取消、排队超时、关闭、恢复顺序和名额回收。初版跨文件类型引用被架构检查发现环路，调整为单向装配，复查通过。
- `pnpm exec vitest run tests/runtime tests/owa tests/arcs tests/domains tests/architecture/dependencies.test.ts` 418 通过、2 跳过。包含 macOS 原生授权读写及撤权、256 次工具、协作与查询。RT、OW、第四阶段声明、依赖、根类型、格式与 lint 通过。三个独立冒烟及 `test:web-main` 通过。浏览器用本地模型和合成执行端验证五升六、审批响应丢失、实时咨询、Worker 续聊、子代理恢复、写回、撤销与总结。专用容器崩溃用例未测。

## O05 Main 中断与后续会话

基于 `743d41c`，同 O00 环境，见 [ADR-327](../decisions/README.md#adr-327-main-断电后的新请求)。检查原有 F06 只覆盖 OWA 账本，新增 RT 与项目两个 SQLite 日记的实际进程中断。

- 在临时子进程初次进入无工具模型时强制退出。修改前同键保留 REVIEW，但新键因旧分配仍占用逻辑工作区遭 CONFLICT。修改后连续启动两次，旧决策保留一次未知用量及一次恢复记录，重复旧键不再次调用。新问题两次查询共调用一次，项目总占用等于旧预留加新请求的 12 个 Token。
- 未发送决策的排队项丢弃旧输入，无新尝试。项目范围、已发送证据、分配号、工具能力、重试配置和输出契约不符时拒绝清理。OWA 与运行时相关回归 152 通过、1 专用容器跳过。运行时与第四阶段声明、架构、类型、格式、lint 和 OWA 离线冒烟通过。
- `test:web-modules` 在 Chromium 中用本地模型和合成客机复验同一 Super 的空目录开发与续改，三次保存、HTTP、DOM、SVG 的数值从 12 到 76，丢失响应、两处重启、原 Worker、跨批接续、逆序撤销和 Main 总结通过。跨小时使用模拟时钟。本次进程故障点在 OWA 适配层，未模拟主机物理断电或访问付费供应商。
