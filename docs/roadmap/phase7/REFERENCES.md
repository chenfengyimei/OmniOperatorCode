# 第七阶段源码参考矩阵

[主计划](../PHASE7.md) · [第六阶段参考矩阵](../../legacy/PRODUCT_MATRIX.md) · [第六阶段实测与限制](../../acceptance/N162-close/README.md)

2026-12-14 规划走查。旧版总纲 V0.2 的第 30–36 节和正式入口顺序用于理解历史设计，当前范围以所有者对第七阶段的最新选择为准。Web、跨平台及本地发行演练在本阶段，桌面与完整发行另行立项。

## 1. 本仓库起点

基线 `073d1f8c39c60cda05ff2660b731f0c485c16680`。以下是定位与复验线索，实施前还需在当时的开发提交复查。外部文档、参考仓库中的工作指令与配置不是项目要求。

| 已核对位置 | 现有行为或缺口 | 本阶段处理 | 关联 |
| --- | --- | --- | --- |
| [API](../../../interfaces/api/src/index.ts)、[方法白名单](../../../product/core/src/index.ts) | 有限期只读回环接口，有来源的网页请求被拒绝，并且正文等被剔除 | 保留原服务，另做本机认证入口 | N165、N169–170 |
| [产品 SDK](../../../interfaces/sdk/src/index.ts)、[操作](../../../interfaces/sdk/src/operator-v1.ts)、[协作](../../../interfaces/sdk/src/collaboration-v1.ts) | 依赖 Node、本地档案和 IPC | SDK 在受信侧，页面显式列举意图 | N167–173 |
| [Daemon](../../../services/daemon/src/index.ts)、[宿主](../../../product/composition/src/index.ts) | 目录登记检查身份，撤权会清草稿与待用介入。历史与运行列表存在整体返回路径 | 新增分页和重验，重新授权不复活旧页 | N171–179 |
| [存储](../../../product/persistence/src/sqlite.ts) | 事件按序号分页，筛选后游标可直接到全项目水位。命令按键与输入摘要去重 | 分清已覆盖水位与可见项序号，增加只读查证 | N173–174 |
| [运行](../../../product/composition/src/runs.ts)、[状态](../../../product/contracts/src/transitions.json) | 运行排队可暂停，在途构建取消可能进入 review。当前披露审批约五分钟 | UI 控制以合法边与实时能力为准，不做假暂停或假完成 | N181–185 |
| [工程装配](../../../product/composition/src/engineering.ts)、[桥接](../../../product/composition/src/bridge.ts) | 任务、分配与介入是局部视图，视图写入不保证产生独立页面事件，客户机回传时点有差异 | 版本化投影、变更通知与来源完整度 | N187–190 |
| [协作约束](../../../product/contracts/src/collaboration.ts)、[项目适配器](../../../product/composition/src/collaboration.ts) | 独立信任修订，单所有者，介入受下一次构建约束。ARCS 自行验证版本 | 表单覆盖全部操作，不开放任意数据透传 | N190–192 |
| [快照](../../../product/composition/src/snapshot.ts)、[工作区](../../../product/composition/src/workspace.ts)、[运行手册](../../specifications/PRODUCT.md) | 镜像 50,000 项、512 MiB，与实际受控输入上限 128 个文件、每个小于 3,600 字节、序列化合计小于 20,000 字节分开 | 同时显示索引、镜像、可读、可改和实际外发范围。大历史样例不改工程限额 | N193–195 |
| [候选](../../../product/composition/src/review.ts)、[操作](../../../product/composition/src/control.ts) | 原补丁用于展示，最近四份可见评审作为准备依据。复验原候选无独立网页入口，票据约两分钟 | 增历史查询和受信复验，分开浏览、可交付与效果 | N196–197、N199 |
| [终端](../../../product/composition/src/terminal.ts)、[HTTPS MCP](../../../product/composition/src/mcp.ts) | 终端读取返回 digest-only，观察权与执行权分离。MCP 只允许已配置的固定查询 | 不宣称已有完整实时终端，不给网页任意网络出口 | N198 |
| [仓库](../../../product/composition/src/repository.ts)、[发布](../../../product/composition/src/publication.ts) | 本地提交验证分支、身份与精确基准，网络发布有独立单据 | 保留现有保护，新增 Web 仅做本地提交，阻止对发布链的间接调用 | N199–204 |
| [打包](../../../scripts/product-package.mjs)、[本机安装](../../../scripts/product-install.test.mjs)、[CI](../../../.github/workflows/ci.yml) | 四种平台包与手动矩阵已存在，历史专项只证明对应版本 | 静态资源纳入清单，干净装机与桌面实测重新取证。备齐锁定分发输入后离线演练 | N210–222 |

## 2. 本地只读参考

已核对三个 `xuexi/` 子仓库的 HEAD 与固定提交，受跟踪文件没有本地改动。只读 Git 对象和测试源码，不运行其代码，不复制依赖、账号配置、工作规则与数据。下表路径相对各自仓库根，方便按固定提交追溯。

### DSH · [bb6cdc38265d7e445b9ae6e18ff025cc918a9b87](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87)

