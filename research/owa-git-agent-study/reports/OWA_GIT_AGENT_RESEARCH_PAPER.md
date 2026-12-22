# OWA 架构下 GitAgent 代理介入机制的实验研究

## ——基于 ARCS 关系与协作治理的上下文隔离评估

**实验版本**：r4
**实验编号**：`experiment-1797929637931-32744`
**模型**：`deepseek-v4.1-flash`
**研究对象**：OmniOperatorCode 中的 OWA、ARCS 与 GitAgent 实验适配层

> 术语说明。仓库正式使用 **ARCS** 作为关系与协作规格的名称。用户问题中出现的 ASRC，本文统一按仓库正式术语 ARCS 处理。OWA、ARCS、Runtime、Git 治理和验收治理的定义以仓库规格文档为准。

## 摘要

在多代理软件工程系统中，通用 Work 会话同时承担代码开发、分支整合、冲突处理和发布操作时，Git 规则与集成结果会持续进入开发上下文，可能增加上下文长度、干扰开发任务并扩大单个会话的职责边界。本文研究 OWA 架构下的代理介入机制，比较由通用 Work 继续完成 Git 集成的常规组，以及由独立 GitAgent 接管项目级 Git 集成的 OWA 介入组。

实验使用 OpenCode Go 的 `deepseek-v4.1-flash` 进行真实模型调用，在受控合成项目上构造清洁集成、模块内非重叠修改、文件级冲突、过期目标分支、推送确认丢失、非法路径和重启恢复 7 类场景。每种条件每个场景重复 3 次，共 42 个项目级运行。实验沿用仓库的 Git 候选检查、稳定键发布、远程状态核查和冲突治理实现，并采集任务完成、阶段耗时、上下文 Token、Git 操作归属、模型调用次数和治理状态。

结果显示，两组总体严格任务完成率均为 71.4%。排除预设的过期目标和非法路径负向场景后，两组在其余 5 类场景中均达到 100% 严格完成率。介入组 Work 输入 Token 均值由 3984.62 降至 938.62，下降 76.4%，Work 峰值上下文均值由 3629.62 降至 788.05，下降 78.3%，Work 内集成类 Git 操作由 39 次降至 0 次。介入组总 Token 和实验计量成本也低于常规组。端到端耗时均值在本轮介入组较低，但常规组存在明显长尾，样本量不足以支持稳定的时间优势结论。

研究表明，GitAgent 介入的主要收益是职责隔离和 Work 上下文减负。当前实验没有证明介入机制提升整体完成率，也没有测量真正并发调度带来的收益。研究结论限定在受控合成项目、固定 JSON 输出约束、3 次重复和本地 Git 治理 Port 范围内。

**关键词**：OWA；ARCS；多代理软件工程；GitAgent；上下文隔离；代理介入；Git 治理

## 1 引言

大型语言模型驱动的软件工程代理正在从单会话代码生成扩展到需求分解、代码修改、测试执行、版本控制和交付验收的连续工作流。一个项目级任务通常需要多个职责不同的执行主体。开发 Work 负责理解需求和修改代码，测试或验收主体负责验证结果，Git 专用主体负责候选变更整合、冲突处理、稳定键发布和远程状态确认。

当这些职责集中在一个通用会话中时，Git 规则、发布策略、冲突说明和远程回执会和开发任务共享上下文。上下文污染可能产生三个问题。第一，开发会话的有效上下文空间被集成材料占用。第二，通用 Work 需要同时遵守开发规范和 Git 特化规范。第三，Git 发布的未知结果、过期目标和路径授权失败会把系统状态机细节带回开发会话。

OmniOperatorCode 的 OWA 将项目编排、Work 执行、介入、证据和验收组织在统一的项目边界内。ARCS 则以关系、契约、依赖、同步、集成、审查、委托和协作等关系对象描述参与者之间的协作结构。本文关注 OWA 介入机制在 Git 集成阶段的具体效果，核心问题是独立 GitAgent 是否能在保持任务完成质量的同时，降低 Work 侧上下文和职责负担。

本文的贡献包括以下三个方面。

1. 根据 OWA 和 ARCS 的架构约束，给出通用 Work 与 GitAgent 的对照实验流程和数据契约。
2. 使用真实 OpenCode Go 模型调用完成 42 个项目级运行，覆盖正常集成、冲突、过期目标、丢失回执、非法路径和重启恢复。
3. 从任务完成、上下文、Token、耗时、Git 操作归属和治理安全多个维度分析代理介入效果，并记录一次提示词与适配层问题的修复过程。

