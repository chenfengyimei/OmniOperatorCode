# 第八阶段 App 节点验收记录

本记录只保存已经完成的 App 子节点。它不替代第八阶段总验收，也不把离线合同测试标为桌面真机验收。

## P8-A1 · `app-host.v1` 与共享客户端基础

状态：已完成协议骨架、纯客户端基础和首个桌面版本发布准备。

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

### 历史未测范围

本节保留 A1 当时的阶段边界。Electron 主进程、Preload、安装包、双端联动和断网恢复已在 A2–A7 节完成对应验证。正式平台签名、公证和真机安装仍按 A7.1、A7.2 的范围单独保留。

### 回退

回退到 App 阶段基线提交即可移除本节点，不改变既有 Web、Product、OWA、Runtime 或 Sandbox 状态机。

### A1 兼容性补验

在 3f7671c 上追加的兼容检查发现根入口变更。删除该导出，仅保留版本子入口，未修改兼容锁。收紧宿主动作、关联 ID、错误与事件序列校验，禁止请求读取剪贴板、传入本地路径或自动重发结果未知的操作。共享客户端通过注入生成 ID。

同一 macOS 环境重跑 `pnpm run check:protocols`（101 项）、`pnpm run check:arch` 和 `pnpm exec vitest run tests/unit/app-host.test.ts tests/architecture/dependencies.test.ts tests/contracts`（294 项）通过。

## P8-A2 · 无终端网关生命周期

在 6f97be5 基础上，独立 Node 子进程沿用 launcher 的档案锁、目录身份证明、一次性入口和已有实例协议。只有父进程 IPC 能收到临时入口。退出只释放本进程持有的网关，保留独立守护进程和其他入口。撤回此节点时保留 CLI 和 Web 原流程。

在 macOS ARM64 临时档案上运行 `pnpm --filter @omnioperator/web-gateway run build`、`pnpm exec vitest run tests/web/window.test.ts`（11 项）、`pnpm run check:web` 和 `pnpm run check:docs`，均通过。最初的拒绝测试误用已有项目的子目录，改为独立项目后覆盖拒绝授信、确认期间目录替换、令牌二次使用和借用进程退出。未使用真实模型、个人目录或隔离引擎。

## P8-A3 · 共享客户端与 Web 通道

基于 2928b63，将版本协商、能力判定、项目绑定、临时读取重试、变更分页校验、路由和主要会话选择器移至 workbench-client。Web 只为这些方法提供签名传输、摘要和时钟。回退时将适配器和客户端一起回到前一提交，不改变 WB 版本。

macOS ARM64 上两个包的构建、`node scripts/web-build.mjs`、`pnpm run check:docs`、`pnpm run check:web`、宿主和客户端 7 项单测以及 `node scripts/web-patch-pages.test.mjs` 均通过，覆盖 16 MiB 以上差异和未知写入不重发。

## P8-A4 / P8-A5 · 共用 React 工作台与 Web 装配

基于 9983460，组件、主题、分屏和设置整体移入 workbench-ui，Web 入口只注入传输与宿主服务。迁移和 Web 切换原子提交，避免出现双实现。回退时一起恢复原目录与构建脚本。

macOS ARM64、Chromium 149.0.7827.55，构建 dca9e55d3ececf50ac44fdef0d6edce6973917fd9b2730208c2aa15e7a154805。两个 UI 包类型检查、`pnpm run check:docs`、`pnpm run check:web`、`pnpm run web:smoke`、`pnpm run test:web-arcs`、`pnpm run web:contrast` 通过。Web 与依赖边界测试首次 422/423，launcher 源码比编译结果新，重建网关后窗口组 11/11，新增浏览器依赖检查通过。`pnpm run web:keyboard` 最初在默认 Super 等待构建，改为用键盘明确选择 Chat 以匹配只读引用旅程，320 和 1400 宽度的中英文四组都通过。仅临时项目、回环模拟模型。

## P8-A6.1 · 桌面壳和原生交互

基于 d393902，见[桌面手册](../specifications/APP.md)。macOS ARM64 上 Electron 45.8.2 与 Chromium 共用 dbf32f3efd7d98c1dcd1664b1d3960d1b608e390a2d71528f5b566274dfb6457。`pnpm run app:smoke` 验证真实窗口选择默认 Super、发送讨论问题、Markdown 回复、系统菜单打开项目管理器、普通网页看到同一回复、窗口刷新仍只有一次本地模型请求。页面无法使用 Node 或读取剪贴板。两个桌面相关单测文件 42 项、`check:arch`、`check:docs`、`format:check`、`lint` 通过。回退可仅停用 Electron 入口，保留 Web 与档案。

