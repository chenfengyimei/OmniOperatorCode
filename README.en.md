<h1 align="center">OmniOperatorCode</h1>

<p align="center"><strong>A local multi-agent AI coding workbench</strong></p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-2563eb"></a>
  <a href="package.json"><img alt="Node.js 24.16.0" src="https://img.shields.io/badge/Node.js-24.16.0-38833d"></a>
  <a href="docs/roadmap/phase7/PLATFORMS.md"><img alt="Target platforms: Windows, macOS, Linux" src="https://img.shields.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-0078D6"></a>
  <a href="docs/architecture/OWA.md"><img alt="Architecture: OWA + ARCS" src="https://img.shields.io/badge/architecture-OWA%20%2B%20ARCS-8250df"></a>
  <a href="https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.1"><img alt="Release: v1.0.1" src="https://img.shields.io/badge/release-v1.0.1-brightgreen"></a>
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#why-omnioperatorcode">Why OmniOperatorCode</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="docs/wiki/Home.md">Wiki</a> ·
  <a href="#development">Development</a>
</p>

**OmniOperatorCode lets one Super Agent carry a project from a goal to a verified local change.** Describe the goal in a Super conversation. Main plans the work, assigns complete module tasks to reusable Workers, coordinates interfaces, recovers from failures and summarizes the evidence. A Worker can read, search, edit, create directories, run commands, test and iterate across multiple files. A temporary Subagent can handle exploration, analysis or testing inside the Worker's scope.

The workbench runs locally. Web and desktop use the same workbench protocol, client facade and UI components. OWA provides Super Agent planning and scheduling. ARCS records long-lived module relationships. Agent Runtime manages models, context and tools. The isolation layer owns workspaces, processes and resources. The microkernel keeps authorization, leases, audit and recovery in one stable boundary.

![The workbench shows two Super assignments and a summary on the left, with an inventory Worker patch and subagent report on the right.](docs/showcase/images/workbench.png)

*The screenshot uses scripted model replies and a simulated executor. The two files were saved in a temporary project. It illustrates the interaction and is not evidence of a paid-model or full-platform run.*

## Why OmniOperatorCode

### Give a complete objective to Super

Main can split a large project into frontend, backend, data, tests and visualization modules. Each Worker keeps a stable identity, a full conversation and a tool record. The next task in the same project can reuse the Worker that already knows the module. Main handles interface agreements, conflicts, permissions and budget decisions.

### See what actually happened

Main's tool chain shows dispatch, coordination and summary. A Worker conversation shows its own reads, searches, edits, commands and tests. Every call can be expanded. Final replies support Markdown, file links, web links and image previews. The change bar shows files, added lines, deleted lines and per-file diffs. The workbench surfaces states that need user action and keeps internal bookkeeping out of the main conversation.

### Continue long-running work safely

Tasks, messages, assignments, tools, checks, deliveries and usage are persisted separately. If a provider disconnects, an approval reply is lost, a Worker fails, a process restarts or a write is uncertain, the system queries the original record and continues from a safe checkpoint. Unknown effects are never replayed automatically. Completed modules can be written while failed modules retain a continuation point.

### Build an ecosystem

Models, tools, channels, plugins and desktop capabilities enter through versioned protocols or injected ports. GitHub Issues, Pull Requests, a user website, Feishu and QQ can enter the same Main chain through `webhook.v1`. Plugin authors can create signed manifests and publish requests. Project authorization, isolation, installation and revocation remain host responsibilities.

## Capabilities

