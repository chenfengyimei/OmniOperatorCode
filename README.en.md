<h1 align="center">OmniOperatorCode</h1>

<p align="center"><strong>A local-first multi-agent AI coding workbench</strong></p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-2563eb"></a>
  <a href="package.json"><img alt="Node.js 24.16.0" src="https://img.shields.io/badge/Node.js-24.16.0-38833d"></a>
  <a href="docs/roadmap/phase7/PLATFORMS.md"><img alt="Target platforms: Windows, macOS, Linux" src="https://img.shields.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-0078D6"></a>
  <a href="docs/architecture/OWA.md"><img alt="Architecture: OWA + ARCS" src="https://img.shields.io/badge/architecture-OWA%20%2B%20ARCS-8250df"></a>
  <a href="https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.2"><img alt="Release: v1.0.2" src="https://img.shields.io/badge/release-v1.0.2-brightgreen"></a>
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#why-omnioperatorcode">Why OmniOperatorCode</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="docs/wiki/Home.md">Wiki</a> ·
  <a href="#development">Development</a>
</p>

**OmniOperatorCode is a local-first Super Agent workbench for multi-agent software projects.** Describe the goal in one Super conversation. Main understands the request, breaks it into complete module tasks, assigns reusable Workers, coordinates interfaces, handles failures and summarizes the evidence. A Worker is a full development conversation that can read, search, edit, create directories, run commands, test and iterate across multiple files. A temporary Subagent can handle exploration, analysis or testing inside the Worker's scope.

The Web workbench and desktop App use the same workbench protocol, client facade and UI components. OWA maintains goals, plans, assignments and continuation points. ARCS records long-lived module relationships and interface assumptions. Agent Runtime manages models, context and tools. The isolation layer owns workspaces, processes and resources. The microkernel keeps identity, authorization, leases, audit, persistence and recovery in one stable boundary. Users only need to make decisions about direction, authorization, conflicts or other genuinely ambiguous points.

![The current optimize workbench shows Main summarizing frontend, backend and visualization Workers with saved file changes](docs/showcase/images/latest/project-summary.png)

*The screenshots below come from the current browser regression suite. They use a local loopback model, a synthetic executor and disposable projects. They show the real UI and state transitions, but are not evidence of a paid provider, a real third-party callback or a release-signing service.*

## Latest workbench screenshots

The following commands generate the screenshots. The main scenario develops frontend, backend and visualization modules from an empty directory. Both scripts create and remove a temporary project. `OMNI_WEB_SCREENSHOTS` is the output directory. If it is omitted, the tests still run without writing images.

```sh
OMNI_WEB_SCREENSHOTS="/tmp/omni-readme-shots" \
  node --experimental-test-module-mocks scripts/web-modules.test.mjs
OMNI_WEB_SCREENSHOTS="/tmp/omni-readme-shots/external" \
  node scripts/web-external-ui.test.mjs
```

<p align="center">
  <img src="docs/showcase/images/latest/project-summary.png" alt="Super conversation with three module summaries and saved files" width="48%">
  <img src="docs/showcase/images/latest/worker-handoff.png" alt="Main dispatching frontend, backend and visualization Workers across batches" width="48%">
</p>
<p align="center">
  <img src="docs/showcase/images/latest/worker-history.png" alt="Main querying a Worker and showing its complete execution history" width="48%">
  <img src="docs/showcase/images/latest/orders-before.png" alt="The first generated order page showing 12 orders this week" width="48%">
</p>
<p align="center">
  <img src="docs/showcase/images/latest/orders-after.png" alt="The completed order page showing 76 orders this month" width="48%">
  <img src="docs/showcase/images/latest/external-events.png" alt="External event sources and community event history" width="48%">
</p>
<p align="center">
  <img src="docs/showcase/images/latest/event-inbox.png" alt="External event inbox with source, content and delivery state" width="48%">
</p>

These views show the distinction between Main and Worker conversations, expandable tool calls, change receipts, parallel module work, source subscriptions and event delivery. The complete walkthrough is in [docs/showcase](docs/showcase/README.md).

## Why OmniOperatorCode

### Give one Super Agent a complete objective

Main can split a large project into frontend, backend, data, tests and visualization modules. Each Worker keeps a stable identity, a complete conversation and a tool record. A later task can reuse the Worker that already understands the module. Main coordinates interface agreements, conflicts, permissions and budget decisions instead of reducing a module to a single file.

### See what actually happened

