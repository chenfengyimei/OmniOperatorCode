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
  <a href="#external-events">External events</a> ·
  <a href="docs/wiki/Home.md">User guide</a>
</p>

**OmniOperatorCode is a general-purpose coding agent.** Open a local project and describe a goal. Start a project in an empty folder, investigate a bug, refactor across modules or review a pull request. The desktop app and the web client share the same workbench.

In the default **Super** mode, you talk to **Main**. Main assigns tasks, coordinates interfaces and summarizes results. Each **Worker** is a reusable coding session that can search source code, edit multiple files, run commands and test changes within its permissions. Open the Workers side by side to compare their tool calls and patches.

![OmniOperatorCode in dark mode with Main in the center and two Workers showing their search and highlighting patches on the right](docs/showcase/images/latest/super-worker-split.png)

*These screenshots show the running OmniOperatorCode workbench. The local script supplies model replies and patches, and simulates sandbox execution. The workbench saved both rounds to a temporary project. [See the walkthrough and screenshot sources](docs/showcase/README.md).*

## What it does

### Coordinate multiple modules in one conversation

Suppose code search finds the right files but highlights only the first match in each path. Give Super the requirements for both modules in one message.

> Fix code search in filter.js and highlight.js. Ignore case and surrounding whitespace. Return no results for an empty query. Highlight every match and preserve the original text.

In the screenshot above, Main assigned file filtering to one Worker and highlighting to another. Searching for `main` in `src/Main/main.js` now shows both matches as `src/[Main]/[main].js`. The reply lists the changed files, added and removed lines, and check status.

### Inspect a tool call and the code it changed

Main shows assignments, queries and reports. Open a Worker to see the instructions it received, the files it read, the patch it proposed and findings from a temporary **Subagent**. Here the Subagent explains why an empty query matches every path. Expanding the edit shows the fix.

![A Worker session showing the filter.js tools, patch and Subagent finding](docs/showcase/images/latest/worker-tool-trace.png)

### Send inline feedback to the original Workers

Open the changes below a reply, enable batch feedback, select lines across multiple files and attach the comments to one message. Each comment includes the file, line and responsible Worker, so you can skip copying the code into chat.

![Super conversation alongside the two file diffs and the batch review editor](docs/showcase/images/latest/code-review-feedback.png)

In the second round, both functions gain an optional `matchCase` argument. Existing calls keep their default behavior. With case sensitivity enabled, the same search highlights just the lowercase match in `src/Main/[main].js`. Both Worker IDs stay the same across rounds.

[See both comments in one message](docs/showcase/images/latest/feedback-compose.png) · [Inspect the second patch from the same Workers](docs/showcase/images/latest/review-result.png)

## Three working modes

| Mode | Use it for | What happens |
| --- | --- | --- |
| **Super** | Large projects, cross-module work and coordination | Main plans and dispatches, Workers develop, Main receives reports and replies |
| **Work** | Direct development with one coding conversation | The Worker reads, edits, runs commands and tests. Messages can be queued, reordered or used to steer the current task |
| **Chat** | Design discussion, code explanation and requirement shaping | Conversation only, with no project edits or development tools |

New conversations default to Super. You can continue talking to Main while it schedules work. Messages sent to Work or Worker conversations enter a queue by default, with an option to steer the current task. Complex follow-up work can reuse the Worker that already understands the module.

## Try it in your project

| Goal | Example prompt for Super |
| --- | --- |
| Start from an empty directory | Build a local code search tool with a file index, a query API and a search UI. Agree on the response format, test empty folders and Unicode paths, then tell me how to start it. |
| Investigate a regression | Reproduce stale results after switching branches. Find the cache invalidation bug, fix it and run the relevant tests. Tell me which tests went from failing to passing. |
| Refactor across modules | Extract the search logic into a library shared by the CLI and the web app. Preserve the existing arguments and list affected callers. |
| Adjust a task in progress | Keep the API stable. Ask the original indexing Worker to implement incremental updates while the other Workers continue. |
| Check progress | Which Workers have reported back? Which checks are still pending? Highlight decisions you need from me. |

## Quick start

### Install the desktop App

Download the appropriate package from [GitHub Releases v1.0.2](https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.2) and verify `SHA256SUMS.txt` first.

