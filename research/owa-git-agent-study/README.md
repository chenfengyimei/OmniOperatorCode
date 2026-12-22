# OWA GitAgent 代理介入机制研究归档

本目录保存 OmniOperatorCode 本次 OWA 代理介入机制研究的执行代码、正式实验数据、研究报告和发布图片。归档内容位于 Git 分支 `research`。

## 研究范围

- 研究主题：OWA 架构下的专业 Agent 介入机制
- GitAgent：本次研究使用的第一个专业 Agent 案例
- 正式实验：`experiment-1797929637931-32744`
- 模型：`deepseek-v4.1-flash`
- 运行规模：42 次项目级运行，每组 21 次
- 正式数据目录：`data/formal-r4/experiment-1797929637931-32744`

GitAgent 只代表一种专业介入能力。相同机制可以扩展到测试、部署、安全审计、数据库、文档处理等专业 Agent。Work 会话是项目任务的执行主体，Main 负责调度，专业 Agent 根据条件、Work 申请或用户指令按需介入并在完成后返回结果。Agent 作为介入能力参与任务链，不作为项目级 Work 会话建模。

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