Main's tool chain shows dispatch, coordination and summary. A Worker conversation shows its own reads, searches, edits, commands and tests. Every call can be expanded. Final replies support Markdown, file links, web links and image previews. The change bar reports files, added lines, deleted lines and per-file diffs. Internal bookkeeping stays out of the main conversation unless the user needs to act.

### Continue long-running work safely

Tasks, messages, assignments, tools, checks, deliveries and usage are persisted as separate records. If a provider disconnects, an approval reply is lost, a Worker fails, a process restarts or a write is uncertain, the system queries the original record and continues from a safe checkpoint. Unknown effects are never replayed automatically. Completed modules can be written while failed modules retain a continuation point.

### Build an ecosystem

Models, tools, channels, plugins and desktop capabilities enter through versioned protocols or injected host ports. GitHub Issues, Pull Requests, a user website, Feishu and QQ can enter the same Main chain through `webhook.v1`. Plugin authors can create signed manifests and publish requests. The host remains responsible for authorization, isolation, installation and revocation.

## Capabilities

| Capability | Current behavior |
| --- | --- |
| Super scheduling | Main can run several complete module Workers, respect dependencies, reuse a Worker and summarize verified results |
| Worker development | A Worker can iterate across files and directories with reads, searches, edits, commands, tests and checks |
| Temporary Subagents | A Worker can delegate exploration, analysis, commands or tests. A Subagent cannot edit files or spawn another agent |
| Live collaboration | Super accepts messages in real time. Work and Worker conversations support ordered queues and next-step steering |
| Tool chain and changes | Session-owned tool traces, expandable details, Markdown replies, live status and reviewable diffs |
| Session organization | New, pin, rename, copy ID, fork, archive, restore, reorder, group and merge Super conversations |
| Models and context | Provider reasoning levels are preferred. Context supports four presets and exact token values. `0` follows the slider |
| [Budget center](docs/wiki/Settings.md) | Project token and cost limits default to `0`, which means unlimited. Main can run five Workers at a time by default, with five Subagents per Worker. Main can request a one-turn concurrency increase |
| Shared workbench | Web, macOS, Windows and Linux reuse protocols, state selectors, design tokens and core UI |
| [External events](docs/wiki/Webhooks.md) | Subscribe Super and Worker conversations to GitHub, Feishu, QQ, a website or a public HTTPS feed. A scheduled Worker can send a digest back to the team |
| Plugin ecosystem | Versioned `market/1.0.0` contracts, author SDK, local catalog, review, yank, revoke and controlled installation |

## Current state and evidence