| Platform | Installer |
| --- | --- |
| macOS Apple Silicon | `OmniOperatorCode-1.0.2-darwin-arm64.dmg` |
| Windows x64 | `OmniOperatorCode-1.0.2-win32-x64.exe` |
| Linux x64 | `OmniOperatorCode-1.0.2-linux-x64.AppImage` |

The Windows installer provides a standard wizard, a custom location, Start Menu and desktop shortcuts. Drag the macOS App to Applications and launch it from Launchpad, Spotlight or Finder. Linux uses the AppImage. The first launch creates a persistent default workspace without asking for a folder or opening a terminal window.

Windows uses the bundled runtime and system PowerShell by default. Standard JavaScript and TypeScript tasks do not require WSL2. For Linux commands, select a paired **WSL2 · Bash** environment in Settings. The desktop App runs the local gateway as a child process, so users do not need to manage a visible terminal.

The v1.0.2 manifest uses a local candidate signature. Apple notarization, Windows Authenticode and distribution-grade Linux signatures are still pending. Your operating system may warn that it cannot verify the publisher.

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

1. Use the default workspace or open a project and confirm its directory.
2. Choose **Connect model** in the composer. Select a provider and enter the model details. Start any local model service first. Remote providers may charge for usage.
3. Start a Super conversation. In an existing project, specify an entry file, such as “Inspect src/main.js in read-only mode and tell me where to start debugging.” In an empty folder, try “Create a self-contained code search page that filters filenames and highlights each match.”
4. With approval prompts enabled, review the files in scope. Approve a read-only request once or choose **Allow and save** for edits.
5. Check the results and save status in the reply. Send follow-up questions in the same conversation.

Project writes require an available isolation environment. While it is being set up, use Chat to discuss the design or check the [first launch guide](docs/wiki/Getting-Started.md).

## Workbench interaction

### Manage sessions and long tasks

Expand a Super session in the sidebar to find its Workers. Dragging sessions rearranges the list without changing assignments. You can merge two Super conversations into a new chronological thread. Archiving a Super session leaves its Workers available in the ungrouped section unless you moved them elsewhere.

Open **Workbench** for project progress, assignments and decisions that need your attention. The workbench remembers saved tabs and panes by project. If one module fails, you can retain completed work and resume the affected module. When a write has an uncertain outcome, the workbench checks the original record to avoid duplicate edits.

### Run commands and tests

Send these commands from Super or Work. Expand the terminal step in a Worker conversation to inspect the command and its exit code.

| Input | Purpose |
| --- | --- |
| `/tools` | List the tools and versions available to the project |
| `/run node --version` | Check the Node.js version in the execution environment |
| `/run node --test` | Run Node.js tests and check how many tests were discovered |
| `/test` | Run the configured project checks |

Commands run in a temporary copy. To keep an edit, describe the change to a Worker. The workbench saves it to the project after approval and successful checks. See the [tools and terminal guide](docs/specifications/AGENT_TOOLS.md).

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

Ask Super `/events List recent external events and their subscribers` or open the external event inbox. In the example below, a Worker receives feedback about a page that did not refresh after login. Its daily report goes to the subscribed Super session. Select a session to continue the investigation.

![External event inbox showing website feedback, a Worker report and the delivery status for each session](docs/showcase/images/latest/external-event-inbox.png)

Several sessions can subscribe to the same source. Events remain searchable even when there are no subscribers. New subscriptions receive future events. Live platforms require callback and signing configuration. For a pull request you can request a review, run isolated checks or ask for a merge recommendation. Receiving an event never merges the PR automatically.

[View sources and subscriptions](docs/showcase/images/latest/external-event-sources.png) · [External channels guide](docs/wiki/Webhooks.md)

## Plugins and extensions

Use the SDK to connect models, tools and external channels. A Worker can help write a plugin and its permission manifest. The repository provides a local plugin catalog, signature verification and installation checks. The public marketplace is not available yet.

- [Extensions and plugin market](docs/wiki/Extensions.md)
- [SDK Guide](docs/wiki/SDK.md)
- [Local API](docs/wiki/API.md)

## Permissions, privacy and safety

- The workbench and project services run locally by default
- Remote providers receive only approved messages, files and context
- Full permission still respects project trust, paths, isolation and protocol gates
- File conflicts, permission changes, failed checks and uncertain writes pause saving and preserve evidence
- Git commits, remote pushes and publication do not happen without an explicit authorized flow
- Remove secrets, private paths and project data before sharing screenshots, logs and test records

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
