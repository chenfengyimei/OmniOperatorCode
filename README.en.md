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
  <a href="docs/showcase/README.md">Illustrated walkthrough</a> ·
  <a href="#development">Development</a>
</p>

Describe a change in **Super**. The main conversation assigns work, collects replies and summarizes the result. Open a **Worker** alongside it to inspect a file read, review a patch or ask a follow-up question.

![Super shows two assignments and a summary on the left. The inventory Worker shows the exact patch and a subagent report on the right.](docs/showcase/images/workbench.png)

*The screenshots use the local workbench with scripted model replies and a simulated executor. The project host saved the two files in a temporary directory. We ran the resulting functions separately in Chromium.*

## A bike-sharing dispatch example

Eight bike stations share a morning rush. Stations with fewer than four bikes need six. Donors must keep at least eight. Which bikes can move, and where should they go first?

Super assigned the inventory rules in `balance.js` to one Worker and the routing logic in `routes.js` to another. We asked the first Worker what happens at exactly four bikes, then checked the answer against the patch. Four stays put. Three needs three more.

[See the conversation and screenshots in Chinese](docs/showcase/README.md) · [Inspect both patches](docs/showcase/images/changes.png) · [Get the standalone demo](docs/showcase/baycycle.html)

Download `baycycle.html` and open it locally. The page embeds both saved functions in a separate map interface. Click **执行下一趟** to move the next batch of bikes. Select **车源不足** to try the shortage scenario. Four trips move six bikes and leave two stations three bikes short each. No setup, network connection or model key is needed for this example.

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

- Worker conversations retain their identity across related tasks. Temporary subagents can investigate and report back. They cannot edit files or delegate again.
- Project budgets control concurrent work, requests, token use and estimated cost. The defaults allow five concurrent Workers and five concurrent subagents per Worker. Temporary increases require approval.
- The composer exposes model and reasoning effort separately. The context slider has four positions. A custom value of `0` in Settings follows the slider. `55.5k` means 55,500 tokens.

## Scope and privacy

- The workbench runs locally. A remote provider receives approved messages, file contents and conversation context. Providers may charge for requests. Local model servers can also forward data. Never share the one-time launch file or expose the local port.
- Coding tasks require a dedicated execution environment. macOS ARM64 uses Lima/VZ, Windows x64 requires WSL2 with systemd, and Linux needs a dedicated engine. Initial setup may download dependencies. Chat is available independently.
- In an empty project, the first development turn creates one self-contained file under 3,600 bytes. Automatic multi-file tasks can target two to eight indexed JS/TS, Python or C/C++ files that share a compatible check. Syntax checks alone do not establish application correctness.
- If a write is uncertain, inspect the original operation before trying again. See the [workbench manual](docs/specifications/WEB.md), [platform evidence](docs/acceptance/WEB.md) and [known risks](docs/risks/REGISTER.md) in Chinese.

## Development

The TypeScript workspace separates the microkernel and protocols from execution, agent orchestration, model adapters and the React workbench. See the [source map](README.md#代码导览), [architecture rules](docs/architecture/DEPENDENCIES.md) and [contributor instructions](AGENTS.md).

| Command | Purpose |
| --- | --- |
| `pnpm run check:docs` | Check the documentation index and core specifications |
| `pnpm run test:web` | Build and run local workbench tests |
| `pnpm run web:build` followed by `pnpm run test:web-main` | Exercise Super and Worker flows with local fixtures and Playwright Chromium |
| `pnpm run verify` | Run the broader repository checks without paid model calls |

[Report an issue](https://github.com/chenfengyimei/OmniOperatorCode/issues) with your OS, launch command, mode, steps and expected result. Remove credentials, private paths and project content first. Pull requests with focused tests are welcome.

## License

[MIT License](LICENSE). Keep the copyright and permission notices in copies or substantial portions of the software. Third-party dependencies retain their own licenses.
