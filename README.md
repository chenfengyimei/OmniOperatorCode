# OWA Agent Intervention Research Prototype

[English](README.md) · [简体中文](README.zh-CN.md)

This branch is a research archive for the OWA agent intervention experiment. It stores the experiment code, formal data, reports, and publication assets. It is a research prototype kept under this repository and is not a product distribution of OmniOperatorCode.

## Research result

The experiment compares a conventional flow in which Work handles the project-level Git integration with an OWA intervention flow in which a specialized GitAgent is invoked when the integration capability is needed.

Across 42 controlled runs with a real model, the intervention group showed the following results:

- Work input tokens decreased by **76.4%** on average
- Total tokens, including GitAgent, decreased by **36.3%**
- End-to-end execution time decreased by **35.9%**
- Integration-stage time decreased by **56.8%**
- Development completion reached **100%**
- Scenario-aware expected-outcome success reached **100%**

Main remains the scheduler and Work sessions remain the project-task execution units. A specialized Agent is an intervention capability. It can be invoked when a task condition is satisfied, when Work requests help, when a user requests it, or when Main starts an intervention according to project policy. GitAgent is the experimental case, and the same mechanism can be extended to testing, deployment, auditing, database operations, and documentation.

## Formal experiment

- Experiment ID  `experiment-1797929637931-32744`
- Model  `deepseek-v4.1-flash`
- Mode  live model calls on a controlled synthetic project
- Sample  42 project-level runs, with 21 runs per group
- Formal data  `research/owa-git-agent-study/data/formal-r4/experiment-1797929637931-32744`

## Research code

The self-contained research prototype is under `research/owa-git-agent-study/code/`.

- experiment entry point and scenario definitions
- Work and GitAgent adapters
- usage and event collectors
- descriptive report generator
- research report generator

## Data and reports

- `research/owa-git-agent-study/data/formal-r4/` formal raw output and per-run records
- `research/owa-git-agent-study/reports/OWA_GIT_AGENT_EXPERIMENT.md` experiment design and execution plan
- `research/owa-git-agent-study/reports/OWA_GIT_AGENT_RESEARCH_PAPER.md` research paper
- `research/owa-git-agent-study/reports/OWA_GIT_AGENT_RESEARCH_REPORT.md` final report
- `research/owa-git-agent-study/reports/social/` Chinese and English publication assets
- `research/owa-git-agent-study/README.md` full English archive guide
- `research/owa-git-agent-study/README.zh-CN.md` full Chinese archive guide

## Reproduce or regenerate reports

Run from the repository root. Live runs require an API key configured in the runtime environment. No key is stored in this branch.

```powershell
node research/owa-git-agent-study/code/owa-git-agent-experiment.mjs --help
node research/owa-git-agent-study/code/owa-git-agent-experiment.mjs --mode fixture --out research/owa-git-agent-study/data/fixture
node research/owa-git-agent-study/code/owa-git-agent-experiment-report.mjs <experiment-directory>
node research/owa-git-agent-study/code/owa-git-agent-research-report.mjs <experiment-directory> --write-doc <report-path>
```

Early debug, smoke, and pilot outputs are not part of the formal archive. The formal conclusions use the r4 data and reports under `research/owa-git-agent-study/`.