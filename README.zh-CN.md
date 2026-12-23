# OWA 代理介入机制研究原型

[English](README.md) · [简体中文](README.zh-CN.md)

本分支用于保存 OWA 代理介入机制研究原型，包括实验代码、正式数据、研究报告和发布素材。它是保存在本仓库中的独立研究原型，不作为 OmniOperatorCode 产品代码的一部分。

## 研究结果

本实验比较两种流程。常规流程由 Work 负责项目级 Git 集成，OWA 介入流程在需要专业能力时调用 GitAgent 完成 Git 集成。

在 42 次真实模型受控实验中，介入组取得了以下结果：

- Work 输入 Token 平均下降 **76.4%**
- 计入 GitAgent 后，总 Token 下降 **36.3%**
- 端到端执行时间下降 **35.9%**
- 集成阶段耗时下降 **56.8%**
- 开发完成率达到 **100%**
- 按场景预期结果成功率达到 **100%**

Main 负责调度，Work 会话负责项目任务执行，专业 Agent 作为介入能力参与流程。介入可以由任务条件满足、Work 主动申请、用户指令或 Main 根据项目策略发起。GitAgent 是本次实验案例，同一机制还可以扩展到测试、部署、审计、数据库操作和文档处理等场景。

## 正式实验

- 实验编号  `experiment-1797929637931-32744`
- 模型  `deepseek-v4.1-flash`
- 运行模式  受控合成项目上的真实模型调用
- 样本规模  42 次项目级运行，每组 21 次
- 正式数据  `research/owa-git-agent-study/data/formal-r4/experiment-1797929637931-32744`

## 研究代码

自包含研究原型位于 `research/owa-git-agent-study/code/`。

- 实验入口和场景定义
- Work 与 GitAgent 适配层
- Token、事件和 Git 操作采集器
- 描述性统计报告生成器
- 研究报告生成器

## 数据与报告

- `research/owa-git-agent-study/data/formal-r4/` 正式原始数据与逐次运行记录
- `research/owa-git-agent-study/reports/OWA_GIT_AGENT_EXPERIMENT.md` 实验设计与执行方案
- `research/owa-git-agent-study/reports/OWA_GIT_AGENT_RESEARCH_PAPER.md` 研究论文
- `research/owa-git-agent-study/reports/OWA_GIT_AGENT_RESEARCH_REPORT.md` 最终研究报告
- `research/owa-git-agent-study/reports/social/` 中文和英文发布素材
- `research/owa-git-agent-study/README.md` 完整英文归档说明
- `research/owa-git-agent-study/README.zh-CN.md` 完整中文归档说明

## 复现实验或重新生成报告

在仓库根目录执行。实时实验需要在运行环境中配置 API Key，本分支不保存任何密钥。

```powershell
node research/owa-git-agent-study/code/owa-git-agent-experiment.mjs --help
node research/owa-git-agent-study/code/owa-git-agent-experiment.mjs --mode fixture --out research/owa-git-agent-study/data/fixture
node research/owa-git-agent-study/code/owa-git-agent-experiment-report.mjs <experiment-directory>
node research/owa-git-agent-study/code/owa-git-agent-research-report.mjs <experiment-directory> --write-doc <report-path>
```

早期 debug、smoke 和 pilot 输出不属于正式归档。正式结论以 `research/owa-git-agent-study/` 下的 r4 数据和研究报告为准。