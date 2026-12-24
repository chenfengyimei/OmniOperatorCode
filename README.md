# OmniOperatorCode

**第七阶段本地候选**　[启动工作台](docs/specifications/WEB.md) · [验收证据与未测项](docs/acceptance/WEB.md) ·　[本地 Web 工作台、跨平台与发行准备](docs/roadmap/PHASE7.md) · [交互规格](docs/roadmap/phase7/WORKBENCH.md) · [架构](docs/roadmap/phase7/ARCHITECTURE.md) · [操作与协议](docs/roadmap/phase7/CONTRACTS.md) · [平台矩阵](docs/roadmap/phase7/PLATFORMS.md) · [验收计划](docs/roadmap/phase7/ACCEPTANCE.md) · [源码参考](docs/roadmap/phase7/REFERENCES.md)

## 打开工作台

源码版按[工程规范](docs/development/ENGINEERING.md)装好依赖后，在仓库根目录运行 **`pnpm start`**。浏览器自动打开当前项目的新会话，直接输入需求即可。首次默认 Super，可从侧栏「工作台」查看总览。首次打开陌生目录时，在本机窗口核对路径，选择「信任并打开」。以后启动该项目可直接进入。

向 Main 描述需求，完成后在原会话查看结果。展开 Main 的派工可查看任务和接收人。点「查看 Worker 会话」可逐条展开读取、编辑、测试等[工具调用](docs/specifications/WEB.md#会话中的工具调用和-markdown)，也可以直接与 Worker 交流。点「查看变更」看完整代码差异。按 **Cmd/Ctrl + K** 搜索会话或页面。详见[使用工作台](docs/specifications/WEB.md#使用工作台)。

点左上角的项目名或首页的「工作目录」，打开[项目与工作目录](docs/specifications/WEB.md#切换和移除项目)。点「添加本机项目」后在系统窗口选择文件夹，确认后在当前页打开。也可以查看目录、切换项目、浏览源码或检查待审批事项。

| 界面 | 从源码运行 | 安装含此功能的版本后 |
| --- | --- | --- |
| 浏览器 | `pnpm start` 或 `pnpm run web` | `omnicode web` |
| 桌面窗口 | `pnpm run desktop` | `omnicode desktop` |
| 终端交互 | `pnpm run cli` | `omnicode` 或 `omnicode cli` |

保留首个启动终端。要在独立窗口打开其他项目，可以运行 `pnpm start --project "/项目目录"`。桌面入口优先使用浏览器的应用模式。系统确认窗口不可用时按终端提示核对目录。无法自动开窗时，在同机浏览器打开终端提供的一次性文件。

启动终端会显示本次的**工作台地址**。用启动器打开过的同一浏览器访问该地址，新开标签、刷新或关掉全部页面后重开都会自动连接。换浏览器或清除站点数据后，点「连接此浏览器」，在系统窗口核对地址、核对码和目录后允许即可。无需输入命令或核对码。重启后使用新地址。

短暂断线后工作台会自动重连。共享电脑上离开前可在「项目状态 → 连接管理」确认断开，停用关联的自动连接。已打开的其他窗口和正在执行的任务会保留。

每个直连窗口默认获得所选项目的 `work` 权限。新会话首次默认 Super 和请求批准。直连工作台的新开发任务确认一次后自动检查并保存到当前项目。完全权限下无需逐次确认。撤销和 Git 操作另行决定。只想了解源码时，可输入「只读分析 a.js、b.js 比较行为」。所选文件会发给当前模型。参见[核对执行范围](docs/specifications/WEB.md#发送前核对范围和只读分析)和[授权与撤销](docs/specifications/WEB.md#授权与撤销)。旧网关仍在运行时，在原终端输入 `stop` 后再启动。R35 及以前的安装包保留原流程。原生 Linux x64 桌面验收保留。

## 第一至第六阶段串行优化

[六份架构评审与实测结果](docs/reviews/README.md) · [按阶段查看目标和验收记录](docs/roadmap/PHASE1-6-OPTIMIZATION.md)。本轮工作在开发线上进行，六个永久技术快照保留原指向。

## 已归档阶段

**第六阶段本地开发预览已验收**　[最终复验与交付包清单](docs/acceptance/N162-close/README.md) · [真实模型及三端验收报告](docs/acceptance/N162-candidate/README.md) · [节点与进度](docs/roadmap/PHASE6.md) · [产品架构](docs/architecture/PRODUCT.md) · [参考取舍](docs/legacy/PRODUCT_MATRIX.md) · [PD 协议](docs/protocols/product/README.md) · [预览版操作手册](docs/specifications/PRODUCT.md) · [本地验收证据](docs/acceptance/PRODUCT.md)

本地运行可用 `pnpm run product:build` 和 `pnpm exec omnicode help`。自包含包在本机生成。真实隔离、外部模型和远端验收各自独立，默认检查仅用离线输入。

**前六阶段均已验收。** `microkernel` 保留 [Microkernel V1.0](docs/acceptance/N04.md)，`sandbox` 保留 [Independent Foundation Systems V1.0](docs/acceptance/N17.md)，`agent-runtime` 保留 [Agent Runtime V1.0](docs/acceptance/N32.md) 和一层 Worker，`owa` 保留 [OWA V1.0 与 ARCS V1.0](docs/acceptance/N64.md) 及两个领域治理包，`coding-pack` 保留[模型与编程能力系统 V1.0](docs/acceptance/N112.md)，`omnicode` 保留[产品组装与正式入口 V1.0 本地开发预览](docs/acceptance/PRODUCT.md#n162)。原 `createKernel` 保持模拟边界，实际隔离经[可信联调入口](docs/specifications/ISOLATED_RUNTIME.md)显式启用。

**[第二阶段归档](docs/roadmap/PHASE2.md)** · [第一阶段归档](docs/roadmap/PHASE1.md) · [N00 验收记录](docs/acceptance/N00.md) · [风险登记](docs/risks/REGISTER.md)

## 第五阶段 · 模型与编程能力系统

[第五阶段归档](docs/roadmap/PHASE5.md) · [工程架构](docs/architecture/ENGINEERING.md) · [编程参考矩阵](docs/legacy/CODING_MATRIX.md) · [装配和恢复手册](docs/specifications/CODING.md) · [场景复验](docs/acceptance/CODING_SCENARIOS.md) · [阶段验收记录](docs/acceptance/N112.md)

`pnpm run coding:smoke` 在本机完成一次内存候选修改、语义诊断和选测。`pnpm run test:engineering` 覆盖模型和工程契约。隔离联调只在受信 Linux 环境显式进行。

## Agent Runtime V1.0

[第三阶段归档](docs/roadmap/PHASE3.md) · [信任边界](docs/architecture/RUNTIME.md) · [固定参考](docs/legacy/RUNTIME_MATRIX.md) · [RT 协议](docs/protocols/runtime/README.md) · [独立运行手册](docs/specifications/AGENT_RUNTIME.md) · [公开接口](docs/specifications/RUNTIME_API.md) · [技术验收报告](docs/acceptance/N32.md)

## N05 独立基础系统架构

[第二阶段研发与验收计划](docs/roadmap/PHASE2.md) 按节点列出独立交付与验收条件。[N05 复核记录](docs/acceptance/N05.md) 区分设计检查与运行时证据。

| 要核对的内容 | 依据 |
| --- | --- |
| 请求从受理、执行到清理如何衔接 | [总体架构和时序](docs/architecture/EXECUTION.md) |
| 谁持有授权、工作区、进程和执行证据 | [Sandbox 职责与协议归属](docs/specifications/SANDBOX.md) |
| 哪些情况必须停止、拒绝或进入核查 | [执行隔离与威胁模型](docs/architecture/ISOLATION.md) |
| 包可以导入哪些公开端口 | [系统分层与依赖规则](docs/architecture/DEPENDENCIES.md) |
| 各平台具备哪些已实测能力 | [跨平台隔离能力矩阵](docs/architecture/PROVIDERS.md) |
| 借鉴哪些上游机制，如何复验 | [成熟 Agent 项目参考矩阵](docs/legacy/AGENT_MATRIX.md) |
| 如何保护微内核基线并评审后续接入 | [兼容性与冻结规范](docs/specifications/KERNEL_COMPATIBILITY.md) |

## 独立沙盒协议

[SB01–SB12 规格与示例](docs/protocols/sandbox/README.md) · [N06 技术验收](docs/acceptance/N06.md)。`pnpm run check:sandbox` 检查生成物及独立兼容锁，`pnpm run test:sandbox` 单独构建公共协议与沙盒契约并运行测试。Mock 没有任何真实隔离能力。

## 独立 Sandbox

查看[接口清单](docs/specifications/FOUNDATION_API.md)，从[可信装配与 SDK 手册](docs/specifications/SANDBOX_RUNTIME.md)开始。Linux ARM64 的[本地容器](docs/development/CONTAINER.md)用于完整候选验证，macOS 原生实验限受信固定系统程序。普通回归会列出未运行的真实试验，`pnpm run test:isolation` 和 `pnpm run sandbox:smoke` 缺合格后端时拒绝。开发时优先运行相关单元测试，必要时用 `pnpm run sandbox:stability` 连跑三轮。长稳留到[正式上线验证](docs/development/SANDBOX_BASELINE.md)。

## 本地验证

使用 Node.js 24.16.0 和 pnpm 11.25.0，在仓库根目录运行。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run verify
```

日常验证在本地完成。需要三平台联验时，先检查目标提交的运行记录，再到 [GitHub Actions](https://github.com/chenfengyimei/OmniOperatorCode/actions/workflows/ci.yml) 手动启动。推送和拉取请求不会触发 CI。

查看 [开发与测试规范](docs/development/ENGINEERING.md)、[工具链与升级记录](docs/development/TOOLCHAIN.md) 和 [N02 验收证据](docs/acceptance/N02.md)。

[微内核接口与可扩展性复核](docs/specifications/KERNEL_BASELINE.md) 说明稳定接口、三份上游参考和验证结果。新增能力可参考[独立接入用例](tests/integration/extension.test.ts)。

## N04 独立运行

安装工作区后执行 `pnpm run kernel:smoke`。驱动通过 SDK 绑定测试主体、授予精确权限并执行一次模拟计数，核对回执和关闭残留。真实隔离请求保持拒绝。

[运行手册](docs/specifications/RUNTIME.md) 给出装配参数、调用边界和恢复操作。[N04 验收记录](docs/acceptance/N04.md) 包含本机及三平台 CI 的内存、SQLite、强制退出和固定负载结果。当前结论见节点表。

## N03 可执行协议

从 [协议实现与样例](docs/protocols/IMPLEMENTATION.md) 查阅 P01–P20 的 Schema、进程内端口、校验规则和复用方式。工作区包 `@omnioperator/protocols` 独立于上层实现，`@omnioperator/testing` 只提供测试数据、替身和契约。证据和未测范围见 [N03 复核记录](docs/acceptance/N03.md)。

```sh
pnpm run check:protocols
pnpm run test:contracts
```

## N01 基础协议

从 [20 份协议规格](docs/protocols/README.md) 开始，或直接查看 [受控请求的示例、故障切点与状态路径](docs/protocols/SCENARIOS.md)。[N01 复核记录](docs/acceptance/N01.md) 区分已执行的静态检查与后续运行时验收。

## 阅读顺序

| 需要回答的问题 | 权威文档 |
| --- | --- |
| 一次调用怎样经过内核，故障时谁负责恢复？ | [总体基础架构规格书](docs/architecture/FOUNDATION.md) |
| K01 到 K16 各自可以改变哪些事实？ | [微内核职责与边界](docs/specifications/MICROKERNEL.md) |
| 新组件放在哪一层，能引用哪些实现？ | [系统分层与依赖规则](docs/architecture/DEPENDENCIES.md) |
| 谁能授权，何时需要拒绝或挂起？ | [基础安全模型](docs/architecture/SECURITY.md) |
| P01 到 P20 如何分工和演进？ | [协议设计与版本规范](docs/protocols/GOVERNANCE.md) |
| 哪些决定来自项目所有者，哪些还在评审？ | [架构决策登记表](docs/decisions/README.md) |
| 哪些旧版经验值得保留，如何复验？ | [旧项目核心机制参考矩阵](docs/legacy/CORE_MATRIX.md) |
| 第一阶段各节点的验收条件是什么？ | [第一阶段研发与验收计划](docs/roadmap/PHASE1.md) |

## 复核架构资料

在仓库根目录用 Node.js 运行，脚本只读取文档和本地 Git 对象，无需安装项目依赖。

```sh
node scripts/check-n00.mjs
node scripts/check-n01.mjs
node scripts/check-n05.mjs
```

有旧工程副本时可额外核验固定提交中的代码与测试位置。

```sh
node scripts/check-n00.mjs --legacy ../OmniOperator
```

本地已有三份固定参考副本时，可用 `node scripts/check-n05.mjs --references xuexi` 只读核对引用。上述检查仅验证设计资料。协议实现、运行时和三平台测试的实际结果按节点单独记录。参与开发前请读 [AGENTS.md](AGENTS.md)。

`pnpm run test:isolation` 在支持的平台运行[真实候选的固定负载](docs/development/SANDBOX_BASELINE.md)。缺少合格后端时该命令失败。[平台矩阵](docs/architecture/PROVIDERS.md)列出实测范围和未验证项。

## 第四阶段 · OWA V1.0 与 ARCS V1.0

[第四阶段归档](docs/roadmap/PHASE4.md) · [OWA 架构](docs/architecture/OWA.md) · [ARCS](docs/architecture/ARCS.md) · [兼容评审](docs/specifications/MANAGED_RUNTIME.md) · [参考矩阵](docs/legacy/OWA_MATRIX.md)

[OW 协议](docs/protocols/owa/README.md) · [AR 协议](docs/protocols/arcs/README.md) · [公开接口](docs/specifications/OWA_API.md) · [运行与恢复](docs/specifications/OWA_RUNTIME.md) · [N64 技术报告](docs/acceptance/N64.md)

冻结安装后，`pnpm run arcs:smoke` 独立验证协作关系，`pnpm run owa:smoke` 离线运行 Main 和两名 Worker，`pnpm run owa:baseline` 复现开发短测。默认验证不调用外部模型。真实隔离和外部模型分别留证。