## P8-A6.2 · 只读离线与重连

基于 fafcf2b。离线页复用工作台构建与 Markdown 组件，只允许读取受限缓存和诊断，不能连接项目或形成待发队列。撤权清理和网关停止分开。详见[范围和失效规则](../specifications/APP.md#连接中断)。回退时关闭缓存能力并清除离线副本，产品历史保持原样。

macOS ARM64、Electron 45.8.2，`pnpm run app:smoke` 曾复现正常停止时末次 401 误清历史，增加就绪后停止信号，并修正取消选择误发此信号。重跑时真实停止临时网关、读取历史、查看布局、重新配对并看到原会话，模型调用共一次。构建 6880de9be296f0994ccfc155ee1502fa2395e3d754de1944bb931c75502d52be。协议、架构、格式、静态分析与缓存、协议、窗口、表单 21 项短测通过。测试使用内存，不声称系统密钥库持久化已验。

## P8-A7.1 · 三端安装包与内置后台

基于 010117c，macOS ARM64、Node 24.16.0、pnpm 11.25.0、Electron 45.8.2、electron-builder 26.18.0。见 [ADR-313](../decisions/README.md#adr-313-桌面安装包与独立更新信任) 及[打包方式](../specifications/APP.md#打包与检查)。首次 DMG 在关闭 RunAsNode 后未能通过 fork 启动。以绝对路径启动已校验的独立 Node 后，直接启动和自动化均能创建网关。首轮 Windows、Linux 交叉打包工具报 -86，分别固定 NSIS 1.2.1 与 AppImage 1.0.3 工具集后成功。

三个 1.0.0 试包共享构建 6880de9be296f0994ccfc155ee1502fa2395e3d754de1944bb931c75502d52be，独立执行 `pnpm run app:verify` 通过。安装器 SHA-256 如下。

| 平台 | SHA-256 | 本轮覆盖 |
| --- | --- | --- |
| darwin-arm64 | 88173eb630e46367987df31dbb2e70e6ef14b66487d1f3d5c436e8f963dcaa55 | DMG 校验、只读挂载、codesign 深度临时签名检查、直接从镜像中打开真实窗口 |
| win32-x64 | f0cfd289f549d63a4f87375b160609f19734d33e12669534e4dfc036c2ac0919 | NSIS 交叉打包与清单校验 |
| linux-x64 | 387315beda43d3654e56d64b5e83b70e750ba90744d1235b5cb80e909c5f14e3 | AppImage 交叉打包与清单校验 |

`node scripts/app-smoke.mjs <可执行文件>` 先关闭测试守护进程并从 PATH 移除开发工具，重启后确认包内 Node 版本、独立守护进程和真实网关。Super 讨论、Markdown、项目菜单、浏览器共用会话、刷新与断开重连通过，回环模型请求共一次。`node --test scripts/app-candidate.test.mjs` 5 项及产品清单 34 项拒绝检查通过。未测试付费模型、隔离执行、正式签名公证或其他平台实际安装。回退到 A6 可停用候选打包和安装入口。

## P8-A7.2 · 更新、签名和回退

基于 fd40e8a。原生菜单使用[手动更新流程](../specifications/APP.md#检查更新与回退)。固定 HTTPS 目录和签名公钥，安装前同时复核新旧两份文件。更新记录独立于项目状态和权限。可移除更新源后重新签名构建，保留原有 Web 入口。

在 macOS ARM64 上执行桌面构建、lint、架构、文档、格式和 `node --test scripts/app-candidate.test.mjs scripts/app-updates.test.mjs`。14 项通过，含取消、重复、签名与平台不匹配、降级、篡改、分块、读断、错误大小、回退文件损坏、启动中断、恢复和目录替换。下载测试使用进程内测试响应和一次性密钥。开发版和打包版窗口冒烟通过，打包版额外核对原生检查更新菜单与未配置时的提示。未连接发行服务，未执行系统级版本替换。

## v1.0.0 · GitHub 首个桌面版本

2026-12-28。基于提交 `2dddd67e1b46221ab16b05808d30f46624712386` 打包并上传 GitHub Release `v1.0.0`。Release 包含 macOS Apple Silicon DMG、Windows x64 NSIS 安装器和 Linux x64 AppImage，以及 `SHA256SUMS.txt` 和每个平台的工件清单。

三份工件均通过 `scripts/app-verify.mjs` 的平台、版本、摘要和 Ed25519 清单校验，内置 Node `24.16.0`、Electron `45.8.2`，共享 Web 构建指纹为 `6880de9be296f0994ccfc155ee1502fa2395e3d754de1944bb931c75502d52be`。当前 Release 使用 `local-test` 清单签名，适合首个公开安装包和完整性核对，不等同于 Apple 公证、Windows Authenticode、Linux 发行签名或三平台真机安装验收。未使用付费模型，App smoke 使用本机回环模型。

### A7.2 后续补验 · 预算容量传递与双端完整旅程

2026-12-28。补验发现产品预算中心批准的 Worker 并发数只传到了产品层，`runTeam` 创建 OWA 项目时没有同时传递显式并发和项目容量，批准 6 个 Worker 时仍可能被 OWA 默认值 5 拒绝。修复为同时传递 `concurrency` 与 `capacity.workers`，并增加 6 Worker 和 6 Subagent 的峰值回归。

验证命令与结果如下。

```text
node scripts/web-team.test.mjs                                  通过
pnpm exec vitest run tests/owa/project.test.ts tests/owa/coordination.test.ts  10 项通过
pnpm run check:owa                                               通过
pnpm run check:arch                                              通过
node --experimental-test-module-mocks scripts/web-main-ui.test.mjs             通过
node --experimental-test-module-mocks scripts/web-main-ui.test.mjs --desktop   通过
pnpm run app:smoke                                               通过
```

浏览器和 Electron 旅程都覆盖预算提额、六个并行模块、主会话与 Worker 会话、工具链和变更回执、离线缓存、重连恢复、重启后复用历史及已有 Web 网关接续。`app:smoke` 使用本机回环模型，报告 `requests: 2`、`webFollowUp: true`、`borrowedGateway: true`。这些结果证明本机装配链路可运行，不代表付费模型、真实隔离、Windows/Linux 真机安装、正式签名或发行服务已经验收。

本轮静态检查 `biome lint`、`format:check`、`check:docs`、`check:arch`、`check:owa` 和 `git diff --check` 均通过。回退时同时移除产品层的容量传递和对应回归，保留原有 OWA 默认容量与历史记录。

## P8-A7.3 · 安装、首次启动与无终端流程修复

本节点修复了首个桌面版本的用户流程缺口。Windows NSIS 从一键安装改为标准向导，默认当前用户安装，同时允许选择其他磁盘和目录，完成页启动应用并创建桌面、开始菜单快捷方式。macOS DMG 明确放置应用程序文件夹入口。桌面开发启动和 App sidecar 均显式关闭 shell、隐藏控制台并保持子进程由 App 管理，用户不需要打开或保留终端窗口。

首次冷启动会在用户档案之外创建带固定标记的默认工作区，自动登记并授信后直接打开工作台。已有可信项目仍按历史顺序恢复，用户从工作台添加其他目录时继续使用系统选择器和明确授信。默认目录若被用户占用，不会自动信任其中的文件，而是选择隔离的默认目录名。默认工作区没有项目删除入口。

### 本地验证

```text
pnpm --filter @omnioperator/web-gateway run typecheck       通过
pnpm --filter @omnioperator/web-gateway run build           通过
pnpm --filter @omnioperator/app-shell run typecheck         通过
pnpm run app:smoke                                           通过（requests: 2，重连、离线、重启、借用网关均通过）
git diff --check                                            通过
临时 OMNICODE_HOME 冷启动 app-entry                       通过，收到 ready，无 choose/confirm，默认目录已创建并授信
```

本轮未在原生 Windows 安装器或另一台 macOS 设备上点击完整向导。交叉打包和正式签名、公证仍按 A7.1 的平台边界单独取证。新的安装器配置将在下一个候选包中生效，已发布的 v1.0.0 不被覆盖。

## P8-A4 / P8-A5 · 消息输入框焦点回归

基于 `ff8bb19`，macOS ARM64，Node.js 24.16.0、pnpm 11.25.0、Electron 45.8.2、Chromium 149.0.7827.55。共享工作台构建 `4ffdab3af045bdba6d34d830ba292cb511304a41cae6f229ad27106f2919a6e2`。保留启动自动聚焦，移除消息输入区的独立描边及对应的指针状态。焦点检查改为验证输入区实际获焦、中心可见、无内框及外框对比度。

- `pnpm run app:smoke` 在源码桌面窗口检查启动焦点，使用本机回环模型发送 Super 消息，浏览器续聊、断线重连和重启均通过。`pnpm run web:direct` 通过，核对新会话和回复后截图均只有外框。
- `pnpm run web:model`、`web:keyboard`、`web:keyboard --composition-keys`、`web:contrast`、`web:focus` 通过。中英文、320 和 1400 像素、明暗主题共八组外框聚焦对比度约为 6.09∶1 和 9.84∶1。另用构建后的 CSS 在 Chromium 合成表单上检查普通和强制颜色模式，消息框无内框，嵌套批注与按钮仍有焦点提示。
- `pnpm run web:build`、`check:web`、`web:smoke`、`test:web-arcs` 的浏览器协作用例及 `pnpm exec vitest run tests/web --maxWorkers=1`（19 个文件，387 项）通过。
- 初测发现键盘检查要求内框、分屏检查沿用旧标签顺序。已分别改为检查外框与按实际布局双向遍历。并行复测一度遇到临时目录空间不足和源码扫描等待超时，按顺序重跑桌面及键盘流程通过。未覆盖已发布安装包、其他原生平台或系统输入法。

## P8-A2 / P8-A6 · 不同构建同时启动

基于 `7b43e6d`，macOS ARM64、Node.js 24.16.0、pnpm 11.25.0、Electron 45.8.2。已运行的 Web 网关保留先前构建，App 请求复用时收到 `VERSION`，在创建窗口前退出。按 ADR-316 分开两个构建的回环连接。

- `pnpm run test:app-default`、`pnpm run web:startup` 和 `pnpm exec vitest run tests/web/window.test.ts --maxWorkers=1`（12 项）通过。覆盖首次启动、同版复用、损坏的构建记录、异版取消授信和原有 CLI 行为。
- `pnpm run app:smoke` 在源码与本地应用包中均通过。临时档案中由 Electron 发送 Super 消息，Chromium 续聊，本地回环模型共收到两次请求。另用修改页面标题并重新计算摘要的测试构建启动浏览器，确认 App 仍使用随包构建，可读回原对话，刷新和退出不改变共享登记与守护进程标识。退出后专用端口关闭，浏览器可刷新。
- 测试脚本初次等待子进程的 `close` 时未能结束，改用有超时的 `exit` 等待。架构检查发现测试目录跨层导入，已将临时浏览器入口移至桌面测试脚本目录。`pnpm run check:web` 复测通过。
- 磁盘空间有限，本地应用复用经检查的同版本 Electron 框架，重新装配 ASAR、内置产品与 Linux 环境包。产品清单 SHA-256 为 `6e828db0ce95972b5d24fd3635f5fa356a10d56d4f38c8e8f639aa7b9721ff3a`。已核对 Electron 开关、ASAR 摘要、产品清单和 `codesign --verify --deep --strict`。本地临时签名仅用于试用。
- 在原先的 Edge 页面保持连接时打开本地 App，确认主会话、Worker 会话、历史结果及两处消息输入区可见。两个进程分别监听不同回环端口，CLI 仍指向原网关。未在现有用户会话发送测试消息，未调用外部模型，未更改公开安装包。Windows、Linux 及不同后端协议版本的组合未测。

### P8-N04 工作台入口及项目总览

在 macOS arm64、Node 24.16.0、pnpm 11.25.0 和 Chromium 149.0.7827.55 下验证。工作台构建 `c953fed3b3d126ced802b836bd6b15f2598cb3ad24e02348199d1a79fa1c4e46`。使用临时档案和本地网关，未连接外部模型。

- `pnpm run web:board` 覆盖两个会话、503 项任务、1,000 条关联、320 至 2496 像素宽度、明暗主题和分屏。首屏仅取摘要。修复首次查询取到旧任务、活动任务误显空闲的问题。复测覆盖快捷访问保留搜索条件。候选交付使用模拟响应。
- `pnpm run web:direct` 覆盖连接管理、取消和断开窗口。嵌套的确认窗口收到 Escape 时保持设置开启。开发期间另跑过 `web:smoke`、`web:privacy`、共享界面类型检查、`check:web` 与 `lint`。未做其他平台原生联验。

### P8-N04 会话分组、跨会话调度及合并

2026-12-28 在 macOS arm64、Node 24.16.0、pnpm 11.25.0、Chromium 149.0.7827.55 和 Electron 45.8.2 下验证。WB 1.40，最终 Web 构建 `161be751b2f366c1b840a663f4ce95c3505531be7d2dbc3bff6a43547bc2c38b`。全部使用临时项目档案。

- `pnpm run check:protocols`、`pnpm run test:contracts` 的 253 项契约、`pnpm run check:web`、共享界面类型检查、格式和 lint 通过。先前新表单的两个控件漏设自动恢复选项，已补齐。磁盘不足和源码构建过期导致的两轮失败均在重新装配后复测。`pnpm exec vitest run tests/web --maxWorkers=1` 最终 20 个文件、395 项全部通过。
- 130 个会话跨页移动后无重复和遗漏，旧水位被拒绝。604 条合并历史逐页比对顺序和唯一性，覆盖嵌套合并、清空来源、不同授信、重复回执、活动任务拒绝和重启恢复。
- `pnpm run web:sessions` 通过真实网关验证折叠、拖动排序、跨组移动、来源、短期标记、回收、恢复、归档后未分组、合并、双向翻页和刷新。触控模拟首次发现浏览器接管纵向拖动，修复后长按与 Alt 加方向键均通过。合并后实际从输入框发送一次 Super 消息，本地回环模型只收到一次请求，且含两边的历史。刷新后仍能看到回复。
- `node scripts/web-main-ui.test.mjs` 和 `node scripts/web-team.test.mjs` 覆盖 Main 查询 Super 与 Worker、并发、队列、重启、短期复用边界和指名派工恢复。派工链路使用本地脚本模型和合成工程回执。另在开发过程中通过 `test:web-arcs` 的浏览器协作专项和 `node scripts/web-arcs-keys.mjs` 的中英文键盘操作。
- `pnpm run app:build` 后复用同版 Electron 框架，在独立目录重新装配 ASAR、产品和客机内容。产品清单 SHA-256 为 `6fac1924163768565a8f953ccfc6c3b614eb1ac272a03b12512dd1426685d0f9`。清单、ASAR、Electron 开关与 `codesign --verify --deep --strict` 均通过。对包内程序执行 `app:smoke` 和 `web:sessions --desktop`，桌面启动、浏览器续聊、重启、共享网关、不同构建、离线重连与桌面会话流程均通过。
- macOS 本地临时签名仅供测试。没有调用付费模型，未对用户档案、原生触屏设备、Windows 或 Linux 桌面做本轮联验，未更新公开安装包。

### P8-N04 会话层级显示复测

2026-12-29 在同一 macOS arm64 环境复测共享侧栏。构建 `1bbfbabe600bd4fd2fe93b0e9885ea3a3652c5d5033ffae18004f21161d46e8b`。顶层会话标题与项目文件夹图标左缘对齐，Worker 名称相对父标题缩进 38 像素。置顶、分叉和合并标记跟在标题后。仅调整展示，调度和授权不变。

新增的位置检查在旧界面复现错位。新版通过 Chromium 和本地签名 App 的 `web:sessions`，覆盖普通与合并会话。桌面跨组拖动首次超时，测试改为等待拖动标记及目标位置后松手，在装配目录与最终路径均复测通过。`web:sidebar`、`web:board`、`web:smoke`、`app:smoke`、`check:web`、类型、格式和 lint 检查通过。使用临时档案和本地模型，其他平台未实测。

## P8-N05 · 工作台视觉质感与窗口自适应

2026-12-29 在 macOS ARM64、Node.js 24.16.0、pnpm 11.25.0、Electron 45.8.2 和 Chromium 149.0.7827.55 下完成共享 Web/App 工作台的视觉与响应式专项。改动仍在 `workbench-ui` 单一实现中，Web 和 App 没有新增平行界面。

### 交付

- 新增 `pane-layout.ts`，按 `ResizeObserver` 的实际可用尺寸计算分屏。宽度不足时把无法容纳的垂直分屏转为上下排列，更窄时进入紧凑模式，仅展示当前 pane 并提供可滚动的分屏切换条。拉宽窗口后恢复原分屏树和保存比例。
- 分隔线拖动采用 `requestAnimationFrame` 预览，松手后才写入最终比例。窗口缩放不会在每个指针事件中触发持久化和完整会话重渲染。
- 短高度 pane 使用容器查询收缩欢迎区，依次缩小图标、标题和快捷入口并隐藏次要说明，避免输入框被欢迎区推出可视范围。空会话的历史跟随逻辑不会在缩放时把欢迎区滚出顶部。
- 普通按钮、导航项、状态标签、编辑器焦点和分隔线增加 120–180ms 的颜色、阴影和按下反馈。运行状态保留低频提示动画。几何布局不使用滞后动画，`prefers-reduced-motion` 仍会关闭全部过渡和动画。

### 验证

```text
pnpm --filter @omnioperator/workbench-ui run typecheck       通过
pnpm run lint                                                通过
pnpm run format:check                                        通过
pnpm run check:web                                           通过，含 Architecture OK
pnpm exec vitest run tests/web --maxWorkers=1                20 个文件，395 项通过
node dist/ui-probe.mjs after                                 通过，覆盖 460–1420px 宽度及短窗口
pnpm run app:build                                           通过，Web build 7dbfe112…
codesign --verify --deep --strict                             通过，独立 staging
pnpm run app:smoke <独立 App>                                通过，requests: 2，离线、重连、重启和借用网关通过
node scripts/web-sessions.mjs --desktop <独立 App>            通过，折叠、拖动、恢复、合并与刷新通过
```

独立 App 路径为 `dist/OmniOperatorCode-darwin-arm64-kj7X7d/mac-arm64/OmniOperatorCode.app`。验证使用临时档案和本地回环模型，没有调用付费模型或写入远端。

### 未测范围

本轮没有把 Chromium 缩放探针当作 Windows/Linux 原生窗口证据，也未在原生触屏设备或系统高对比度模式下联验。Windows/Linux 的原生窗口缩放、系统字体替换和触控分隔线仍需平台专项记录。

## P8-N06 · 工作台导航焦点外观

2026-12-29 针对工作台顶部视图导航的蓝色矩形焦点框完成专项修正。鼠标或触控点击工作台视图、协作和核查导航时会主动释放按钮焦点，避免选中标签出现重复矩形边框。键盘 Tab、Enter 和辅助技术路径仍保留全局可见焦点提示，当前页继续使用蓝色文字与底部指示线表达选中状态。

验证 `pnpm run web:build`、`pnpm run web:board`、`pnpm run check:web`、`pnpm exec vitest run tests/web/contrast.test.ts tests/web/board.test.ts --maxWorkers=1`、lint、共享 UI 类型检查和架构检查均通过。Web 构建为 `cd1d049685e81bfe2821e86b4522479a15109e38e56568bdb5b97ac044f10220`。包含本修复的独立 App 位于 `dist/OmniOperatorCode-darwin-arm64-ZI0DTn/mac-arm64/OmniOperatorCode.app`，App 冒烟和 Electron 会话回归通过。本节点只改变焦点呈现，不改变导航、会话或调度状态。

## v1.0.1 · OWA 结案竞态修复与小版本发行

2026-12-29。基于提交 `727771eb450a37b5625ec4eddecd35696a5b3807` 收口当前优化断点后制作小版本。此次版本包含 Worker 结算后释放异常的终态门禁、OWA 有序关闭等待在途协调 tick、对应回归和全链路验收记录。版本号只更新桌面发行来源 `interfaces/app/package.json`，没有修改协议版本、微内核版本或历史快照。

发行前验证在 macOS ARM64、Node.js 24.16.0、pnpm 11.25.0、Electron 45.8.2 上完成。

- `pnpm run verify` 通过，168 个测试文件、1,745 项通过、41 项按环境跳过。
- `pnpm run check:web`、`pnpm run web:smoke`、`pnpm run test:web-arcs`、`pnpm run test:web-main`、`pnpm run test:web-modules`、`pnpm run app:smoke` 和 `pnpm run app:journey --background` 通过。
- 三端安装器均使用同一 Web 构建、内置 Node 24.16.0 和 Electron 45.8.2。每份安装器、`candidate.json`、`candidate.pub` 和 `SHA256SUMS.txt` 均通过平台、版本、摘要和 Ed25519 清单校验。
- 本地构建使用 `local-test` 清单签名。该版本没有 Apple 公证、Windows Authenticode 或 Linux 发行签名，Windows/Linux 为交叉打包校验，未将其描述为原生真机安装验收。
- 未调用付费模型，离线和桌面旅程使用本机回环模型、临时项目和合成执行端。真实供应商、专用隔离、跨进程接管、整日持续运行和三平台原生安装仍按 O10-C 的未测范围单列。
