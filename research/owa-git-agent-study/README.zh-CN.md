# OWA 代理介入机制研究归档

[English](README.md) · [简体中文](README.zh-CN.md)

本目录保存 OmniOperatorCode 本次 OWA 代理介入机制研究的执行代码、正式实验数据、研究报告和发布图片。归档内容位于 Git 分支 `research`。

## 全新的 Agent 执行机制，相比常规方法最高减少 76.4% Token 消耗，让上下文更耐用

OWA 代理介入机制的核心，是由 **Main 统一调度项目，将任务派遣给 Work 会话持续执行**，并在满足预设条件或需要专业能力时，引入对应的特化 Agent。

项目的主要执行主体是 Work 会话。Work 负责需求理解、代码开发、测试验证和结果反馈。专业 Agent 负责处理特定领域的问题，在需要时介入当前任务流程，使用自己的专业规范和专用上下文完成专项工作，返回结果后结束本次介入。

这套机制并不绑定某一个 Agent。GitAgent 只是当前研究选取的案例，用于验证专业 Agent 介入 Git 操作后，对 Work 上下文、Token 消耗和执行效率的影响。未来同样可以接入测试、部署、安全审计、数据库操作、文档处理等不同类型的专业 Agent。

在 42 次真实模型受控实验中，OWA 介入机制取得了明显效果：

- Work 输入 Token 平均下降 **76.4%**
- 计入 GitAgent 后，总 Token 仍下降 **36.3%**
- 端到端执行时间下降 **35.9%**
- 集成阶段耗时下降 **56.8%**
- 开发完成率达到 **100%**
- 按场景预期结果成功率达到 **100%**

### 一次任务如何运行

1. **Main 负责项目调度**
   Main 创建项目、制定执行计划，并将任务派遣给一个或多个 Work 会话。

2. **Work 会话负责持续执行**
   Work 负责需求分析、代码修改、测试验证和开发结果整理。Work 会话保留完成当前任务所需的通用上下文，并根据执行情况推进任务。

3. **在合适时机触发专业 Agent 介入**
   介入可以由多种方式触发：
   - 任务状态满足预设条件时自动触发
   - Work 发现当前问题超出自身职责范围时主动申请
   - 用户直接要求某个专业 Agent 介入
   - Main 根据项目计划、策略规范或治理状态发起介入
   - 某个领域节点需要专业检查、处理或恢复时触发

   Git 集成只是其中一个介入场景。测试、部署、审计和其他专业任务都可以采用相同机制。

4. **专业 Agent 使用专用上下文处理问题**
   以 GitAgent 为例，它在收到介入请求后，使用 Git 专用规范和上下文完成分支处理、提交、合并、冲突解决、推送和远程状态核验。其他专业 Agent 则根据各自领域规则处理对应任务。

5. **返回结果并结束介入**
   专业 Agent 将处理结果、验证信息和必要证据返回给当前 Work 会话或 Main。Work 继续推进主任务，专业 Agent 结束本次介入并回收。

这种设计让 Work 始终聚焦主任务，让专业 Agent 只在真正需要时进入执行流程。Git 规则、部署规范、测试流程或安全审计要求不会持续堆积在 Work 的通用上下文中，从而减少上下文膨胀，也降低无关规范对 Work 注意力的干扰。

**OWA 让 Main 负责调度，让 Work 负责执行，让专业 Agent 按需介入。GitAgent 只是一个可验证的案例，代理介入机制本身可以扩展到更多专业领域，在保持任务完成效果的同时，显著降低上下文 Token 消耗，缩短执行时间，并提升复杂任务的整体效率。**

## 研究范围

- 研究主题  OWA 架构下的专业 Agent 介入机制
- GitAgent  本次研究使用的第一个专业 Agent 案例
- 正式实验  `experiment-1797929637931-32744`
- 模型  `deepseek-v4.1-flash`
- 运行规模  42 次项目级运行，每组 21 次
- 正式数据目录  `data/formal-r4/experiment-1797929637931-32744`

在这套模型中，Work 会话是项目任务的执行单元，Main 负责调度。Agent 以介入能力参与任务链，不作为项目级 Work 会话建模。

## 目录结构

- `code/` 研究执行代码、数据采集器、适配层、报告生成器和场景定义
- `data/formal-r4/` 正式实验原始输出、逐次运行记录、汇总数据、比较结果和归档压缩包
- `reports/` 实验方案、研究论文、研究报告
- `reports/social/` 中文与英文发布图片、SVG 源文件和图片说明

## 主要数据文件

- `data/formal-r4/experiment-1797929637931-32744/manifest.json` 实验元数据
- `data/formal-r4/experiment-1797929637931-32744/run-summary.jsonl` 每次运行的结构化记录
- `data/formal-r4/experiment-1797929637931-32744/summary.json` 汇总统计
- `data/formal-r4/experiment-1797929637931-32744/comparison.json` 两组比较数据
- `data/formal-r4/experiment-1797929637931-32744/comparison.md` 可读比较表
- `data/formal-r4/experiment-1797929637931-32744/research-report.md` 基于正式数据生成的报告

## 复现实验和报告

在仓库根目录执行以下命令可以使用归档代码。实时模型运行需要在运行环境中自行设置 API Key，归档中不保存任何密钥。

```powershell
node research/owa-git-agent-study/code/owa-git-agent-experiment.mjs --help
node research/owa-git-agent-study/code/owa-git-agent-experiment.mjs --mode fixture --out research/owa-git-agent-study/data/fixture
node research/owa-git-agent-study/code/owa-git-agent-experiment-report.mjs <experiment-directory>
node research/owa-git-agent-study/code/owa-git-agent-research-report.mjs <experiment-directory> --write-doc <report-path>
```

正式实验的关键结论来自已归档的 r4 数据。图片文件由对应 SVG 源文件渲染生成，便于后续修改排版或发布尺寸。

## 归档说明

`.experiment-output/` 下的早期 debug、smoke 和 pilot 输出没有复制到本目录。它们用于调试和适配层验证，正式结论以 r4 数据和 `reports/` 中的研究文档为准。