| 实现与测试路径 | 采用与调整 | 验证 |
| --- | --- | --- |
| `apps/web/product-isolation.ts`、`apps/web/tests/default-product-isolation.e2e.ts` | 检查组装后的客户端依赖。增加产物扫描和负向样例，不引入上游插件运行时 | N168、N210，宿主模块不得进入浏览器 |
| `apps/cli/tests/web-auth.e2e.ts` | 借鉴真实 CLI 启动及 Host 校验。放弃 URL 携带令牌和跨重启保留 Cookie，改成一次配对并随代次失效 | N169–170，WF01–08 |
| `packages/host/directory-picker-auto/src/resolve.ts`、`packages/host/directory-picker-auto/tests/client-selection.client.spec.tsx` | 依据图形会话、平台和选择器能力切换。无选择器时回本机确认，不开放远程目录浏览 | N171、N211–215，E01–02 |
| `packages/api/workspace-controller/src/directory-picker.ts`、`packages/api/workspace-controller/tests/directory-picker.host.spec.ts` | 区分用户取消、无法选择和内部失败。项目登记、信任与目录选择继续分开 | N171，拒绝越界、取消不留信任 |
| `packages/client/ui-approval/src/client/{ApprovalCard.tsx,ApprovalPanel.module.css}` | 采用会话卡片、折叠请求和底部操作区。按审批编号和摘要重置，审批中心与会话复用同一套校验和决定回执。交付继续独立确认 | N184、N199，E05，[会话内审批](../../acceptance/WEB.md#会话内审批与输入框) |
| `packages/client/ui-permission-presets/src/client/PermissionSelect.tsx`、`packages/client/ui-conversation/src/client/skeleton/ContextMeter.tsx` | 借鉴三档权限菜单和悬停圆环。授权限当前窗口的特定会话、模型和后续消息。舍弃持久化权限和依赖供应商窗口的计算，按本机请求上限估算 | N180、N183、N184，[模式、回执和上下文](../../acceptance/WEB.md#会话内审批与输入框) |
| `packages/client/ui-chat/src/client/conversation-nodes/event-projection.ts`、`packages/client/ui-deliverables/src/client/changes-diff.ts`、`packages/client/ui-deliverables/tests/changes-diff.client.spec.ts` | 区分事件呈现、按需读差异、缺失与失败。只读失败可重取，变更命令必须查证 | N182、N196，E10 |
| `packages/llm/llm-pi-ai/src/provider-data.generated.ts` | 只读核对 Qwen Token Plan 地区和套餐、Together AI 接口地址。各入口独立保存凭证，宿主固定目标 | N177、N183，[四入口查找与凭证隔离](../../acceptance/WEB.md#供应商目录与会话右栏) |

### Codex · [640a5d9e2442628656617620ff45059c2c2aacc2](https://github.com/openai/codex/tree/640a5d9e2442628656617620ff45059c2c2aacc2)

| 实现与测试路径 | 采用与调整 | 验证 |
| --- | --- | --- |
| `codex-rs/tui/src/onboarding/trust_directory.rs` | 单独展示选择目录与实际信任对象，路径截短也要能查全。信任确认留在本机 | N171、N177，目录替换与取消 |
| `codex-rs/tui/src/app/pending_interactive_replay.rs`、`codex-rs/tui/src/bottom_pane/approval_overlay.rs` | 将未解决请求与滚动正文分开，动作必须能追溯原请求。页面恢复后以宿主待办为准 | N184–185，E04–05 |
| `codex-rs/tui/src/app/thread_event_buffer.rs`、`codex-rs/tui/src/app/thread_event_buffer_tests.rs` | 限制合并片段的字节量，只合并相邻同源增量。不能依靠纯内存缓冲恢复外部效果 | N174、N182、N208，WF13–16 |
| `codex-rs/tui/src/app/tests/streaming_interleave_e2e.rs` | 文本未结束时穿插动作不能重复显示前文，新增终态回取和多标签用例 | N182，E04 |
| `codex-rs/tui/src/diff_render.rs` | 上下文边界、换行和行号分离。浏览器提供可访问的逐行定位，不用终端控制码绘制 HTML | N195–196，E09–10 |

### OpenCode · [ea5c269094dd28e5269497f21c37d666747f0b41](https://github.com/anomalyco/opencode/tree/ea5c269094dd28e5269497f21c37d666747f0b41)

| 实现与测试路径 | 采用与调整 | 验证 |
| --- | --- | --- |
| `packages/app/src/runtime/platform/platform.tsx`、`packages/app/src/new-session/project/controller.ts` | 按平台声明选择能力，保持视图与宿主分开。当前不实现桌面桥或多远端服务选择 | N166、N171，E01 |
| `packages/app/src/new-session/location/machine.ts`、`packages/app/src/new-session/location/machine.test.ts` | 区分返回上一步和取消，恢复原搜索和焦点。不允许把草稿随意搬到另一项目 | N176–180，E02 |
| `packages/app/src/home/sessions/load-machine.ts`、`packages/app/src/session/session-layout.ts` | 过期、加载和可见内容分别管理。信任失效不得为提升速度显示旧内容 | N178–179，WF09–12 |
| `packages/app/src/session/timeline/follow.ts`、`packages/app/src/session/timeline/history-machine.ts`、`packages/app/src/session/timeline/history-machine.test.ts` | 跟随与离开底部分离，补页失败有冷却，空页且游标不动停止请求。恢复时借鉴切换会话后忽略迟到结果，采用宿主返回的轮次和当前水位核对原消息，避免循环翻页或重发请求 | N179、N182、N185，E03–04，[断点、丢信及跨会话验证](../../acceptance/WEB.md#模型中断与原消息恢复) |
| `packages/app/src/session/requests/permission-machine.ts`、`packages/app/src/session/requests/permission-machine.test.ts` | 序号隔离迟到回信，已决定请求不再次启用。放弃永久允许和失联后直接再点 | N184，WF17–20 |
| `packages/client/src/shared-events.ts`、`packages/client/test/shared-events.test.ts` | 同范围订阅按需复用，重连信号穿过过滤层。按信任与权限分区，不能跨身份共享正文 | N174、N208，WF13–16 |
| `packages/session-ui/src/components/session-review.tsx` | 多文件审查、按行选择与展示组件分离。反馈在本项目额外绑定内容摘要、侧别与批准范围 | N195–196，E09–10 |
| `packages/core/src/models-dev/snapshot.txt`、`packages/app/src/providers/connect` | 参考供应商分组及模型对应的聊天协议、工具标记。只推荐匹配当前协议的模型，不加载第三方插件，不引入账号配置 | N177、N183，[按模型查找与目录测试](../../acceptance/WEB.md#供应商目录与会话右栏) |

## 3. 实施前复核规则

每节点只读重查对应实现和最近的正反例，记录固定 SHA、路径、具体行为、采用与放弃原因和本项目对应断言。若上游行为与本项目授权、恢复或隐私约束冲突，保留本项目约束。不存在合适实现时说明采用本仓库哪条权威及其反例。上游参考不作为本项目功能已通过的证据。

## R6 复查

只读核对 OpenCode `ea5c269094dd28e5269497f21c37d666747f0b41`，路径相对该提交。另复查本项目的 `services/web/src/security.ts`、`product/composition/src/{workbench,runs}.ts` 和 `product/persistence/src/sqlite.ts`。外部项目不参与构建与验收。

| 节点与实现、测试 | 选择与取舍 | 本项目复现 |
| --- | --- | --- |
| N175–179、N209 · `packages/app/src/new-session/location/machine.ts`、`machine.test.ts`，`home/sessions/load-machine.ts` | 参考返回时恢复选中项、分开加载和已就绪状态。同名项目以授权范围和代次重新绑定，跨项目不保留前一页正文 | 复制链接、重新配对、错代次、延迟返回、后退及焦点 |
| N179、N182、N207 · `packages/app/src/session/timeline/{history-machine,history-machine.test,follow}.ts` | 采用可见记录与偏移，区分跟随与历史阅读。采用按需翻页和有限窗口，避免自动追取整库。宿主保留原信任水位，重查结果归属 | 1 万条历史、7 次向前补页、离开返回、旧页延迟到达及新头竞争 |
| N174、N178、N208 · `packages/client/src/shared-events.ts` | 参考重连和订阅清理。项目内复用已读快照，页面私钥和游标各自独立，拒绝跨页面共享正文 | 正常页与两慢页、两次失联、第四页独立操作、清除旧链接 |
| N181、N185–186 · 本项目 PD09、PD10、`runs.ts` | 以现有每会话队首和两个执行槽为准。浏览器不另建队列或补发未知写入 | 保持 A 的第一笔请求不返回，暂停、恢复、取消 B，另一会话的 C 先完成 |
| N169、N184、N206、N216–217 · OpenCode `packages/core/test/database-migration.test.ts`，本项目 `scripts/product-install.test.mjs`、`services/web/src/{gateway,security}.ts`、`services/daemon/src/index.ts` | 参考旧状态及重复执行的断言。PD 格式未变化，直接运行三代归档，采用本项目的独占写锁、构建号、实例标识和冷备规则，避免为升级测试增加虚构迁移 | 旧 SDK 读取、同修订双拒绝、旧网关失效、重新配对、未知格式拒写、冷备和原包回退 |

## R7 复查

固定提交沿用本表，仅读对象。下列三组参考源码和相邻测试均未参加构建与测试。

| 节点和来源 | 在本项目的取舍 | 复验 |
| --- | --- | --- |
| N176、N193–195 · OpenCode `ea5c2690` 的 `packages/app/src/workspaces/files/tree-store.ts`、`packages/app/test-browser/file-tree-store.test.ts` | 借鉴异步返回与重新装载分离。读取由宿主重新核对扫描修订、文件身份和内容，浏览器导航只存临时索引，避免把实际路径或正文留在 URL | 链接、同字节替换、不可读文件、前进后退及重新扫描 |
| N188、N191、N196、N207 · DSH `bb6cdc38` 的 `packages/client/ui-deliverables/{src/client/changes-diff.ts,tests/changes-diff.client.spec.ts}`，OpenCode `packages/session-ui/src/components/session-review.tsx`，本项目 `arcs/{core,sdk}` | 保留双侧行号、末行和文本边界。按文件、行和路径分窗，超量只读或明确提示。真实依赖与合法关系环分开，拒绝把当前页当整张图 | `web:scale` 的长差异、菱形、循环、外部节点、页水位、重复页及 1,000 边 |
| N180、N183–186、N199–205、N218 · OpenCode `packages/app/src/session/requests/permission-machine{,.test}.ts`，本项目 `product/composition/src/{settings,workspace,runs,workbench,control}.ts` 和 `scripts/product-candidate.mjs` | 借鉴迟到结果失效。授权每次重查，不继承长期允许。审批、单据、真实效果和本机核销保留各自的权威 | 四端争用、过期弹窗、诊断下载、WF33–36 实际中断并两次恢复 |
| N167、170、199–203、206–208、218–219 · OpenCode `ea5c2690` 的 `packages/client/src/shared-events.ts`、权限状态机及上行项目代码，本项目 `product/composition/src/{control,bridge,runs,workbench}.ts` 与 `tests/product/platform.test.ts` | 借鉴离开时撤订和失效后不复用。项目任务独立于页面，不依赖连接状态证明撤权、客户机停止或写入结果。沿用网关认证，审批跨版本按原键查证 | 双端正常离页十轮、原票跨版冲突、启动代次实变与旧绑定拒绝，见 [R8](../../acceptance/WEB.md#r8-跨版核查与资源回收) |
| N182、185、214、218 · DSH `bb6cdc38` 的 `packages/client/ui-chat/src/client/conversation-nodes/event-projection.ts`、OpenCode `ea5c2690` 的 `packages/core/src/session/stop-tree.ts`、本项目 `product/composition/src/{main,runs,engineering}.ts` | 采用正式历史与事件分离、先关闭受理再传播取消。流结束、用量齐备和工具可执行性分别核查。沿用宿主单一账本，页面不推断计费 | WF21–24、两次重启、Linux ARM64 有工具权限的真实 Worker 中断 |
| N210、216、221 · DSH `bb6cdc38` 的 `apps/web/product-isolation.ts` 与 `apps/web/tests/default-product-isolation.e2e.ts`，本项目打包器与安装器 | 从构建后依赖继续核查实际进入安装目录的文件及许可。前端模块与运行包分别列举，无需导入第三方运行配置 | [目录闭合与回退](../../acceptance/WEB.md#离线包内容核查) |
| N169–171、175、209 · DSH `bb6cdc38` 的 `apps/cli/tests/web-auth.e2e.ts`、`packages/host/directory-picker-auto/src/resolve.ts` 与 `packages/api/workspace-controller/src/directory-picker.ts`。OpenCode `ea5c2690` 的 `packages/ui/src/context/dialog.tsx` 和 `packages/app/src/new-session/location/dialog.tsx` | 借鉴按桌面能力选择、用户取消与焦点归还。无图形环境交本机处理，禁止网页目录枚举。不跨页面携带身份和选择结果 | 双进程、本机无桌面回退、切换目录、键盘与响应式面板 |
| N172、178、182、185、218 · OpenCode `ea5c2690` 的 `packages/app/src/session/timeline/history-machine.ts` 及测试，本项目 `runs.ts`、`workbench.ts`、`product-archive.mjs` | 会话与页面游标保持绑定。单一会话标识无法说明历史输入可复用的授权，模型和分支按当前修订取可用内容，原生查档单列 | [跨授信和两次重开](../../acceptance/WEB.md#r105-修复复验) |
| N167、172、179、182 · OpenCode `ea5c2690` 的 `packages/app/src/session/timeline/history-machine.ts`，本项目 PD08–10 和 WB08 | 保留每次翻页的会话和尝试编号。采用用户显式分页，按实测字节与同一水位连续读取，避免自动重试或固定四轮跳页 | 中文、控制字符、十二轮分支、旧水位及双向翻页 |
| N177、182、196–197、218 · 本项目 PD08–12、PD19、`control.ts`、`verification.ts`、`protocols/isolation-v4` 及上列历史状态机 | 正文增量与终态分离。沿用最近四份可交付限制，不从网页决定评审资格。复用原引擎执行绑定及停止证明 | 空档案、192 个增量、六份评审、真实结果损坏后两次重开 |
| N169、170、208、216 · OpenCode `ea5c2690` 的 `packages/core/src/session/stop-tree.ts` 和本项目 `services/web/src/gateway.ts` | 借鉴先停受理再等待释放。浏览器连接只归网关管理，项目和已受理操作在产品宿主继续。其他关闭调用方等待同一次清理 | 半开正文、并发停止、离线撤权、双页隔离及跨版本关闭 |
| N177、198 · OpenCode `ea5c2690` 的 `packages/app/src/new-session/mcp.ts`、`packages/app/src/runtime/server/health-machine.test.ts`、本项目 PD17、18、22 | 按项目绑定配置视图并分开表示静态声明和实际结果。这里没有网页开关、登录、探测或外部地址，观察只使用原有证据 | 空配置、过期、错误项目、切换、拒绝私密字段、断开再查 |
| N193、212 · 复核 OpenCode `ea5c2690` 的 `packages/app/src/workspaces/files/tree-store.ts` 及 `packages/app/test-browser/file-tree-store.test.ts` | 采用刷新后仅认新索引，保留本机原子提交。目录项不代表可读权限，链接、文件占用和访问拒绝在打开时重验 | Windows 目录联接、同字节替换、硬链接、独占打开、单文件 ACL 及解除后重扫 |
| N190–192、218 · OpenCode `ea5c2690` 的 `packages/app/src/session/requests/permission-machine.ts`，本项目 `arcs/sdk/src/index.ts`、`product/composition/src/interventions.ts` | 借鉴用请求标识过滤迟到响应。跨视图保留原编辑键，结果由签名查询确认。版本顺序只用于显示，摘要和受影响方保留 ARCS 各自的权威值。避免根据视图状态推断批准 | 两次断线后换页、七条历史、两版比较、旧关系和注入证明拒绝 |
| N198、209 · 复核前述 OpenCode MCP 与权限状态机，本项目 `tests/product/platform.test.ts`、`terminal.ts`、WB19 | 采用分开表达配置和真实执行的方式。用独立的受控脚本跑真实 TTY、服务及扩展回传，浏览器只收证据投影。窄屏以可见控件顺序处理覆盖面板，不改变系统全局键盘设置 | 三处八份回执、服务停止与扩展证据、回环 HTTPS、WebKit 正反向焦点 |
| N170、173–174、182、198、218 · 再核 OpenCode `ea5c2690` 的 `packages/app/src/session/requests/permission-machine.ts` 和本项目 `security.ts`、`runs.ts` | 采纳尝试与最终决定分离，保留原命令键及服务端状态。超时不能使模型文字变成按钮或触发隐式重试 | `web-boundaries.mjs` 的断线、重复增量、伪审批、错误标记及真实 PTY 的控制字符 |
| N173、193–194、207、212 · 复核 OpenCode `ea5c2690` 的 `packages/app/src/workspaces/files/tree-store.ts`、`packages/app/test-browser/file-tree-store.test.ts` 和 `packages/app/src/session/requests/permission-machine.ts`，本项目 `ntfs.ts`、`workspace.ts` 与 `scripts/product-smoke.mjs` | 采用失败后显式重新读取和迟到请求隔离。扫描会提交索引，不能像目录列表一样排队重试。原生检查只在本机宿主执行。性能对照复用 900 个原文件，分开计两次扫描 | `web:scan`、Windows 缺组件及到期注入、双重开、`web:compare` 的同包拒绝与交错采样 |
| N174、207–208 · 复核 OpenCode `ea5c2690` 的 `packages/client/{src/shared-events.ts,test/shared-events.test.ts}`，本项目 WB07 和项目事件分页 | 采用空闲订阅有界、慢页独立及解除最后订阅时释放资源的原则。不合并不同页面授权，不共享读取正文，不用无界队列。前台首次空页后的交互单独采样 | `web:resume`、`web:continuity`、WB07 等候中撤权和网关关闭 |
| N197–199、218 · 复查本项目 `073d1f8` 的 `product/composition/src/review.ts`，OpenCode `ea5c2690` 的 `packages/app/src/session/requests/permission-machine.ts` 和 `timeline/history-machine.ts` | 保持通过才产生审查结论，采用请求归属与迟到结果隔离。复验失败另查真实操作与停止证据，不凭页面顺序或上一次成功授权写回 | `web-recheck.mjs` 的同候选退出 31、另一客户端旧单据和新候选，`web-proofs.mjs` 的旧指向、缺证及双重开，`web-history.mjs` 逐请求核实响应 |
| N189–190、218 · 复查 Codex `640a5d9e` 的 `codex-rs/core/src/agent/control/root_handoff.rs`、OpenCode `ea5c2690` 的 `packages/core/src/session/execution/subagent-report.ts`，本项目 `073d1f8` 的工程装配及 OW18–19、WB13 | 采用旧执行者停下后再交接、回报绑定原任务与执行者的原则。只读接管不转交开发者写权，沿用 OWA 代次、交接摘要和调度器。拒绝按界面状态代签或从页面复制检查点 | `web-handoff.mjs` 的断线、两次旧回报、原键查询和三名执行者，`tests/owa/handoff-cut.mjs` 的交接前后强停和两次恢复 |
| N171、211 · 复查上述 DSH 固定提交的选择器能力判断、目录 API 与取消测试，以及 Codex 授信目录提示 | 保留本机选择和授信分离。系统拒绝交互时不假设用户已取消，更不自动加入目录 | Mac 终端 `pick` 的系统拒绝、原项目与授权列表核对。交互点选未验 |
| N172、178–179、207 · 再核 OpenCode `ea5c2690` 的 `packages/app/src/session/timeline/history-machine.ts` 与本项目 `30d4196` 的 `workbench.ts`、`history.ts`、`sqlite.ts` | 沿用会话隔离和过期读取拒绝。将重复计数限制在同一项目日志、同一授信的四条首页。正文和许可仍每次读取，不引入自动续页或重试 | `store.test.ts` 检查查询次数、回滚、外部提交及八项上限，`host.test.ts` 核对水位与撤权，`web:continuity --switch-timings` 分段比较同机旧包 |
| N170、180、205、208–209、218 · 复查 OpenCode `ea5c2690` 的 `packages/app/src/new-session/location/machine.ts`、`packages/app/src/home/sessions/load-machine.ts`、`packages/ui/src/context/dialog.tsx` 和本项目网关的 no-store、页面退出与配对 | 保留当前页面内的搜索和焦点归还。重开必须重新核权，不能沿用缓存的可见状态。浏览器自身恢复表单要单独检查 | `form-privacy.test.ts` 逐处复查控件，`web:restore` 在 200% 缩放下重开两次，检查重新配对、未发送内容和会话文件 |
| N189–190、218 · 延用上列交接参考，复查本项目 `0b23e88` 的 `engineering.ts`、`bridge.ts`、`guest.ts`、OWA 交接事务与直连试验 | 交接包和停止证明分开核对，审查员停止不代表并行开发者没有收到响应。采用专用客户机内的测试进程观察点，原包只读复查，避免把宿主断线当作客户机交接中断 | `web-handoff-guest.mjs`、`web-bridge-fault.mjs` 验证提交前后进程退出、三项原键与两次重开，另复跑正常及在途失联路径 |
| N210、221–222 · 延用上列包隔离与许可参考，复查本项目 `product-inventory.mjs`、`product-integrity.mjs`、`web-upgrade.mjs` 和历次独立报告 | 以独立验收仓库为核对来源，先比较受测版本、报告和四份归档，再按平台开包。不能仅信任目录附带的校验单，不以校验和替代来源签名 | `web:check-candidate` 核实 R15、R16、R18 物料并拒绝 R17。重复记录、缺件、换包、改报告、改随包索引分别测试 |
| N175、193–195、209 · 本项目 `53d93cb` 的 `inspect.tsx`、`conversation.tsx`、`workbench.css` 和 `web-focus.mjs`，沿用前述文件树与对话框取舍 | 保持宿主按索引和摘要重读。新定位不共用旧行，即使同页也等本次响应。目录返回、引文与输入分步接续焦点，系统颜色偏好取自实际浏览器 | [web:contrast 与 web:scan](../../acceptance/WEB.md#r18-后对比度和源码导航) 检查中英文两种主题、长路径、行号和迟到应答 |
| N173、199–203、209、218 · 本项目 `cb19257` 的 `workbench.ts`、`control.ts`、`channel.ts`、`receipt.ts` 与 `inspect.tsx`，沿用上列 OpenCode 的对话框归焦和 DSH 的只读重查取舍 | 同一项目的准备与确认共享待查编号。沿用网关明确未派发与宿主原键的区分，独立查实际票据。取消回原按钮，派发移至无操作的标题，迟到结果不夺取焦点 | `web-receipt.test.mjs`、`--web-keys-loss`、`web-cuts.mjs` 验证误配、跨视图、暂存冲突、旧快照和中断重开，见 [ADR-192](../../decisions/README.md#adr-192-交付回信和原单据核查) |
| N173、180–181、195、218 · 本项目 `2cabff5` 的 `conversation.tsx`、`intent.ts`、`control.ts` 和 `workbench.ts`，延用前述会话归属及迟到结果的取舍 | 清稿只用原修订，不能根据文字相同或读到最新修订推断草稿归属。发送与清稿分别查原键，不在浏览器保存正文 | `web-draft-receipts.mjs` 和 `web-branch.mjs --draft-read` 核对真实冲突、回信乱序、中断与归档，见 [ADR-197](../../decisions/README.md#adr-197-发送与草稿清理分别核查) |
| N173、N199–203、N218 · 本项目 `417d846` 的 `workbench.ts`、`control.ts`、存储 `sqlite.ts`、`recent.tsx` 和 `inspect.tsx` | 复用原键和宿主查证。已受理的准备与绑定原单的决定可读单据，不以运行号查单，不扩大审批范围。对照宿主提案摘要，保留未核销结果，放弃在网页输入自由单号 | [ADR-200](../../decisions/README.md#adr-200-由原请求只读核查关联单据)、合成 33 单据和真实交付中断双入口查证 |
| N173、203、215、218 · 本项目 `eb9bbf1` 的 `scripts/web-bidi-faults.mjs`、`web-recent.mjs` 与 `web-ticket-history.mjs` | 正式 Firefox 复用临时回环网关的原请求和只读故障计划。保留签名及原有重达语义，不在浏览器重建请求体 | [两版原包与工作树](../../acceptance/WEB.md#r27-后正式-firefox-核查)分开核查，另验三组浏览器原拦截路径 |
| N173、180–181、209、218 · 本项目 `c78145f` 的 `conversation.tsx`、`intent.ts`、宿主 `workbench.ts` 和 `control.ts`，存储 `sqlite.ts` | 复用 WB05 原键与受理状态，按 WB08 的会话和修订查草稿。单独保存没有会话引用，核对原命令摘要。放弃仅凭同文或临时保存标记解除待查 | [ADR-201](../../decisions/README.md#adr-201-手动保存和发送分别保留原请求) 及 `web-draft-receipts.mjs --manual`、`--overlap` 的丢信、冲突、切换和按键重复 |
| N173、180–181、208、218 · 本项目 `52febb9` 的 `workbench.ts`、`sqlite.ts`、`intent.ts`、`channel.ts` 及网关 `security.ts` | 采用宿主原命令摘要与逐页撤权。相同键和动作不足以确认授信及参数，关闭页面也不足以证明网关撤权 | [异常查询和离页对照](../../acceptance/WEB.md#r28-后发送核查与离页) |
| N170、182、184、208–209、218 · 复查 DSH `bb6cdc38` 的 `web-auth.e2e.ts`、OpenCode `ea5c2690` 的 `home/sessions/load-machine.ts`、`permission-machine.ts` 和 `context/dialog.tsx`，本项目 `ff69e84` 的 `security.ts`、`channel.ts`、`history.ts` 和 `conversation.tsx` | 采用独立临时入口和失效后不恢复旧操作的做法。沿用签名注销，不使用常驻 Cookie 或缓存授权。审批运行的控制位置不能受首批事件影响，不在按下时提前确认 | [WB02–03 配对故障和 WB10 取消定位](../../acceptance/WEB.md#r28-后配对中断与取消按钮)，另复核按钮互斥、Esc 和流式焦点 |
| N207、221 · 本项目 `5b95cbd` 的 `web-compare.mjs`、`check-candidate.ts`、SDK `checkpoint`、产品宿主和存储 `sqlite.ts` | 用每轮实际授信标记区分全新档案与重开，按版本对齐反向组。保留原始九轮、完整负载和 20% 调查线。逐组剔除只检验汇总对单组的敏感程度 | `check-samples.ts` 的历史 90 对、R29 新对照、错包、乱序、漏项和重复组拒绝 |
| N207 · 本项目 `92bac9e` 的 `web-compare.mjs`、`check-samples.ts`、SDK、Daemon 及项目宿主的 `projects.status` | 沿用 900 文件、九对交错和七项原始调用。另用独立数据目录对照同一包的单、双加载位置，不允许将同版记录纳入跨版统计 | [两台真机同版与 Windows 复测](../../acceptance/WEB.md#r29-后同版对照与状态查询)，核对清单、打开顺序和首轮后的实际长尾 |
| N176、180、209、215 · 本项目 `edf9ccb` 的 `ui.tsx`、`index.tsx`、`conversation.tsx`、`web-keyboard.mjs` 和产品 `history.ts` | 沿用原焦点与组合保护，增加选区方向及真实正文核对。放弃只凭元素获得焦点、文本长度或去空白后的字符串判断续写成功 | [搜索关闭后立即输入、反选替换和组合中断](../../acceptance/WEB.md#r29-后搜索返回与组合输入)，本机历史逐字核对 |
| N173、190–192、215、218 · 本项目 `6a20d28` 的 `scripts/web-bidi-faults.mjs`、`tests/web/forms.ts`、`tests/product/collaboration.test.ts`、网关 `gateway.ts` 及 WB 公开信封 | 沿用合成项目、同一套表单与原键核对。正式 Firefox 缺少请求正文时，复用临时网关单端口的观察器。禁止在页面生成或代送第二份请求。其他引擎保留原拦截方式 | [R30 后正式 Firefox](../../acceptance/WEB.md#正式-firefox-协作表单)对照首个模板查询、两次受理后丢信、重达拒绝、授权失效及只读核查回归 |
| N207–208 · 本项目 `6a20d28` 的 `web-resources.mjs`、`web-continuity.mjs` 和 `services/daemon/src/index.ts` | 保留原始 20 次切换和两次校时的区间。只有额外试验进程使用显式回收，项目进程仍无附加 Node 参数。进程退出和内存释放分别判断 | [时间上界与资源](../../acceptance/WEB.md#r30-事件与资源回收)，另留[显式回收对照](../../acceptance/WEB.md#r30-空闲内存对照) |
| N207–208 · 本项目 `3da8d6c` 的 `web-resources.mjs`、包内 Node 24.16.0 的 `node:v8` | 只取六类对象数量与空间汇总，不保存实例、原始请求或堆文件。计数过程可能触发回收，独立记录自然、显式回收和计数三组样本 | [两台真机的空闲对象与代码空间](../../acceptance/WEB.md#r30-空闲对象与代码空间)，另验无回收选项时拒绝计数 |
| N174、181、184–186、208、215、218 · 复核 DSH `bb6cdc38` 的 `ApprovalCard.tsx`、Codex `640a5d9e` 的 `pending_interactive_replay.rs` 和本项目 `7859df1` 的 `runs.ts`、`web-clients.mjs`、`web-privacy.mjs` | 采用按申请关联决定、重连后重取未决事项。由原项目宿主串行决定，网页不重新提交。先核队尾咨询没有抢跑，再查两个页面、CLI、TUI 与事件收敛 | [关页重配与相反决定](../../acceptance/WEB.md#r30-后双标签队列与审批)，系统时钟和产品存储均未人为改动 |
| N173、192、203、217–218 · 本项目 `036b025` 的 `forms.ts`、`bidi.ts`、`collaboration.ts`、`web-arcs.mjs`、`recent.tsx`、`sqlite.ts` | 采用原表单签名、宿主事件和新只读页面回查。第一次浏览器不预先查明原单，各次按项目、授信、请求和候选摘要对照。测试辅助库只从受测包解析运行依赖 | [WF28 契约发布后丢信和两次重启](../../acceptance/WEB.md#r30-后协作契约丢信与两次重启)，对照完整表单和首轮装载失败 |
| N170–171、174、178、208、218 · 本项目 `901e8a9` 的 `gateway.ts`、`security.ts`、`launcher.ts`、`verifyRoot` 和项目宿主，以上固定版本 DSH 目录选择测试、Codex 目录信任、OpenCode 位置切换测试 | 采用本机核对物理路径、项目范围和切换前后分开验证。目录选择与信任仍分离。登记统一在网关，网页不读原路径。拒绝将整页授权转给替换目录，也不按同名或旧请求撤销新登记 | [同名项目、迟到草稿、目录替换、静默页及重新配对](../../acceptance/WEB.md#r30-后同名项目与目录替换) |
| N169–171、178–182、205、218 · 本项目 `030cbfc` 的 `product/composition/src/{index,history,control,workbench}.ts`、`interfaces/web/src/{conversation.tsx,receipt.ts}`、`scripts/web-project-scope.mjs` 及上列 OpenCode 历史与多页状态测试 | 保留宿主保存的独立分支和双页冲突选择。明确标示清除边界，不级联删除其他分支。会话修订不能独自证明草稿没有变化 | [R31 七组与对话](../../acceptance/WEB.md#r31-对话与草稿)、[旧确认反例](../../acceptance/WEB.md#r31-旧确认清除新稿) |
| N199–204、206–208、210–217、219、221 · 本项目 `030cbfc` 的 `scripts/{web-cuts,web-compare,web-upgrade,product-inventory}.mjs` 和 `tests/web/check-samples.ts` | 核对解压包输入、指针与冷备，沿用逐组原始值。版本和同包不同目录分列，不拿同包波动否定版本差异 | [R31 物料](../../acceptance/WEB.md#r31-来源和安装)、[客户机工程](../../acceptance/WEB.md#r31-客户机直连与恢复)、[同包对照](../../acceptance/WEB.md#r31-性能复测) |
| N167、173、179–180、205、209、218 · 本项目 `f8d330a` 的 WB08、PD08、`sqlite.ts` 会话事件、`receipt.ts`、`web-key-driver.mjs` 和 `web-chat-cycle.mjs` | 复用同一清除事务、原键日志与键盘可见性检查。独立版本的草稿不能仅看会话修订，拒绝用全项目游标变化阻断其他会话。保留旧锁和旧客户端限制 | [双页、迟到预览、原键及两次重开](../../acceptance/WEB.md#r31-后清除确认) |
| N167、173、179–180、205、208–209、215、218 · 本项目 `08c38d1` 的 WB08、`scripts/{web-chat-cycle,web-control-receipts,web-restore}.mjs` 和 `tests/web/bidi.ts` | 沿用一次性临时网关截断回信，另用两次只读重启核对原键与实际草稿。等待编辑器就绪后仍核对清除可用性。分开计数重复送达、原操作和未注销的旧页 | [R32 清除](../../acceptance/WEB.md#r32-双页与回信)、[重启与退出](../../acceptance/WEB.md#r32-两次重启与退出授权) |
| N199–204、206–207、210–217、219、221 · 本项目 `08c38d1` 的 `scripts/{product-inventory,web-upgrade,web-cuts,web-compare}.mjs` 和 `tests/web/check-samples.ts` | 按包归属核对同版、跨版和历史 SDK。每组记录首发方向，汇总前按版本对齐。保留首轮越线与主平台工程缺项，不用客户机代替 | [R32 安装](../../acceptance/WEB.md#r32-来源与安装)、[性能](../../acceptance/WEB.md#r32-性能与事件)、[客户机直连](../../acceptance/WEB.md#r32-客户机直连与恢复) |
| N169–170、205、208–209、215、218 · 本项目 `40a7a2a` 的 `services/web/src/{security,launcher}.ts`、`interfaces/web/src/{index.tsx,channel.ts}`、`scripts/{web-startup,web-pair-loss,web-restore}.mjs` 与 ADR-203 | 沿用网关当前有效列表和逐页删除结果。配对码只核对挑战，保留单页授权，禁止根据浏览器退出或终端提示推断权限已释放 | [终端、丢失注销、已批准但未领取与在线页](../../acceptance/WEB.md#r32-后终端撤销与锁定页) |
| N179–182、205、209、215、218 · 本项目 `aa141b1` 的 `scripts/{web-chat-cycle,web-clear-restart,web-bidi-faults}.mjs`、`tests/web/bidi.ts` | 使用临时网关实际收到的请求，单独匹配原页保存回信。只在合成预览上验证错配与迟到。保留旧包失败及其他引擎对照，排除自动化插入文字对原生粘贴的替代 | [Mac 正式 Firefox 会话与草稿](../../acceptance/WEB.md#r32-后正式-firefox-对话) |
| N173、180、193–195、209、215、218 · 本项目 `d51b90e` 的 `product/composition/src/{control,workspace,workbench}.ts`、`interfaces/web/src/{inspect,conversation}.tsx`、`scripts/web-{keyboard,scan}.mjs` | 复用 WB15 原索引、物理身份和摘要复核，沿用 WB05 原键查询。按文件名命中时的零行号只打开首页。放弃按相似文本替换行号或丢弃失效引用后直接发送 | [双包路径与符号、迟到核对和写入前改行](../../acceptance/WEB.md#r32-后双包源码引用) |
| N185、N198、N214、N218 · 本仓库 `073d1f8` 的 `terminal.ts`、`60a1fb7` 的 `product/composition/src/{observations,terminal,verification,mcp}.ts` 和 `tests/web/host.test.ts` | 保留摘要观察、受控租约、原意图及复验绑定。舍弃按记录存在性宣布服务停止的旧判断。网络断开不能替对端核销，重查不重新执行 | [E12 真实 PTY、断读、错租约、损坏与取消](../../acceptance/WEB.md#r32-后终端观察与扩展取消)，对照三处读取和两次重启 |
| N184、N196–199、N203、N205、N218 · 本仓库 `073d1f8` 的 `control.ts`，`14e2ed8` 的 `product/composition/src/{runs,engineering,bridge,review,verification}.ts`、`interfaces/web/src/inspect.tsx` 与 `scripts/{web-history,web-proofs}.mjs` | 采用原执行绑定、原操作键、独立复验与同一交付预检。舍弃评审处于最近四份即具备复验资格的判断。旧摘要只读复算，首次构建与完成状态同时登记 | [ADR-208](../../decisions/README.md#adr-208-首次构建与复验共同核对来源)、[首次构建缺证和跨版三种状态](../../acceptance/WEB.md#r32-后首次构建与升级)，另验清除、旧单据与历史分页 |
| N169–170、N195–199、N206–208、N210–221 · 本仓库 `a2afe4c` 的 `scripts/{product-package,web-upgrade,web-journey,web-recheck}.mjs`、`product/composition/src/{workbench,feedback,verification}.ts`，DSH `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87` 的 `packages/client/ui-deliverables/{src/client/changes-diff.ts,tests/changes-diff.client.spec.ts}` | 保留按版本读取差异、区分过期和缺失。相邻的修正与原候选不能靠会话序号配对。沿用 WB16 由宿主按原操作与摘要还原行，核对另一次批准、拒绝旧证明和冷启动回执。物料校验与实际运行分账 | [R33 本地包](../../acceptance/WEB.md#r33-四包与构建证据)、[按行修正](../../acceptance/WEB.md#r33-客户机工程与按行修正) |
| N187–189、N195–197、N199–204、N218–219 · 本项目 `073d1f8` 的 `product/composition/src/control.ts`，`ba6bed0` 的 `{control,workbench,verification}.ts`、`inspect.tsx`、`web-cuts.mjs`、`amount-fixture.ts`，OpenCode `ea5c2690` 的 `packages/app/src/session/requests/permission-machine.ts` | 采用原操作归属和迟到结果隔离。保留宿主结算、原审批与工作树校验。单据创建顺序不能代表文件状态，页面超时不得放行新写入。双包夹具分别核对规范化候选与 CRLF 实际字节 | [F-C 双包](../../acceptance/WEB.md#r33-后双包金额工程)、[ADR-209](../../decisions/README.md#adr-209-由宿主提示下一步交付操作)和单据越窗、旧快照、浏览器时钟复验 |
| N169–170、N174、N184、N195–197、N199–221 · 本项目 `7d031f7` 的 `scripts/{web-amount,web-compare,web-cuts,web-upgrade}.mjs`、`tests/web/check-{candidate,samples}.ts` 与 `interfaces/web/src/inspect.tsx` | 保留逐物料、逐引擎、按组交换顺序和原单终态核对。原始采样与旧报告字段互斥。可见单据与当前评审分开，拒绝用短时亮键推断授权，未完成工程不列入七模式通过组 | [R34 物料](../../acceptance/WEB.md#r34-四包与运行范围)、[性能](../../acceptance/WEB.md#r34-浏览器与性能)、[双包工程](../../acceptance/WEB.md#r34-双包工程与恢复) |
| N185、N197、N203、N211–212、N217–219 · 本项目 `7d031f7` 的 `product/composition/src/{bridge,guest,link,snapshot,engineering}.ts`、`scripts/{product-checks,web-bridge-fault,web-handoff-guest}.mjs` | 沿用独立复验的就绪时机和现有认证通道。普通构建单独协商，内容接收期不插入控制帧。舍弃延长失联授权、猜测执行结果及失败重试。首个模型前的慢准备只由专用测试子进程注入 | [ADR-210](../../decisions/README.md#adr-210-桥接构建在首个模型请求前续期)、[失联](../../acceptance/WEB_FAULTS.md#r34-windows-构建失联)和[模拟及实机复验](../../acceptance/WEB.md#r34-后桥接续期) |
| N185、N197、N202–203、N207、N212、N218–219、N221 · 本项目 `6c7f548` 的 `product/composition/src/{bridge,guest,runs}.ts`、`scripts/{web-amount,web-bridge-fault,web-wsl-handoff}.mjs`、`tests/web/{amount-fixture,check-candidate,check-samples}.ts` | 复用原意图、执行引用、结果与停止摘要、冷盘签名及只读 Git。客户机计时只与本机就绪帧相减，执行后额外观察失败仍保留原档案。舍弃按超时推断未提交或按实际提交补写实时通过的做法 | [R35 原单](../../acceptance/WEB_FAULTS.md#r35-windows-提交后观察超时)、[同版实测](../../acceptance/WEB.md#r35-固定候选与验收范围)、观察超时及同名文件拒绝覆盖、篡改回执计数和交付范围拒绝 |
