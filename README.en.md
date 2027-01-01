<h1 align="center">OmniOperatorCode</h1>

<p align="center"><strong>A local-first Super Agent workbench for multi-agent software projects</strong></p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-2563eb"></a>
  <a href="package.json"><img alt="Node.js 24.16.0" src="https://img.shields.io/badge/Node.js-24.16.0-38833d"></a>
  <a href="docs/wiki/Getting-Started.md"><img alt="Platforms: Windows, macOS, Linux" src="https://img.shields.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-0078D6"></a>
  <a href="docs/wiki/Architecture.md"><img alt="Architecture: OWA + ARCS" src="https://img.shields.io/badge/architecture-OWA%20%2B%20ARCS-8250df"></a>
  <a href="https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.2"><img alt="Release: v1.0.2" src="https://img.shields.io/badge/release-v1.0.2-brightgreen"></a>
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-it-does">What it does</a> ·
  <a href="#three-working-modes">Working modes</a> ·
  <a href="docs/wiki/Home.md">User guide</a>
</p>

**OmniOperatorCode turns one Super Agent into a workbench that can complete real software tasks on your computer.** Describe the goal and Main understands it, plans the work, assigns Workers, coordinates modules, runs checks and summarizes the result. A Worker is a reusable development conversation that can read and search code, edit multiple files, create directories, run terminal commands, execute tests and iterate within its authorized scope. A Worker can also call a temporary Subagent for exploration or analysis.

The workbench runs on the user's machine. The Web workbench and desktop App share the same UI, sessions, permissions, tool traces and workspace state. You can see how Main schedules work, what each Worker did, which files changed, whether checks passed and whether the result was written back to the project.

![The current workbench shows Main summarizing frontend, backend and visualization Workers](docs/showcase/images/latest/project-summary.png)

*The screenshots below come from a repeatable browser demonstration of the current workbench. They use a local loopback model, a synthetic executor and disposable projects. They show the real UI and state transitions, but do not represent a live third-party callback or release-signing status.*

## What it does

### Give one Super Agent a complete project

Describe a large goal that spans frontend, backend, data, tests and visualization. Main assigns complete module tasks to multiple Workers instead of reducing a module to a single file. Main coordinates interface dependencies, forwards decisions, handles conflicts and summarizes the finished work.

### Keep the work visible

The Main tool chain shows only Main's dispatch, coordination and summary. A Worker conversation shows its own reads, searches, edits, terminal commands, tests, Subagents and replies. Tool calls can be expanded. Replies support Markdown, file links, web links and images. The change view reports files, added lines, deleted lines and per-file diffs.

### Continue long-running work

Tasks, messages, Worker assignments, tool calls, checks and delivery records are saved. If the provider disconnects, a Worker pauses, the computer restarts or a module fails, the original record provides a continuation point. Completed modules can be written first while failed modules remain resumable. An uncertain write keeps its evidence and waits for verification instead of being replayed blindly.

### Connect the project to the outside world

GitHub Issues, Pull Requests, Gitee, Feishu, QQ, a user website and custom Webhooks can enter as external events. Multiple Super or Worker conversations can subscribe to the same source. Events remain in history even when nobody was subscribed at the moment they arrived.

## Latest workbench screenshots

<p align="center">
  <img src="docs/showcase/images/latest/project-summary.png" alt="Super conversation with three module Workers and saved files" width="48%">
  <img src="docs/showcase/images/latest/worker-handoff.png" alt="Main dispatching frontend, backend and visualization Workers across batches" width="48%">
</p>
<p align="center">
  <img src="docs/showcase/images/latest/worker-history.png" alt="Main querying a Worker's complete execution history" width="48%">
  <img src="docs/showcase/images/latest/commerce-overview.png" alt="Order operations center with KPIs, trends, channels and live collaboration" width="48%">
</p>
<p align="center">
  <img src="docs/showcase/images/latest/commerce-orchestration.png" alt="Order platform showing Main, three Workers and a verified delivery receipt" width="48%">
  <img src="docs/showcase/images/latest/external-events.png" alt="External event sources and community event history" width="48%">
</p>
<p align="center">
  <img src="docs/showcase/images/latest/event-inbox.png" alt="External event inbox with source, content and delivery state" width="48%">
</p>

These views show parallel module work, Worker reuse, Main follow-up queries, a complete operations console and external event management. See the [complete order-platform walkthrough](docs/showcase/README.md) for the full flow from an empty directory to a rich product result.

