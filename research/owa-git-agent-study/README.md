# OWA Agent Intervention Study Archive

[English](README.md) · [简体中文](README.zh-CN.md)

This directory contains the execution code, formal experiment data, research reports, and publication assets for the OmniOperatorCode study of the OWA agent intervention mechanism. The archive is stored on the Git branch `research`.

## A new Agent execution mechanism

### Up to 76.4% lower token consumption and more durable Work contexts

The core of OWA agent intervention is a clear execution relationship. **Main centrally orchestrates the project and dispatches tasks to Work sessions**, then invokes a specialized Agent when a predefined condition is met or specialized expertise is needed.

Work sessions are the primary execution units for project tasks. Work handles requirement understanding, code development, test verification, and result reporting. Specialized Agents handle domain-specific problems. They enter the current task flow when needed, use their own domain rules and dedicated context to complete the specialized work, return the result, and end the intervention.

The mechanism is not tied to a single Agent. GitAgent is the first case selected for this study. It provides a concrete way to measure how Git intervention affects Work context, token consumption, and execution efficiency. The same mechanism can support testing, deployment, security auditing, database operations, documentation, and other specialized Agents.

In 42 controlled runs with a real model, the OWA intervention group produced the following results:

- Average Work input tokens fell by **76.4%**
- Total tokens, including GitAgent, fell by **36.3%**
- End-to-end execution time fell by **35.9%**
- Integration-stage time fell by **56.8%**
- Development completion reached **100%**
- Scenario-aware expected-outcome success reached **100%**

### How a task runs

1. **Main orchestrates the project**
   Main creates the project, builds the execution plan, and dispatches tasks to one or more Work sessions.

2. **Work sessions execute continuously**
   Work handles requirements analysis, code changes, test verification, and development evidence. Each Work context keeps the general information needed for its current task and advances the task based on its execution state.

3. **A specialized Agent is invoked at the appropriate moment**
   Intervention can be triggered in several ways:

   - A task state satisfies a predefined condition
   - Work identifies a problem outside its current responsibility and requests help
   - A user directly requests a particular specialized Agent
   - Main starts an intervention according to the project plan, policy, or governance state
   - A domain stage requires specialized checking, handling, or recovery

   Git integration is only one intervention scenario. Testing, deployment, auditing, and other specialized tasks can use the same mechanism.

4. **The specialized Agent uses dedicated context**
   GitAgent, for example, uses Git-specific rules and context to handle branch operations, commits, merges, conflict resolution, pushes, and remote-state verification. Other specialized Agents handle their own domain rules.

5. **The result is returned and the intervention ends**
   The specialized Agent returns the result, verification information, and required evidence to the current Work session or Main. Work continues the primary task, and the specialized Agent is released after the intervention.

This design keeps Work focused on the primary task and brings specialized Agents into the execution flow only when they are needed. Git rules, deployment procedures, testing workflows, and security-audit requirements do not accumulate in the general Work context. This reduces context growth and limits attention loss caused by unrelated rules.

**OWA gives Main responsibility for orchestration, Work responsibility for execution, and specialized Agents responsibility for on-demand intervention. GitAgent is one measurable case. The mechanism can extend across specialized domains while reducing context-token consumption, shortening execution time, and improving the efficiency of complex tasks.**

## Study scope

- Research topic  Specialized Agent intervention in the OWA architecture
- GitAgent  The first specialized-Agent case in this study
- Formal experiment  `experiment-1797929637931-32744`
- Model  `deepseek-v4.1-flash`
- Scale  42 project-level runs, with 21 runs per group
- Formal data directory  `data/formal-r4/experiment-1797929637931-32744`

In this model, Work sessions remain the project-task execution units and Main remains the scheduler. An Agent participates as an intervention capability and is not modeled as a project-level Work session.

## Directory structure

- `code/` experiment entry points, adapters, collectors, report generators, and scenario definitions
- `data/formal-r4/` formal raw outputs, per-run records, aggregate data, comparison results, and the archive zip
- `reports/` experiment plan, research paper, and final research report
- `reports/social/` Chinese and English publication images, SVG sources, and image notes

## Main data files

- `data/formal-r4/experiment-1797929637931-32744/manifest.json` experiment metadata
- `data/formal-r4/experiment-1797929637931-32744/run-summary.jsonl` structured record for every run
- `data/formal-r4/experiment-1797929637931-32744/summary.json` aggregate statistics
- `data/formal-r4/experiment-1797929637931-32744/comparison.json` comparison data for the two groups
- `data/formal-r4/experiment-1797929637931-32744/comparison.md` readable comparison table
- `data/formal-r4/experiment-1797929637931-32744/research-report.md` report generated from the formal data

## Reproducing the experiment and reports

Run the following commands from the repository root. Live model runs require an API key to be configured in the runtime environment. No key is stored in this archive.

```powershell
node research/owa-git-agent-study/code/owa-git-agent-experiment.mjs --help
node research/owa-git-agent-study/code/owa-git-agent-experiment.mjs --mode fixture --out research/owa-git-agent-study/data/fixture
node research/owa-git-agent-study/code/owa-git-agent-experiment-report.mjs <experiment-directory>
node research/owa-git-agent-study/code/owa-git-agent-research-report.mjs <experiment-directory> --write-doc <report-path>
```

The formal conclusions use the archived r4 data. Publication images were rendered from their corresponding SVG sources so that layout and output dimensions can be revised later.

## Archive note

Early debug, smoke, and pilot outputs under `.experiment-output/` were not copied into this archive. They were used for adapter and integration debugging. The formal conclusions are based on the r4 data and the documents under `reports/`.