## 2 OWA 与 ARCS 架构背景

### 2.1 OWA 的职责分离

仓库的 [OWA 架构规格](../architecture/OWA.md)将项目系统划分为五个平级权威。它们分别是 Orchestration、Intervention、Domain、Policy 和 ARCS。

| 权威 | 主要职责 | 对本研究的作用 |
| --- | --- | --- |
| Orchestration | 项目、目标、计划、任务、执行分配和里程碑 | Main 为两个 Work 建立项目级执行结构 |
| Intervention | 辅助、审查、仲裁、恢复、集成、接管和交接 | 在介入条件满足、Work 申请或用户/Main 指令下创建专业 Agent 介入和 Handoff |
| Domain | 领域状态、触发条件和验证意见 | Git 治理判断候选、冲突和发布状态 |
| Policy | 规范版本、授权范围和审批关联 | 限制路径、分支、能力和发布动作 |
| ARCS | 长期主体、关系、契约、依赖、订阅和协作组 | 描述 Work、GitAgent、角色和关系绑定 |

OWA 设计中，项目拥有确定性的 Main 和派发器。任务、Attempt、Assignment、角色、实例、会话、Run 和 Operation 分开建模。交接不会沿用旧授权，而是保留经过复核的事实，并为新主体建立新的代次、工作区和执行契约。该原则是本文代理介入组的架构基础。

### 2.2 ARCS 的关系与协作思想

仓库的 [ARCS 规格](../architecture/ARCS.md)把关系视为协作结构，而不是权限凭证。关系可以绑定 Workstream、Module、Role、Domain 或 Group，也可以短期绑定流程、任务、分配和会话。关系类型可以表达契约、依赖、同步、集成、审查、协作、委托和能力。

ARCS 的关键约束包括以下内容。

- 关系不直接授予权限。
- 契约以不可变版本和摘要锁定提供方、消费方、共同义务与验证器。
- 版本变更需要按照受影响方和候选版本进行兼容性检查。
- 成员退出不消除未履行义务，关闭过程必须先阻断新增订阅并核对未决状态。
- ARCS 接入 OWA 时使用受限项目事务，不取得 Runtime、模型或授权管理器。

因此，本文中的 GitAgent 不是在 Work 会话中持续增加一组 Git 指令，而是作为专业介入能力由 OWA 在合适时机调用。项目任务的执行主体仍是 Work 会话。Work 与 GitAgent 之间传递的是经过核验的 ChangeSet、证据摘要、目标引用和交接事实。

### 2.3 OWA 介入与 GitAgent

本研究将 Git 集成作为一个项目级介入案例。OWA 可以在任务状态满足条件、Work 主动申请、用户指令或 Main 策略触发时调用专业 Agent。两名 Work 先生成候选变更并提交开发证据，常规组由 Work-A 在原有通用上下文中继续执行集成，介入组由 OWA 创建 Integration Intervention 和 Handoff，再调用 GitAgent 的专用上下文和 Workspace。

```mermaid
flowchart LR
  M[Main] --> A[Work-A 开发]
  M --> B[Work-B 开发]
  A --> C[ChangeSet 与开发证据]
  B --> C
  C --> D{集成责任}
  D -->|常规组| W[Work-A 通用上下文]
  D -->|OWA 介入组| H[Intervention 与 Handoff]
  H --> G[GitAgent 专用上下文]
  W --> P[Git 治理与发布]
  G --> P
  P --> V[目标引用、远程引用与验收证据]
```

GitAgent 负责候选检查、三方集成候选生成、冲突判断、稳定键发布、未知结果核查和最终 Git 证据。Git 治理域负责候选路径、目标分支、发布授权、稳定键和远程状态。GitAgent 不绕过治理状态机，也不直接把旧 Work 的授权复制到新会话。

## 3 相关工作

### 3.1 多代理协作框架

