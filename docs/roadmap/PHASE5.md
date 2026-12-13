# 第五阶段 · 模型与编程能力系统 V1.0

2026-12-13 · 从 [N64](../acceptance/N64.md) 的归档提交 be8b21b 启动。[总体架构](../architecture/ENGINEERING.md) · [参考矩阵](../legacy/CODING_MATRIX.md) · [决策](../decisions/README.md) · [风险](../risks/REGISTER.md)。

**2026-12-13，项目所有者确认第五阶段通过。** N65–N112 的实现、技术证据与[确认记录](../acceptance/N112.md)归档至双仓永久快照 `coding-pack`。前四个快照保持原指向。

按节点独立实施留证，整阶段统一确认。此表是唯一进度来源。每项登记受测提交或内容摘要、复现入口、结果、历史失败和未覆盖范围。技术通过不能代替所有者确认。

| 节点 | 前置 | 验收对象 | 进度 | 证据 |
| --- | --- | --- | --- | --- |
| N65 | N64 | 架构、信任边界与兼容性 | 设计通过 | [N65](../acceptance/N65.md) |
| N66 | N65 | MD 模型协议 | 技术通过 | [N66](../acceptance/N66.md) |
| N67 | N66 | EX / CP 扩展及编程协议 | 技术通过 | [N67](../acceptance/N67.md) |
| N68 | N67 | P15、SB、RT、OW 可信入口评审 | 评审通过 | [N68](../acceptance/N68.md) |
| N69 | N68 | 扩展包注册与生命周期 | 技术通过 | [N69](../acceptance/N69.md) |
| N70 | N69 | 任务范围及审批 | 场景通过 | [N70](../acceptance/N70.md) |
| N71 | N70 | 模型目录及凭证 | 技术通过 | [N71](../acceptance/N71.md) |
| N72 | N71 | Chat、Go、本地兼容端点 | 技术通过 | [N72](../acceptance/N72.md) |
| N73 | N72 | Responses | 技术通过 | [N73](../acceptance/N73.md) |
| N74 | N73 | Anthropic Messages | 技术通过 | [N74](../acceptance/N74.md) |
| N75 | N74 | 路由、隐私及计费 | 场景通过 | [N75](../acceptance/N75.md) |
| N76 | N75 | Runtime 模型联调 | 场景通过 | [N76](../acceptance/N76.md) |
| N77 | N76 | P15 V3 描述匹配 | 技术通过 | [N77](../acceptance/N77.md) |
| N78 | N77 | Linux 开发容器 | 场景通过 | [N78](../acceptance/N78.md) |
| N79 | N78 | macOS 开发桥 | 场景通过 | [N79](../acceptance/N79.md) |
| N80 | N79 | RT 工具 V2 与结果投影 | 场景通过 | [N80](../acceptance/N80.md) |
| N81 | N80 | 命令、后台作业与续租 | 场景通过 | [N81](../acceptance/N81.md) |
| N82 | N81 | 工程网络及密钥代用 | 场景通过 | [N82](../acceptance/N82.md) |
| N83 | N82 | 仓库与独立工作区 | 场景通过 | [N83](../acceptance/N83.md) |
| N84 | N83 | 文件观察与冲突 | 场景通过 | [N84](../acceptance/N84.md) |
| N85 | N84 | 文件、文本和仓库索引 | 场景通过 | [N85](../acceptance/N85.md) |
| N86 | N85 | 多文件补丁与恢复 | 场景通过 | [N86](../acceptance/N86.md) |
| N87 | N86 | 工具链与锁定依赖 | 场景通过 | [N87](../acceptance/N87.md) |
| N88 | N87 | 真实单 Worker 读改测 | 场景通过 | [N88](../acceptance/N88.md) |
| N89 | N88 | 工程规范和项目记忆 | 场景通过 | [N89](../acceptance/N89.md) |
| N90 | N89 | 语法树和符号目录 | 场景通过 | [N90](../acceptance/N90.md) |
| N91 | N90 | 受控语言服务 | 场景通过 | [N91](../acceptance/N91.md) |
| N92 | N91 | 本地技能 | 场景通过 | [N92](../acceptance/N92.md) |
| N93 | N92 | 隔离及远端 MCP | 场景通过 | [N93](../acceptance/N93.md) |
| N94 | N93 | Coding Pack 装配 | 场景通过 | [N94](../acceptance/N94.md) |
| N95 | N94 | GitAgent 领域治理 | 场景通过 | [N95](../acceptance/N95.md) |
| N96 | N95 | 任务分支及提交 | 场景通过 | [N96](../acceptance/N96.md) |
| N97 | N96 | 候选集成与冲突 | 场景通过 | [N97](../acceptance/N97.md) |
| N98 | N97 | 目标引用与归档 | 场景通过 | [N98](../acceptance/N98.md) |
| N99 | N98 | 双远端发布核查 | 场景通过 | [N99](../acceptance/N99.md) |
| N100 | N99 | Git 故障恢复 | 场景通过 | [N100](../acceptance/N100.md) |
| N101 | N100 | TestAgent 与测试发现 | 场景通过 | [N101](../acceptance/N101.md) |
| N102 | N101 | 影响分析及计划 | 场景通过 | [N102](../acceptance/N102.md) |
| N103 | N102 | 执行、失败与复验 | 场景通过 | [N103](../acceptance/N103.md) |
| N104 | N103 | 证据复用与失效 | 场景通过 | [N104](../acceptance/N104.md) |
| N105 | N104 | 审查、契约与返工 | 场景通过 | [N105](../acceptance/N105.md) |
| N106 | N105 | 工程 SDK 与宿主 | 场景通过 | [N106](../acceptance/N106.md) |
| N107 | N106 | 独立候选及三平台联验 | 候选通过 | [N107](../acceptance/N107.md) |
| N108 | N107 | 真实多语言工程闭环 | 场景通过 | [N108](../acceptance/N108.md) |
| N109 | N108 | 30 项故障注入 | 场景通过 | [N109](../acceptance/N109.md) |
| N110 | N109 | 限额模型真实联调 | 实测通过 | [N110](../acceptance/N110.md) |
| N111 | N110 | 性能与架构对照 | 短测通过 | [N111](../acceptance/N111.md) |
| N112 | N111 | 阶段总验收 | 所有者已确认 | [N112](../acceptance/N112.md) |