| Capability | Current behavior |
| --- | --- |
| Super scheduling | Main can run several complete module Workers, respect dependencies, reuse a Worker and summarize verified results |
| Worker development | A Worker can iterate across files and directories with reads, searches, edits, commands, tests and checks |
| Temporary Subagents | A Worker can delegate exploration, analysis, commands or tests. A Subagent cannot edit files or spawn another agent |
| Live collaboration | Super accepts messages in real time. Work and Workers support ordered queues and next-step steering |
| Tool chain and changes | Session-owned tool traces, expandable details, Markdown replies, live status and reviewable diffs |
| Session organization | New, pin, rename, copy ID, fork, archive, restore, reorder, group and merge Super conversations |
| Models and context | Provider reasoning levels are preferred. Context supports four presets and exact token values. `0` follows the slider |
| [Budget center](docs/wiki/Settings.md#预算中心) | Project token and cost limits each default to `0` (unlimited). Main can run five Workers at a time by default, with five Subagents per Worker. Main can request a one-turn concurrency increase |
| Shared workbench | Web, macOS, Windows and Linux reuse protocols, state selectors, design tokens and core UI |
| [External events](docs/wiki/Webhooks.md) | Subscribe Super and Worker conversations to GitHub, Feishu, QQ, a website, or a public HTTPS feed. A scheduled Worker can send a digest back to the team. Available on `optimize`. |
| Plugin ecosystem | Versioned `market/1.0.0` contracts, author SDK, local catalog, review, yank, revoke and controlled installation |

## Architecture

Three records answer different questions. A task records what must be achieved. A collaboration record describes who owns which module and which interface assumptions are active. An execution record records the actions and their results. Keeping them separate lets a new conversation continue a Worker and lets a final reply point back to concrete evidence.

[OWA](docs/architecture/OWA.md) maintains the project's logical Main, goals, plans, tasks, assignments, checkpoints and budgets. Main handles communication and scheduling. Workers handle development. [ARCS](docs/architecture/ARCS.md) records module roles, dependencies and contracts so independent Workers do not silently change the same assumption.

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

![Main assigns inventory and routing to separate Workers. Their proposals are checked together before the local host saves the result.](docs/showcase/images/super-flow.svg)

1. Workers start from a shared project snapshot and propose exact replacements
2. The host applies proposals in an isolated copy and checks scope, versions, permissions and results
3. A later edit invalidates earlier checks, so the final candidate is checked again
4. A delivery receipt confirms the write before the workbench marks the file as saved
5. An uncertain write stays in review with the original evidence

## Bike-sharing example

> Build morning dispatch for a bike-sharing system. Update `balance.js` and `routes.js`. Stations below four bikes should reach six. Donors must keep eight. Prefer the largest shortages and list any remaining gap.

Super assigns inventory and routing to two Workers. The user can open a Worker conversation, ask about the boundary at exactly four bikes and inspect both patches.

| Bikes at a station | `balance.js` returns | `routes.js` response |
| --- | --- | --- |
| 3 | `-3` | Request three bikes to reach six |
| 4 | `0` | Leave the station unchanged |
| 9 | `1` | Offer one bike and keep eight |

[See the illustrated walkthrough](docs/showcase/README.md) · [Open the standalone demo](docs/showcase/baycycle.html)

Download `baycycle.html` and open it locally. The page needs no setup, network or model key.

## Quick start

### Desktop packages

Download [GitHub Release v1.0.1](https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.1) and verify `SHA256SUMS.txt` first.

| Platform | Artifact |
| --- | --- |
| macOS Apple Silicon | `OmniOperatorCode-1.0.1-darwin-arm64.dmg` |
| Windows x64 | `OmniOperatorCode-1.0.1-win32-x64.exe` |
| Linux x64 | `OmniOperatorCode-1.0.1-linux-x64.AppImage` |

The Windows installer provides a standard wizard, a custom install location, Start Menu and desktop shortcuts. Drag the macOS app to Applications, then launch it from Finder, Spotlight or Launchpad. Linux uses the AppImage. The first launch creates a persistent default workspace without asking for a folder or opening a terminal.

Windows test builds from `optimize` set up the bundled Node runtime and Windows PowerShell on first launch. Standard JavaScript and TypeScript tasks work without WSL2. The v1.0.1 release linked above predates this change. See [first launch and optional WSL2 setup](docs/wiki/Getting-Started.md#windows) (Chinese).

The current artifacts use a local candidate build and a manifest signature. They do not yet carry Apple notarization, Windows Authenticode or a release-grade Linux signature. Check the Release notes for the platform status of each build.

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
| **Work** | Direct development with one coding conversation | Queue, reorder or steer messages while the Worker works |
| **Chat** | Design discussion and code explanation | Conversation only, with no tools or project edits |

In Super, type `@worker:<first-eight-id>` to target a known Worker. Worker tasks are module-scoped and can span multiple files. See the [Chinese settings guide](docs/wiki/Settings.md) and the [workbench manual](docs/specifications/WEB.md) for the complete interaction rules.

## Scope, privacy and boundaries

- The workbench and project host run locally. A remote provider receives only approved messages, files and context, and may charge for requests.
- Full permission still respects project trust, isolation, budgets, paths and protocol gates.
- A 1M model commonly offers 300k, 600k, 800k and 1M context presets. Settings value `0` follows the slider. `55.5k` means 55,500 tokens.
- Engineering candidates currently allow up to 16,384 files, 64 MiB per file and 512 MiB total including envelope metadata. Model, permission, isolation, memory and provider limits also apply.
- File conflicts, permission changes, failed checks and uncertain writes pause saving. The system does not replay them with a new request key.
- The workbench does not commit, push or publish to a remote without an explicit authorized flow.

Read the [Wiki home](docs/wiki/Home.md), [User Guide](docs/wiki/User-Guide.md), [Settings](docs/wiki/Settings.md), [Troubleshooting](docs/wiki/Troubleshooting.md), [SDK Guide](docs/wiki/SDK.md), [API Guide](docs/wiki/API.md) and [Extensions](docs/wiki/Extensions.md).

## Development

The repository is a TypeScript pnpm workspace. To follow one Super request, start with [message routing](product/composition/src/work-queue.ts), [team scheduling](product/composition/src/team-tasks.ts) and [project saving](product/composition/src/project-save.ts). The [Developer Guide](docs/wiki/Developer-Guide.md) covers package boundaries, protocol changes, tests and contribution flow.

| Command | Purpose |
| --- | --- |
| `pnpm run check:docs` | Check the phase documents and core specifications |
| `pnpm run check:wiki` | Check Wiki source links and fenced code |
| `pnpm run check:web` | Check workbench contracts, directory, tools and workspace behavior |
| `pnpm run test:web` | Build and run workbench tests |
| `pnpm run test:web-main` | Exercise Super, Worker, queues and Main replies |
| `pnpm run verify` | Run the broader local checks without paid model calls |

Before changing code, read [AGENTS.md](AGENTS.md), [dependencies](docs/architecture/DEPENDENCIES.md), [security](docs/architecture/SECURITY.md) and the [Developer Guide](docs/wiki/Developer-Guide.md).

## Roadmap and evidence

- [Phase 7](docs/roadmap/PHASE7.md)　local Web workbench
- [Phase 8](docs/roadmap/PHASE8.md)　shared workbench, ecosystem and desktop shell
- [Optimization branch](docs/roadmap/OPTIMIZATION.md)　cross-layer review and follow-up
- [Web acceptance](docs/acceptance/WEB.md)　workbench evidence and open platform boundaries
- [App acceptance](docs/acceptance/PHASE8-APP.md)　desktop candidate evidence
- [Ecosystem acceptance](docs/acceptance/PHASE8-ECOSYSTEM.md)　market and extension evidence

Historical records describe their measured environment. They do not turn simulated or single-platform evidence into a full platform or provider certification.

## License

[MIT License](LICENSE). You may use, modify, distribute and sell the software while retaining the copyright and permission notices. Third-party dependencies keep their own licenses.
