<h1 align="center">OmniOperatorCode</h1>

<p align="center"><strong>A local AI coding workbench for coordinating multiple agents</strong></p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-2563eb"></a>
  <a href="package.json"><img alt="Node.js 24.16.0" src="https://img.shields.io/badge/Node.js-24.16.0-38833d"></a>
  <a href="docs/roadmap/phase7/PLATFORMS.md"><img alt="Target platforms: Windows, macOS, Linux" src="https://img.shields.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-0078D6"></a>
  <a href="docs/architecture/OWA.md"><img alt="Architecture: OWA + ARCS" src="https://img.shields.io/badge/architecture-OWA%20%2B%20ARCS-8250df"></a>
  <a href="docs/roadmap/PHASE7.md"><img alt="Status: Preview" src="https://img.shields.io/badge/status-Preview-d97706"></a>
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-has-changed">What's new</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="docs/showcase/README.md">Illustrated walkthrough</a> ·
  <a href="#development">Development</a>
</p>

**OmniOperatorCode lets you keep working with the same team of AI coding agents across changes to a project.** Describe a goal in **Super**. The main conversation, **Main**, assigns modules to **Workers**. While they work, you can ask Main a question, change direction or open an individual Worker's conversation to inspect file reads, patches and checks.

The workbench builds on **a shared microkernel and a plugin architecture**. OWA schedules the current work. ARCS tracks long-term relationships between modules. The microkernel handles authorization and records execution. Each new change gets its own scope, file version checks and verification. The final reply shows which files reached your local project.

![Super shows two assignments and a summary on the left. The inventory Worker shows the exact patch and a subagent report on the right.](docs/showcase/images/workbench.png)

*The screenshots use the local workbench with scripted model replies and a simulated executor. The project host saved the two files in a temporary directory. We ran the resulting functions separately in Chromium.*

## What has changed