## 归档基线

[N112 技术验收](../acceptance/N112.md) 已通过。N65–N112 共 48 个节点均有独立记录。提交 [9074015](https://github.com/chenfengyimei/OmniOperatorCode/commit/9074015c025a20390d72d87b9d043838316e952b) 的[一次手动联验](https://github.com/chenfengyimei/OmniOperatorCode/actions/runs/49079313163)覆盖三个平台，均通过。本机 verify 通过 714 项，条件跳过 31 项。专用 Linux 工程隔离套件通过 157 项。另见[真实模型复验](../acceptance/N110.md)、[运行手册](../specifications/CODING.md)、[场景与故障记录](../acceptance/CODING_SCENARIOS.md)及[短测](../acceptance/CODING_BASELINE.md)。归档沿用受测版本的验证结果，未重复触发 CI。

## 验收路径

N70 完成可执行协议、包治理与授权边界。N76 三协议独立接入。N82 两种宿主真实执行和撤权。N88 本地模型驱动 Worker 读改测。N94 多语言、Skills 和 MCP。N100 在临时仓库完成双远端治理。N106 通过工程 SDK 联合验证。N112 汇总 A–O 工程场景、故障恢复、模型用量、架构对照和三平台结果。

Linux 及 macOS 专用 Linux 环境必须各有实测。Windows 需要公共契约及拒绝路径。仅在 N107、N112 按需手动联验，源码一致复用。模型联测限制为合成仓库、最多 12 次请求、48000 Token、单次输出 2048 Token、最多两轮修复和可信费用上限，严禁进入 CI。开发按 ADR-052 跑短测。后续维护在 `main` 进行。