Note: `project-summary`, `worker-handoff`, `worker-history`, `external-events` and `event-inbox` are real workbench UI screenshots from browser regressions. `commerce-overview` and `commerce-orchestration` come from the repository's [OmniCommerce showcase page](docs/showcase/commerce-control-center.html). They use demonstration data to show the product shape that can follow a multi-module build. They are not an external project and are not presented as a model-generated result from a live provider session.

## Three working modes

| Mode | Use it for | What happens |
| --- | --- | --- |
| **Super** | Large projects, cross-module work and coordination | Main plans and dispatches, Workers develop, Main receives reports and replies |
| **Work** | Direct development with one coding conversation | The Worker reads, edits, runs commands and tests. Messages can be queued, reordered or used to steer the current task |
| **Chat** | Design discussion, code explanation and requirement shaping | Conversation only, with no project edits or development tools |

New conversations default to Super. You can continue talking to Main while it schedules work. Messages sent to Work or Worker conversations enter a queue by default, with an option to steer the current task. Complex follow-up work can reuse the Worker that already understands the module.

## How a task is completed

1. Choose a project and create a Super conversation
2. Describe the goal, scope and acceptance criteria in natural language
3. Main identifies modules and assigns one or more Workers
4. Workers inspect the project, edit files, run commands and test
5. Main coordinates follow-up work and summarizes the Worker reports
6. Inspect tool details, change counts and per-file diffs
7. After checks pass, the result is written to the current project
8. Ask a follow-up question, adjust direction or reuse the original Worker

You only need to intervene for authorization, direction, conflicts or a decision that truly requires your input. Routine reads, checks, retries, records and summaries stay inside the system.

## A larger project example

The repository includes an order-platform demonstration that starts from an empty directory.

> Build an order platform from an empty directory. The frontend shows the order total, the backend exposes `GET /orders` and the visualization module renders a bar chart. Start with 12 orders for this week, then update every module to 76 orders for this month while retaining tests and checking that the API, page and chart agree.

Main assigns the frontend page, backend API and visualization chart to three complete Workers. The first batch creates and checks the project skeleton. The second batch reuses the same Workers, updates all three modules to 76 and produces an operations console with KPIs, trends, channels, collaboration activity and Agent orchestration. The final conversation summarizes saved files, Worker reports, test status and the follow-up query.

| Module | Responsibility | Final result |
| --- | --- | --- |
| `frontend` | Page, style, operations cards and browser preview | Produces a complete order operations console |
| `backend` | `GET /orders` JSON endpoint | Returns `{ count: 76 }` |
| `visualization` | Trend, channel and count visualizations | Matches the 76-order API result |

Read the [complete order-platform dispatch, continuation and report](docs/showcase/README.md), or open the [order operations center demo](docs/showcase/commerce-control-center.html).

## Quick start

### Install the desktop App

Download the appropriate package from [GitHub Releases v1.0.2](https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.2) and verify `SHA256SUMS.txt` first.

| Platform | Installer |
| --- | --- |
| macOS Apple Silicon | `OmniOperatorCode-1.0.2-darwin-arm64.dmg` |
| Windows x64 | `OmniOperatorCode-1.0.2-win32-x64.exe` |
| Linux x64 | `OmniOperatorCode-1.0.2-linux-x64.AppImage` |

The Windows installer provides a standard wizard, a custom location, Start Menu and desktop shortcuts. Drag the macOS App to Applications and launch it from Launchpad, Spotlight or Finder. Linux uses the AppImage. The first launch creates a persistent default workspace without asking for a folder or opening a terminal window.

Windows uses the bundled runtime and system PowerShell by default. Standard JavaScript and TypeScript tasks do not require WSL2. WSL2, Bash or another terminal can be enabled from Settings when needed. The desktop App runs the local gateway as a child process, so users do not need to manage a visible terminal.

The public artifacts use a local candidate build and manifest signature. Apple notarization, Windows Authenticode and a distribution-grade Linux signature still need to be completed on their respective platforms. This does not change the installation flow.

### Run from source

Source checkout requires Git, [Node.js 24.16.0](.node-version) and [pnpm 11.25.0](package.json).

```sh
git clone https://github.com/chenfengyimei/OmniOperatorCode.git
cd OmniOperatorCode
pnpm install --frozen-lockfile --ignore-scripts
mkdir ../omni-demo
pnpm start --project ../omni-demo
```