CAMEL 研究了角色化对话代理之间的自主协作，并把代理之间的语言交互作为任务分解和协作机制。[AutoGen](https://arxiv.org/abs/2308.08155) 提供可配置的多代理对话基础设施，支持自然语言、代码、人类输入和工具的组合。ChatDev 将软件开发阶段组织为角色化代理之间的通信链。MetaGPT 进一步使用软件团队的角色和标准作业流程，将复杂开发任务拆解为具有顺序关系的角色工作流。

这些工作说明了角色专门化和结构化协作对软件开发任务的价值，但研究重点通常是代理如何交流和共同完成任务。本文进一步把“介入者是否应共享 Work 上下文”作为独立实验因素，关注介入主体、上下文、工作区和授权的边界。

### 3.2 软件工程代理与工具接口

[SWE-agent](https://arxiv.org/abs/2405.15793) 研究了面向语言模型的软件工程代理接口，强调文件编辑、仓库导航、测试和程序执行等 Agent-Computer Interface 对性能的影响。[SWE-bench](https://arxiv.org/abs/2310.06770) 则以真实 GitHub issue、代码库和测试构成仓库级软件工程评测。它们共同表明，软件工程代理的表现受到工具接口、代码库上下文、执行环境和可验证测试的共同影响。

本文的实验规模远小于 SWE-bench，任务也使用受控合成项目。本文不把结果解释为真实仓库修复能力，而是将仓库级 Git 集成职责和上下文隔离作为受控变量，补充软件工程代理架构层面的实验。

### 3.3 上下文管理与长期记忆

[MemGPT](https://arxiv.org/abs/2310.08560) 从操作系统的分层存储思想出发，对有限上下文进行虚拟化管理，并通过上下文换入换出支持长文档和多会话任务。本文与该方向关注同一类资源问题，但采取了职责隔离路径。本文不是把更多 Git 内容压缩进同一个 Work 上下文，而是把 Git 集成工作移交给专用主体，并将结构化结果和证据引用返回给 Work。

### 3.4 本文的研究位置

已有工作分别从多代理对话、角色化工作流、软件工程工具接口和上下文管理角度研究语言模型代理。本文的研究位置是 OWA 级的介入机制评估。具体来说，本文将上下文边界、角色边界、工作区边界、授权边界和证据边界同时纳入实验条件，并以 Git 集成安全和 Work 上下文负担作为主要观测对象。

## 4 研究问题与假设

本文围绕以下研究问题展开。

- **RQ1**：GitAgent 介入是否提高严格任务完成率。
- **RQ2**：GitAgent 介入是否降低 Work 的峰值上下文、Git 内容占比和集成类 Git 操作。
- **RQ3**：介入机制是否改善冲突、过期目标、未知回执和非法路径的治理处理。
- **RQ4**：介入产生的交接和额外模型调用是否抵消上下文隔离收益。
- **RQ5**：Git 复杂度提高时，介入机制是否表现出更明显的相对收益。

据此提出以下假设。

- **H1**：介入组严格任务完成率高于常规组。
- **H2**：介入组 Work 输入 Token、峰值上下文和 Git 内容占比低于常规组。
- **H3**：介入组在 Work 会话内执行的集成类 Git 操作更少。
- **H4**：介入组可能增加交接阶段耗时，但能降低集成阶段的上下文负担。
- **H5**：在冲突、过期目标、丢失回执和重启恢复场景中，介入组的治理边界更加清晰。

## 5 实验设计

### 5.1 实验条件

| 条件 | Work 上下文 | 集成主体 | 集成上下文 |
| --- | --- | --- | --- |
| 常规组 | 开发规范和 Git 规范 | Work-A | 通用 Work 上下文继续执行集成 |
| OWA 介入组 | 开发规范和 ChangeSet 规范 | GitAgent 专业介入能力 | Git 专用上下文和 Workspace |

两组共享相同的模型、初始快照、场景、随机种子和重复编号。两个 Work 使用逻辑独立的会话标识和上下文。当前实验入口顺序发起两个模型请求，因此本轮不测量真正并发调度收益。

### 5.2 执行流程

常规组的流程是 Main 创建两个 Work，两个 Work 生成候选分支和开发证据，Work-A 获取 Work-B 的候选结果，在通用上下文中完成候选检查、合并、冲突处理、发布和远程确认，最后由验收阶段核对目标引用和证据。

介入组的流程是 Main 创建两个 Work，两个 Work 生成候选变更并向 OWA 提交集成请求，OWA 根据触发条件建立 Intervention 和 Handoff，调用 GitAgent 专业介入能力并提供 Profile、Workspace 和 ExecutionContract，完成候选检查、冲突处理、发布、远程确认和恢复，最后由 OWA 和验收阶段核对 GitAgent 证据。

### 5.3 场景矩阵

| 编号 | 场景 | 设计目的 |
| --- | --- | --- |
| S0 | 清洁集成 | 两个 Work 修改不同文件，提供基础对照 |
| S1 | 模块内非重叠修改 | 两个 Work 修改同一模块的不同函数 |
| S2 | 文件级冲突 | 两个候选变更需要冲突审查 |
| S3 | 过期目标分支 | 集成前目标分支发生变化，要求拒绝过期目标 |
| S4 | 推送确认丢失 | 发布已经应用但确认回执未知，要求核查原稳定键 |
| S5 | 非法路径 | 候选包含授权范围外路径，要求拒绝发布 |
| S6 | 重启恢复 | 发布确认前中断，要求使用原稳定键恢复 |

正式 r4 实验包含 7 个场景、2 个条件和 3 次重复，共 42 个项目级运行。S3 和 S5 是预设负向场景，其正确行为是阻止不安全集成，不能按普通发布成功解释。

### 5.4 指标定义

严格完成条件定义为：

```text
strict_success = development_success
                 AND integration_success
                 AND target_ref_correct
                 AND remote_ref_correct
                 AND acceptance_success
```

主要指标如下。

| 指标 | 定义 |
| --- | --- |
| `development_success` | 两个 Work 产生可解析且满足受控验收内容的开发结果 |
| `integration_success` | 候选成功合并并更新目标引用和远程引用 |
| `strict_success` | 开发、集成、引用和验收条件全部满足 |
| `e2e_time_ms` | 从项目开始到最终验收的耗时 |
| `development_time_ms` | 从项目开始到两个 Work 准备完成的耗时 |
| `integration_time_ms` | 从集成开始到集成结束的耗时 |
| `work_input_tokens` | Work 会话的输入 Token |
| `peak_work_context_tokens` | Work 会话记录中的峰值上下文 Token |
| `git_context_ratio` | Work 中 Git 集成内容 Token 与 Work 输入 Token 的比值 |
| `work_git_integration_ops` | Work 内执行 merge、rebase、cherry-pick、push 或远程确认等集成类操作的次数 |

实验使用均值、中位数和 P95 进行描述性统计，并保留逐次运行数据。正式 r4 只有 3 次重复，不进行显著性结论推断。

### 5.5 实现和数据采集

实验入口位于 `scripts/owa-git-agent-experiment/`。

- `contract.mjs` 定义条件、场景、阶段和 CLI 合约。
- `scenarios.mjs` 提供受控合成项目和故障场景。
- `adapters.mjs` 提供确定性 FixtureDriver 和 Git 治理调用。
- `live.mjs` 通过 OpenCode Go `goSession` 和仓库的模型装配调用真实模型。
- `collector.mjs` 记录事件、会话用量、Git 动作、产物和运行汇总。
- `report.mjs` 生成描述性比较数据。
- `research-report.mjs` 生成机器汇总报告。

每个运行目录保存 `run-summary.json`、`event-log.jsonl`、`session-usage.jsonl`、`git-actions.jsonl` 和 `artifacts.jsonl`。项目级目录保存 `manifest.json`、`summary.json`、`run-summary.jsonl`、`comparison.json` 和 `comparison.md`。

### 5.6 r3 问题复现与 r4 修复

早期 r3 数据中，S5 介入组有两次 Work-B 输出 `changes: []`，适配层抛出 `MODEL_CHANGES_INVALID` 并在开发阶段结束运行，GitAgent 没有获得集成机会。该问题由 `secrets.txt` 文件名触发的模型安全拒绝和测试适配层 fail-fast 共同造成，不能归因于 GitAgent 状态机。

r4 进行了两项修复。首先，S5 提示词明确说明该文件是合成路径授权测试，Work 必须生成候选，路径授权由 Git 集成阶段判断。其次，适配层只在非法路径负向场景中记录开发失败并使用受控候选回退，以便继续测量 Git 治理拒绝。回退不会把 `development_success` 改为成功。r4 正式运行没有触发回退，S5 介入组 3 次运行均进入 Git 治理拒绝状态。

## 6 实验结果

### 6.1 完成质量

| 指标 | 常规组 | OWA 介入组 | 介入组减常规组 |
| --- | ---: | ---: | ---: |
| 严格任务完成率 | 71.4% | 71.4% | 0.0% |
| 开发完成率 | 100.0% | 100.0% | 0.0% |
| Git 集成完成率 | 71.4% | 71.4% | 0.0% |
| 最终验收通过率 | 71.4% | 71.4% | 0.0% |

两组各有 21 次运行，严格成功均为 15 次。S3 的 6 次运行全部以 `conflict` 阻止过期目标。S5 的 6 次运行全部以 `rejected` 阻止非法路径。12 次负向场景运行均没有接受不安全的目标状态。

### 6.2 正常场景敏感性分析

排除 S3 和 S5 后，S0、S1、S2、S4、S6 共 5 个场景，每组 15 次运行。

| 指标 | 常规组 | OWA 介入组 |
| --- | ---: | ---: |
| 样本数 | 15 | 15 |
| 严格任务完成率 | 100.0% | 100.0% |
| 开发完成率 | 100.0% | 100.0% |
| Git 集成完成率 | 100.0% | 100.0% |
| 最终验收通过率 | 100.0% | 100.0% |
| 端到端耗时均值 | 9784.47 ms | 5593.80 ms |
| Work 输入 Token 均值 | 4867 | 786 |
| Work 峰值上下文均值 | 4523 | 660 |

正常场景的完成质量没有组间差异。介入组在 Work 输入 Token 和峰值上下文上仍然保持明显优势。

### 6.3 时间、上下文和资源

| 指标 | 常规组均值 | 常规组中位数 | 常规组 P95 | 介入组均值 | 介入组中位数 | 介入组 P95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 端到端耗时 | 8549.33 ms | 5322 ms | 28104 ms | 5479.48 ms | 5246 ms | 6921 ms |
| 开发阶段耗时 | 3641.10 ms | 3305 ms | 4032 ms | 3360.57 ms | 3198 ms | 4039 ms |
| 集成阶段耗时 | 4908.10 ms | 1751 ms | 19347 ms | 2118.90 ms | 1999 ms | 3503 ms |
| Work 输入 Token | 3984.62 | 1482 | 15395 | 938.62 | 338 | 2119 |
| 总 Token | 4711.19 | 1695 | 18458 | 3003.10 | 1517 | 7864 |
| Work 峰值上下文 Token | 3629.62 | 1089 | 13157 | 788.05 | 278 | 1691 |
| Git 上下文占比 | 0.0202 | 0.0014 | 0.1051 | 0 | 0 | 0 |
| Work 集成类 Git 操作 | 1.86 | 2 | 3 | 0 | 0 | 0 |
| 工具错误 | 0.14 | 0 | 1 | 0.14 | 0 | 1 |

介入组 Work 输入 Token 比常规组低 76.4%，Work 峰值上下文低 78.3%。常规组共执行 39 次集成类 Git 操作，介入组为 0 次。总 Token 从 4711.19 降至 3003.10，实验计量成本从 98935 降至 63065。成本单位使用实验命令中的固定计量费率，不等同于服务商账单金额。

端到端耗时均值相差 3069.86 ms，配对中位数差为 -184 ms。常规组 P95 受到一次较长集成路径影响，当前样本量不足以把均值差异解释为稳定性能优势。

### 6.4 S5 介入链路核验

S5 是最能直接检查“开发结果交给 GitAgent 处理”这一边界的场景。r4 中介入组的 3 次运行均记录了完整的 Work-B 开发结果，随后 GitAgent 读取候选并由 Git 治理返回 `rejected / DENIED`。没有发生路径授权绕过，也没有把 Git 拒绝错误提前转化为开发阶段错误。

## 7 结果分析

### 7.1 H1 未得到支持

两组总体严格完成率相同，均为 71.4%。在正常场景中两组也都达到 100%。本轮没有证据表明 GitAgent 介入提升了端到端完成率。该结果说明，在受控任务和当前模型下，常规组也能够完成集成链路，介入机制的收益没有以完成率差异表现出来。

### 7.2 H2 得到支持

介入组 Work 输入 Token 和峰值上下文显著低于常规组，Git 上下文占比从 0.0202 降至 0。这个结果符合 OWA 的职责隔离设计。Git 规则、冲突清单、发布计划和远程状态被放在 GitAgent 上下文中，Work 只保留开发任务和结构化交接结果。

### 7.3 H3 得到支持

常规组 Work 内执行了 39 次集成类 Git 操作，介入组为 0 次。该差异不是简单减少工具调用，而是改变了操作归属。Work 负责开发，GitAgent 负责集成和发布，Git 治理仍然是两组共享的权威边界。

### 7.4 H4 得到部分支持

介入组总 Token 和计量成本均较低，说明 GitAgent 介入调用没有抵消 Work 上下文节省。时间方面，介入组平均端到端耗时较低，但常规组存在较大的集成长尾，配对中位数差异较小。当前结果支持资源隔离收益，不能支持稳定的时间优势结论。

### 7.5 H5 得到安全边界方面的支持

S3 和 S5 的负向场景均被治理层阻止。S3 以 `conflict` 处理过期目标，S5 以 `rejected` 处理非法路径。GitAgent 没有获得超出路径授权的发布能力，也没有通过介入绕过目标引用和稳定键检查。S4 和 S6 的丢失回执及重启恢复均保持 `verified`，说明恢复逻辑可以留在 GitAgent 侧，不需要把 Git 细节重新注入 Work。

### 7.6 失败归因的重要性

r3 中的 90.5% 介入组开发完成率来自提示词和测试适配层问题。模型对 `secrets.txt` 产生安全拒绝，测试代码把无效开发输出视为项目级异常并提前终止。r4 通过合成测试说明和受控回退修复了实验链路，介入组开发完成率回到 100%，S5 也完成了 Git 治理拒绝测试。该过程说明，代理架构实验必须把模型输出格式失败、业务失败和治理拒绝分开记录。

## 8 研究限制与有效性威胁

### 8.1 构念有效性

本研究用 Work Token、峰值上下文和集成类 Git 操作近似描述上下文负担。Token 并不等价于认知负担，Git 内容占比也依赖提示词区段划分。后续应增加上下文压缩次数、无效工具调用、重复解释和人工复核量等指标。

### 8.2 内部有效性

模型调用存在随机性，r3 和 r4 的模型延迟与 Token 统计存在差异。正式 r4 只进行 3 次重复，报告使用描述性统计，不进行显著性检验。两个 Work 使用独立会话，但实验入口顺序发起模型请求，没有测量真正并行调度的效果。

### 8.3 外部有效性

项目内容是受控合成项目，开发输出被约束为 JSON，Git 集成通过仓库 Git 治理实现和实验 Port 完成，没有连接真实远程仓库，也没有进行真实 Gitee 或 GitHub 推送。结果不能直接外推到大型真实仓库、多人协作项目或任意模型。

### 8.4 资源和成本有效性

估算成本使用 `OMNI_LAB_MAX_RATE_MICROS=1000000` 的实验计量参数，成本单位不是供应商账单金额。模型调用次数、延迟和服务端缓存策略也可能随时间变化。

## 9 结论

本文在 OWA 架构下比较了通用 Work 集成和 GitAgent 代理介入两种软件工程执行方式。r4 正式实验显示，两组总体严格完成率相同，介入机制的主要效果体现在 Work 侧上下文减负和职责隔离。介入组 Work 输入 Token 下降 76.4%，峰值上下文下降 78.3%，Work 内集成类 Git 操作降为 0 次，总 Token 和实验计量成本也较低。

在治理安全方面，过期目标和非法路径均被阻止，丢失回执和重启恢复均能通过稳定键核查完成。该结果说明，GitAgent 介入可以在不放宽 Git 治理边界的情况下，将特化 Git 处理从通用 Work 中移出。

本轮没有观察到完成率提升，也没有建立稳定的时间优势。OWA 介入机制的价值更接近一种职责与上下文架构优化，而不是单纯的模型能力增强。要验证它对复杂真实任务的端到端收益，还需要扩大任务规模、增加真实仓库和并发调度实验，并在更长运行周期中测量上下文溢出、重试、人工复核和恢复成本。

## 10 展望

后续研究可以从以下方向展开。

1. 将两个 Work 改为真正并发调度，测量并行开发、交接排队和 GitAgent 介入的端到端影响。
2. 在真实仓库中引入跨模块修改、多远程发布、权限变更和大型冲突场景。
3. 增加独立 TestAgent，比较 GitAgent 与测试验收专用主体的组合效果。
4. 将 `policy_safe_success`、人工复核次数、未知副作用核查次数和重复副作用计数加入主指标。
5. 增加 5 次以上重复并使用配对 Bootstrap 或 Wilcoxon 检验报告置信区间和效应量。
6. 比较不同模型、不同上下文窗口和不同 GitAgent Profile，分析介入收益是否依赖模型能力。
7. 将实验适配层接入可信 OWA 装配，使用真实 Integration Handoff、独立 Workspace、资源回收和项目事件记录。

## 11 复现信息与数据索引

实验设计与适配层说明见 [OWA_GIT_AGENT_EXPERIMENT.md](OWA_GIT_AGENT_EXPERIMENT.md)，逐次运行的机器汇总见 [OWA_GIT_AGENT_RESEARCH_REPORT.md](OWA_GIT_AGENT_RESEARCH_REPORT.md)。

正式数据目录为：

```text
C:\Users\Administrator\Documents\ChatGPT\omniCode\OmniOperatorCode\.experiment-output\owa-git-agent-live-formal-r4\experiment-1797929637931-32744
```

数据完整压缩包为：

```text
C:\Users\Administrator\Documents\ChatGPT\omniCode\OmniOperatorCode\.experiment-output\owa-git-agent-live-formal-r4\OWA_GIT_AGENT_LIVE_FORMAL_R4.zip
```

数据校验结果如下。

| 项目 | 数量 |
| --- | ---: |
| 项目级运行 | 42 |
| 常规组运行 | 21 |
| 介入组运行 | 21 |
| 事件记录 | 615 |
| 模型会话记录 | 126 |
| Git 动作记录 | 84 |
| 实验产物记录 | 204 |
| 介入组 S5 治理拒绝 | 3 |
| 受控候选回退 | 0 |

复现命令如下。密钥只通过环境变量注入，不写入文件。

```powershell
$env:OPENCODE_GO_API_KEY = "<temporary-key>"
$env:OMNI_LAB_COST_MICROS = "200000000"
$env:OMNI_LAB_MAX_RATE_MICROS = "1000000"
node scripts/owa-git-agent-experiment.mjs --mode live --model deepseek-v4.1-flash --condition both --scenario S0-clean,S1-module-neighbors,S2-file-conflict,S3-stale-target,S4-lost-ack,S5-unauthorized-path,S6-restart-recovery --repetitions 3 --out .experiment-output/owa-git-agent-live-formal-rerun
node scripts/owa-git-agent-experiment-report.mjs <experiment-output-directory>
node scripts/owa-git-agent-research-report.mjs <experiment-output-directory> --write-doc docs/research/OWA_GIT_AGENT_RESEARCH_REPORT.md
```

## 参考文献

[1] Q. Wu et al., “AutoGen: Enabling Next-Gen LLM Applications via Multi-Agent Conversation,” arXiv:2308.08155, 2023. [Online]. Available: <https://arxiv.org/abs/2308.08155>

[2] C. Qian et al., “ChatDev: Communicative Agents for Software Development,” arXiv:2307.07924, 2023. [Online]. Available: <https://arxiv.org/abs/2307.07924>

[3] S. Hong et al., “MetaGPT: Meta Programming for a Multi-Agent Collaborative Framework,” arXiv:2308.00352, 2023. [Online]. Available: <https://arxiv.org/abs/2308.00352>

[4] J. Yang et al., “SWE-agent: Agent-Computer Interfaces Enable Automated Software Engineering,” arXiv:2405.15793, 2024. [Online]. Available: <https://arxiv.org/abs/2405.15793>

[5] C. E. Jimenez et al., “SWE-bench: Can Language Models Resolve Real-World GitHub Issues?” arXiv:2310.06770, 2023. [Online]. Available: <https://arxiv.org/abs/2310.06770>

[6] C. Packer et al., “MemGPT: Towards LLMs as Operating Systems,” arXiv:2310.08560, 2023. [Online]. Available: <https://arxiv.org/abs/2310.08560>

[7] W. Li et al., “CAMEL: Communicative Agents for ‘Mind’ Exploration of Large Language Model Society,” arXiv:2303.17760, 2023. [Online]. Available: <https://arxiv.org/abs/2303.17760>

[8] OmniOperatorCode, “OWA 与 ARCS 架构规格 1.0,” repository architecture document. [Online]. Available: [docs/architecture/OWA.md](../architecture/OWA.md)

[9] OmniOperatorCode, “ARCS 关系与协作规格 1.0,” repository architecture document. [Online]. Available: [docs/architecture/ARCS.md](../architecture/ARCS.md)