| Current local preview | [Earlier workbench](https://github.com/chenfengyimei/OmniOperatorCode/blob/8ca8a11b8e67e78e799058a16b7834ad63355217/docs/specifications/WEB.md#L19-L20) |
| --- | --- |
| **Parallel modules.** Name 2 to 8 eligible existing files. Workers handle independent modules in parallel and wait for prerequisites when needed. | One coding session with an optional reviewer |
| **Live steering.** Ask Main for an update or open a Worker's own chat and tool history. Steer the current task or queue the next one. | Assignments and reports in the main activity log |
| **Adjustable context.** Choose one of four window sizes or an exact token limit. Compression retains the task and pairs tool calls with results. | A [read-only estimate](https://github.com/chenfengyimei/OmniOperatorCode/blob/8ca8a11b8e67e78e799058a16b7834ad63355217/docs/specifications/WEB.md#L122) of context usage |
| **One approval.** With default permissions the host checks and saves approved edits. External changes pause the save. | Existing projects typically required separate steps to retest, review and save |

**Six modules in one run.** Main normally schedules up to five Workers at once. In a [browser test](docs/acceptance/WEB.md#预算中心与临时提额), Super received a request to bump six modules from version 1 to 2. The user approved a temporary increase for one turn. **All six Worker requests overlapped.** The test checked the saved contents of all six files and the Worker roster. The project limit stayed at five. Declining an increase lets the scheduler run batches under the existing limit.

The [test](scripts/web-main-ui.test.mjs) used Chromium, the local gateway, the scheduler and real file I/O in a temporary project. It simulated model responses and engineering checks. Actual latency and cost depend on the task and provider.

## Architecture

Three records answer different questions. A **task** states what this change must achieve. A **collaboration agreement** describes how modules and their owners work together. An **execution record** ties an action to its result. Keeping these records separate lets you return to a module in a new conversation and trace a particular result back to the code.

### Project coordination across conversations

[OWA](docs/architecture/OWA.md) gives each project one logical Main and one scheduler. Main interprets the request, proposes a plan and explains the result. The scheduler checks prerequisites, permissions and budgets before work starts. Main has no development tools of its own. After dispatch, it can answer follow-up questions in order while the Workers continue.

[ARCS](docs/architecture/ARCS.md) tracks roles, dependencies and versioned agreements between modules. Consider a bike-sharing app. Inventory and routing can evolve independently as long as both agree that a negative balance represents a shortage. Changing the sign convention affects the route planner too, even if both files still pass a syntax check.

The workbench's [Worker directory](product/composition/src/worker-directory.ts) tracks module ownership. A follow-up prefers the original Worker. Another conversation in the same trusted project can reuse that Worker's identity for a previously delivered module. Its messages, permissions and queue stay separate. Workers can delegate searches and approved checks to [temporary subagents](docs/specifications/WEB.md#worker-复用和临时子代理). Subagents report to their caller and cannot edit files or delegate further.

### From parallel proposals to a saved change

![Main assigns inventory and routing to separate Workers. Their proposed edits are combined and checked. The final reply shows the changes and checks alongside the host's save status.](docs/showcase/images/super-flow.svg)

1. **Start from a shared snapshot.** The [development team](product/composition/src/development-team.ts) works from the same file versions. Each Worker proposes exact replacements within its assigned files. Integration checks the original text, version and scope.
2. **Check the combined result.** Edits are applied to an isolated copy. A later edit invalidates earlier checks. In a [regression test](docs/acceptance/WEB.md#super-调度与结果回报), the request required ten nonempty lines. The host rejected nine even when the simulated tool reported success.
3. **Report what actually happened.** [Main](product/composition/src/main-report.ts) summarizes the request, Worker reports, verified file list and checks. The interface marks a file as saved only after [the local host](product/composition/src/project-save.ts) confirms the write. File and check details remain available if the summary fails.

**What if you close the browser?** Approved work can [continue through checks and saving](docs/acceptance/WEB.md#本轮修改和保存) while the local project service runs. If an approval response is lost, the workbench looks up the original decision. An uncertain write pauses further writes to avoid applying a change twice.

### One microkernel, multiple extension points

The microkernel splits identity, authorization, resource ownership, execution, auditing and recovery across [16 responsibilities](docs/specifications/MICROKERNEL.md) and [20 core protocols](docs/protocols/GOVERNANCE.md). The UI, model adapters and coding tools live outside the kernel. New tools can reuse its permission checks, request deduplication and recovery logic.

The browser reaches the project host through a [local gateway](docs/roadmap/phase7/ARCHITECTURE.md) and never holds host credentials. The host chooses trusted implementations. [Extension protocols](docs/protocols/extensions/README.md) cover plugin versions, dependencies, lifecycle and tool bindings. Plugins declare the permissions they need. The kernel checks the actual grants.

- **Models.** The [Agent Runtime](docs/architecture/RUNTIME.md) manages sessions, context, tool calls and usage. Each call can be traced to its step and operation. If a connection drops and usage is unclear, the reservation stays in place. Reopening the conversation does not resend the request.
- **Execution environments.** The [isolation layer](docs/architecture/EXECUTION.md) manages working copies, processes and resource limits. If required protections are unavailable, coding stops and Chat remains available.
- **Tools.** The host wires in capabilities through [public interfaces](docs/specifications/KERNEL_BASELINE.md#稳定边界). Callers use an SDK client bound to their identity. A [read-only extension example](tests/integration/extension.test.ts) uses just the protocols, composition and SDK packages. Its mock backend demonstrates permission-based discovery, input validation and a single execution for repeated submissions with the same key.

## A bike-sharing dispatch example

Eight bike stations share a morning rush. Stations with fewer than four bikes need six. Donors must keep at least eight. Which bikes can move, and where should they go first?

Super assigned the inventory rules in `balance.js` to one Worker and the routing logic in `routes.js` to another. We asked the first Worker what happens at exactly four bikes and checked the answer against the patch. The two files gained **20 lines and lost 2**.

| Bikes at a station | `balance.js` returns | How `routes.js` responds |
| --- | --- | --- |
| 3 | `-3` | Request three more to reach six |
| 4 | `0` | Leave the inventory alone |
| 9 | `1` | Offer one bike and keep eight |

[See the conversation and screenshots in Chinese](docs/showcase/README.md) · [Inspect both patches](docs/showcase/images/changes.png) · [Get the standalone demo](docs/showcase/baycycle.html)

Download `baycycle.html` and open it locally. The page embeds both saved functions in a separate map interface. Click **执行下一趟** to move the next batch. With ample supply, four trips move all 12 bikes needed. Select **车源不足** to try the shortage scenario. Four trips move six bikes and leave two stations three bikes short each. No setup, network connection or model key is needed for this example.

![The BayCycle example with eight stations and four planned transfers](docs/showcase/images/baycycle.png)

## Quick start

This is a **source preview**. Install Git, [Node.js 24.16.0](.node-version) and [pnpm 11.25.0](package.json). These commands create a separate empty project next to the checkout.

```sh
git clone https://github.com/chenfengyimei/OmniOperatorCode.git
cd OmniOperatorCode
pnpm install --frozen-lockfile --ignore-scripts
mkdir ../omni-demo
pnpm start --project ../omni-demo
```

A clean install may warn that pnpm cannot create the `omnicode` command because `interfaces/cli/dist/index.js` does not exist yet. If installation otherwise succeeded, continue with `pnpm start`. It builds the workbench on first launch.

1. Confirm the project directory in the local trust prompt. If the terminal asks instead, check the path, type `trust` and open the one-time link on the same computer. Keep the launch terminal open.
2. Select **Connect model** in the composer. Configure a provider such as DeepSeek with your own key, or enter the port and model ID for a running Ollama, LM Studio or vLLM server. You can change the interface language in Settings.
3. In **Super**, try “Build a self-contained personal homepage titled Spring Bookshelf with three book recommendations.” Review the scope before approving.
4. Inspect the resulting diff and open `index.html` in your project. Git commits and pushes are separate decisions.

Run `pnpm start` in the repository root to open the checkout itself. Use `pnpm run desktop` for a desktop window or `pnpm run cli` for terminal chat. Type `stop` in the original launch terminal to close the web gateway.

## Working modes

| Mode | When to use it | During a run |
| --- | --- | --- |
| **Super** | Coordinate multiple modules or continue work with an existing Worker | Ask Main for an update or send a correction while Workers continue |
| **Work** | Work directly with a coding agent | Queue multiple requests, reorder them or steer an eligible job at its next opportunity |
| **Chat** | Discuss requirements or explain pasted code | No delegation, tools or project edits |

Super is the initial default. Once the first message is accepted, a Super conversation stays in Super. Other conversations can switch between Work and Chat.

- In the original Super conversation, type `@worker:` followed by the first eight characters of a Worker ID to target that Worker. [Steering](docs/specifications/WEB.md#运行中发送消息) takes effect at the next eligible step and leaves submitted tool calls running.
- The [budget center](docs/specifications/WEB.md#预算中心) defaults to five concurrent Workers and five concurrent subagents per Worker. Dispatch, research, development and reporting share 12 model requests per turn. A temporary concurrency increase leaves request, token and spending limits unchanged.
- Reasoning effort follows the provider's available levels when known. For a 1M model, the [context slider](docs/specifications/WEB.md#草稿和上下文) offers 300k, 600k, 800k and 1M. A custom value of `0` in Settings follows the slider. `55.5k` means 55,500 tokens.

## Scope and privacy

- The workbench runs locally. A remote provider receives approved messages, file contents and conversation context. Providers may charge for requests. Local model servers can also forward data. Never share the one-time launch file or expose the local port.
- Coding tasks require a dedicated execution environment. macOS ARM64 uses Lima/VZ, Windows x64 requires WSL2 with systemd, and Linux needs a dedicated engine. Initial setup may download dependencies. Chat is available independently.
- In an empty project, the first development turn creates one self-contained file. Automatic multi-file tasks can target two to eight indexed JS/TS, Python or C/C++ files that share a compatible check. Workers can read files in pages and apply successive edits. Each file can contain up to 1 MiB, with a 4 MiB limit on the serialized candidate including metadata. Syntax checks alone do not establish application correctness.
- If a write is uncertain, inspect the original operation before trying again. See the [workbench manual](docs/specifications/WEB.md), [platform evidence](docs/acceptance/WEB.md) and [known risks](docs/risks/REGISTER.md) in Chinese.

## Development

To follow a Super request through the TypeScript workspace, start with [message routing](product/composition/src/work-queue.ts), [team scheduling](product/composition/src/team-tasks.ts) and [saving files](product/composition/src/project-save.ts). See the [source map](README.md#代码导览), [architecture rules](docs/architecture/DEPENDENCIES.md) and [contributor instructions](AGENTS.md).

**You can test the layers independently.** A [scheduling test](docs/acceptance/PHASE4-OPTIMIZATION.md) requires four reads, four edits and one check. With only eight tool calls available, the scheduler detects the shortfall before any model request. A [coding extension test](docs/acceptance/PHASE5-OPTIMIZATION.md) previews two edits at opposite ends of a 5,000-line Unicode file, preserving the byte order mark and line endings. This is a standalone patch preview. The workbench's file limits still apply.

| Command | Purpose |
| --- | --- |
| `pnpm run check:docs` | Check the documentation index and core specifications |
| `pnpm run test:web` | Build and run local workbench tests |
| `pnpm run web:build` followed by `pnpm run test:web-main` | Exercise Super and Worker flows with local fixtures and Playwright Chromium |
| `pnpm run verify` | Run the broader repository checks without paid model calls |

[Report an issue](https://github.com/chenfengyimei/OmniOperatorCode/issues) with your OS, launch command, mode, steps and expected result. Remove credentials, private paths and project content first. Pull requests with focused tests are welcome.

## License

[MIT License](LICENSE). Keep the copyright and permission notices in copies or substantial portions of the software. Third-party dependencies retain their own licenses.