You can also clone from [Gitee](https://gitee.com/chenfengloveyuri/OmniOperatorCode). Source launch is intended for development and diagnostics. Desktop App users do not need Node or pnpm.

### First task

1. Open the workbench and confirm the project and model connection
2. Create a conversation. Super is the default mode
3. Send “Build a self-contained personal homepage titled Spring Bookshelf with three book recommendations”
4. Review the file scope in the permission card and choose **Allow and save**
5. Open the Worker conversation, tool details and change view

If a development environment is not ready, use Chat to discuss the design first. Coding tasks need a qualified isolation environment before writing files.

## Workbench interaction

### Session list

The left side shows projects and sessions. A Super conversation can expand to show its Workers, while each Worker remains an independent conversation. Sessions support new, pin, rename, copy Session ID, fork, archive, restore, reorder and merge for Super conversations. Dragging the list changes presentation order only and does not change scheduling relationships.

### Main and Worker conversations

The Main tool chain shows Main's dispatch, queries, assignments and summaries. A Worker conversation shows its own file operations, terminal commands, tests, Subagents and replies. Main can keep talking with the user and send additional direction to a Worker that is still working.

### Changes and feedback

Each completed message reports files changed, added lines and deleted lines. Open the change view to inspect per-file diffs, add batch code feedback and send the next iteration to a Worker. Every write passes permission, scope, version, checks and a delivery receipt.

### Workbench overview

The workbench brings together project overview, parallel tasks, activity, Worker roles, workflow and results. It helps you see what is complete, what is running and when your decision is needed.

## Models, context and budget

- Choose a provider, model and reasoning level in the conversation. Provider-defined levels take priority, with general levels used when a model does not publish its own levels
- Context has four slider presets and an exact token value in Settings. `0` follows the conversation slider. `55.5k` means 55,500 tokens
- Project token and cost limits both default to `0`, which means unlimited. Users who need cost control can set either limit separately
- Main defaults to five concurrent Workers, and each Worker defaults to five concurrent Subagents. Main can request a temporary concurrency increase from the workbench for a complex task
- The current engineering path supports up to 65,536 files, 256 MiB per file and 2 GiB of candidate data. Actual work is also limited by the model, permissions, isolation environment, memory, disk and provider

## External events

External events are the unified entry point for information arriving from outside the workbench. They can receive community collaboration, chat messages, website feedback, scheduled reports and custom Webhooks.

| Source | Examples |
| --- | --- |
| GitHub and Gitee | Issues, Pull Requests, comments, status changes and repository events |
| Feishu, QQ and other chat channels | Messages, replies and conversations that need action |
| Websites and custom Webhooks | Feedback, business notifications, custom JSON or text events |
| Agent reports | A scheduled Worker queries information and sends the result back as an event |

Each source can have multiple subscribed conversations. The event view shows the source, trigger time, complete content, processing state and delivery targets. Super and Workers can read event history, create or edit sources, pause subscriptions and schedule follow-up work.

See the [external channels guide](docs/wiki/Webhooks.md).

## Plugins and extensions

Models, tools, external channels, desktop capabilities and plugins enter through shared extension interfaces. Users can install controlled plugins or ask an Agent to create one. Plugins declare manifests, permissions, versions and signatures. The host scans before installation and can pause, revoke, roll back or uninstall an extension.

- [Extensions and plugin market](docs/wiki/Extensions.md)
- [SDK Guide](docs/wiki/SDK.md)
- [Local API](docs/wiki/API.md)

## Permissions, privacy and safety

- The workbench and project services run locally by default
- Remote providers receive only approved messages, files and context
- Full permission still respects project trust, paths, isolation and protocol gates
- File conflicts, permission changes, failed checks and uncertain writes pause saving and preserve evidence
- Git commits, remote pushes and publication do not happen without an explicit authorized flow
- Keys and private project contents are not written into the README, screenshots or test records

## Help and deeper use

- [User Guide](docs/wiki/User-Guide.md)
- [Installation and first launch](docs/wiki/Getting-Started.md)
- [Settings](docs/wiki/Settings.md)
- [Troubleshooting](docs/wiki/Troubleshooting.md)
- [Workbench manual](docs/specifications/WEB.md)
- [Product architecture overview](docs/wiki/Architecture.md)

Report issues through [GitHub Issues](https://github.com/chenfengyimei/OmniOperatorCode/issues). Include the operating system, launch method, session mode, reproduction steps and expected result. Remove keys, private paths and project contents from reports.

## License

OmniOperatorCode is released under the [MIT License](LICENSE). You may use, modify, distribute and sell the software while retaining the copyright and permission notices. Third-party dependencies keep their own licenses.