- `optimize` is the active development branch for the continuing Phase 7 and Phase 8 boundary work. `dev`, `main` and historical phase snapshots remain independent.
- The latest full local verification was completed on [`675fe238`](https://github.com/chenfengyimei/OmniOperatorCode/commit/675fe238). It passed 176 test files, 1,875 checks and skipped 42 platform or dedicated-isolation checks. Build, type checks, protocol, architecture, Web, Sandbox, OWA, ARCS, engineering and release preflight checks passed in that environment.
- The public desktop artifact remains [GitHub Release v1.0.2](https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.2). The development branch and these screenshots can be ahead of the published installer.
- Live GitHub, Gitee, Feishu and QQ callbacks, a public plugin marketplace, CDN distribution, remote review, Apple notarization, Windows Authenticode, a distribution-grade Linux signature and a full-day run still require the relevant credentials or dedicated devices. Local loopback tests and diagnostics report those states without presenting them as completed evidence.

## Architecture

Three records answer different questions. A task records what must be achieved. A collaboration record describes who owns a module and which interface assumptions are active. An execution record records the actions and their results. Keeping them separate lets a new conversation continue a Worker and lets a final reply point back to concrete evidence.

[OWA](docs/architecture/OWA.md) maintains the logical Main, goals, plans, tasks, assignments, checkpoints and budgets. Main handles communication and scheduling. Workers handle development. [ARCS](docs/architecture/ARCS.md) records module roles, dependencies and contracts so independent Workers do not silently change the same assumption.

The [microkernel](docs/specifications/MICROKERNEL.md) owns identity, authorization, leases, resources, execution, audit, persistence, recovery and extension assembly. Business sessions, models, UI, channels and plugins stay outside it and enter through public contracts or host ports.

```text
User message
  -> shared Workbench Client in Web or Desktop
  -> local gateway and product host
  -> product session and PD records
  -> OWA Main planning and dispatch
  -> Worker session and temporary Subagent
  -> Runtime, model, tools and isolated execution
  -> candidate, checks and delivery receipt
  -> Main summary and local project files
```

![Main assigns frontend, backend and visualization to separate Workers. Their batch reports and save state remain visible in the Super conversation.](docs/showcase/images/latest/worker-handoff.png)

1. Workers start from a shared project snapshot and propose exact replacements
2. The host applies proposals in an isolated copy and checks scope, versions, permissions and results
3. A later edit invalidates earlier checks, so the final candidate is checked again
4. A delivery receipt confirms the write before the workbench marks the file as saved
5. An uncertain write stays in review with the original evidence

## A complete example

> Build an order platform from an empty directory. The frontend shows the order total, the backend exposes `GET /orders` and the visualization module renders a bar chart. Start with 12 orders for this week, then update every module to 76 orders for this month while retaining tests and checking that the API, page and chart agree.

Super assigns the frontend page, backend API and visualization chart to three complete Workers. The first batch creates four files and runs checks. The second batch reuses the same Workers and updates all three modules to 76. Main summarizes saved files, Worker reports, test status and the follow-up query in the original conversation.

| Module | Responsibility | Final result |
| --- | --- | --- |
| frontend | Page title, style and browser preview | Shows “Orders this month” |
| backend | `GET /orders` JSON endpoint | Returns `{ count: 76 }` |
| visualization | SVG bar and count label | Renders the bar for 76 orders |

[Read the complete order-platform dispatch and continuation walkthrough](docs/showcase/README.md). The screenshots and commands come from a local Chromium regression with a disposable project, a loopback model and a synthetic executor.

## Quick start

### Desktop packages

Download [GitHub Release v1.0.2](https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.2) and verify `SHA256SUMS.txt` first.

| Platform | Artifact |
| --- | --- |
| macOS Apple Silicon | `OmniOperatorCode-1.0.2-darwin-arm64.dmg` |
| Windows x64 | `OmniOperatorCode-1.0.2-win32-x64.exe` |
| Linux x64 | `OmniOperatorCode-1.0.2-linux-x64.AppImage` |

The Windows installer provides a standard wizard, a custom install location, Start Menu and desktop shortcuts. Drag the macOS app to Applications, then launch it from Finder, Spotlight or Launchpad. Linux uses the AppImage. The first launch creates a persistent default workspace without asking for a folder or opening a terminal.

Windows x64 prepares the bundled Node runtime, Windows PowerShell and AppContainer on first launch. Standard JavaScript and TypeScript tasks work without WSL2. See [first launch and optional WSL2 setup](docs/wiki/Getting-Started.md#windows). The current artifacts use a local candidate build and manifest signature. They do not yet carry Apple notarization, Windows Authenticode or a release-grade Linux signature.

### Source checkout

Install Git, [Node.js 24.16.0](.node-version) and [pnpm 11.25.0](package.json).

```sh
git clone https://github.com/chenfengyimei/OmniOperatorCode.git
cd OmniOperatorCode
pnpm install --frozen-lockfile --ignore-scripts
mkdir ../omni-demo
pnpm start --project ../omni-demo
```

Run `pnpm start` in the repository root to use the checkout itself. Developers can use `pnpm run desktop` for a desktop window or `pnpm run cli` for a terminal session. The source launch terminal is useful for diagnostics and explicit gateway shutdown. Desktop users do not need to keep a terminal open.

### First task

1. Open the workbench and confirm the project and model
2. Create a conversation. Super is the default mode
3. Send “Build a self-contained personal homepage titled Spring Bookshelf with three book recommendations”
4. Review the file scope and choose **Allow and save** in the default approval mode
5. Open the Worker conversation, tool details and change view

Coding tasks require a qualified isolation environment. Chat remains available when the environment is unavailable.

## Working modes

| Mode | Use it for | Behavior |
| --- | --- | --- |
| **Super** | Large projects, module coordination and reusable Workers | Main dispatches, coordinates, accepts follow-up messages and summarizes |
| **Work** | Direct development with one coding conversation | Supports ordered queues, reordering and steering while the Worker works |
| **Chat** | Design discussion, code explanation and requirement shaping | Conversation only, with no tools or project edits |

In Super, type `@worker:<first-eight-id>` to target a known Worker. Worker tasks can span multiple files. See the [Chinese settings guide](docs/wiki/Settings.md) and the [workbench manual](docs/specifications/WEB.md) for complete interaction rules.

## Scope, privacy and boundaries

- The workbench and project host run locally. A remote provider receives only approved messages, files and context, and may charge for requests.
- Full permission still respects project trust, isolation, budgets, paths and protocol gates.
- A 1M model commonly offers 300k, 600k, 800k and 1M context presets. Settings value `0` follows the slider. `55.5k` means 55,500 tokens.
- The current WB 1.54 engineering path allows up to 65,536 files, 256 MiB per file and 2 GiB total candidate data. Frozen WB 1.39 to 1.53 clients retain their historical 16,384-file, 64 MiB and 512 MiB limits. Model, permission, isolation, memory, disk and provider limits also apply.
- File conflicts, permission changes, failed checks and uncertain writes pause saving. The system does not replay them with a new request key.
- The workbench does not commit, push or publish to a remote without an explicit authorized flow.

Read the [Wiki home](docs/wiki/Home.md), [User Guide](docs/wiki/User-Guide.md), [Settings](docs/wiki/Settings.md), [Troubleshooting](docs/wiki/Troubleshooting.md), [SDK Guide](docs/wiki/SDK.md), [API Guide](docs/wiki/API.md) and [Extensions](docs/wiki/Extensions.md).

## Development

The repository is a TypeScript pnpm workspace. To follow one Super request, start with [message routing](product/composition/src/work-queue.ts), [team scheduling](product/composition/src/team-tasks.ts) and [project saving](product/composition/src/project-save.ts). The [Developer Guide](docs/wiki/Developer-Guide.md) covers package boundaries, protocol changes, tests and contribution flow.

| Command | Purpose |
| --- | --- |
| `pnpm run check:docs` | Check phase documents and core specifications |
| `pnpm run check:wiki` | Check Wiki source links and fenced code |
| `pnpm run check:web` | Check workbench contracts, directory, tools and workspace behavior |
| `pnpm run test:web` | Build and run workbench tests |
| `pnpm run test:web-main` | Exercise Super, Worker, queues and Main replies |
| `pnpm run check:marketplace` | Check plugin Registry, signatures, revocation and installation gates |
| `pnpm run app:release-preflight` | Check macOS, Windows and Linux release-signing prerequisites |
| `pnpm run verify` | Run the broader local checks without paid model calls |

Before changing code, read [AGENTS.md](AGENTS.md), [dependencies](docs/architecture/DEPENDENCIES.md), [security](docs/architecture/SECURITY.md) and the [Developer Guide](docs/wiki/Developer-Guide.md).

## Repository map

| Directory | Responsibility | Start here |
| --- | --- | --- |
| `protocols/` | Public schemas, states and version locks | [Protocol governance](docs/protocols/GOVERNANCE.md) |
| `kernel/`, `infrastructure/` | Microkernel, storage, platform services, diagnostics and trusted assembly | [Microkernel responsibilities](docs/specifications/MICROKERNEL.md) · [Dependencies](docs/architecture/DEPENDENCIES.md) |
| `sandbox/`, `infrastructure/execution/` | Isolated workspaces, processes, resources, network and credentials | [Execution architecture](docs/architecture/EXECUTION.md) · [Isolation model](docs/architecture/ISOLATION.md) |
| `runtime/`, `models/`, `coding/` | Models, context, tools and engineering execution | [Runtime](docs/architecture/RUNTIME.md) · [Engineering](docs/architecture/ENGINEERING.md) |
| `owa/`, `arcs/`, `domains/` | Main scheduling, Worker collaboration and domain rules | [OWA](docs/architecture/OWA.md) · [ARCS](docs/architecture/ARCS.md) |
| `product/`, `interfaces/` | Product host, sessions, SDK, gateway, Web and App | [Product architecture](docs/architecture/PRODUCT.md) · [Workbench contracts](docs/roadmap/phase7/CONTRACTS.md) |
| `extensions/` | Extension host, plugin market and author SDK | [Marketplace specification](docs/specifications/MARKETPLACE.md) |
| `testing/`, `tests/`, `scripts/` | Test assembly, contract tests and short-path verification | [Developer Guide](docs/wiki/Developer-Guide.md) |

## Roadmap and evidence

- [Phase 7](docs/roadmap/PHASE7.md)　local Web workbench
- [Phase 8](docs/roadmap/PHASE8.md)　shared workbench, ecosystem and desktop shell
- [Optimization branch](docs/roadmap/OPTIMIZATION.md)　cross-layer review and follow-up
- [Web acceptance](docs/acceptance/WEB.md)　workbench evidence and open platform boundaries
- [App acceptance](docs/acceptance/PHASE8-APP.md)　desktop candidate evidence
- [Ecosystem acceptance](docs/acceptance/PHASE8-ECOSYSTEM.md)　market and extension evidence

Historical records describe their measured environment. They do not turn simulated or single-platform evidence into full platform or provider certification.

## License

[MIT License](LICENSE). You may use, modify, distribute and sell the software while retaining the copyright and permission notices. Third-party dependencies keep their own licenses.
