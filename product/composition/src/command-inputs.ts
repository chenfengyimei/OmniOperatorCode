import type { WorkspaceItem } from '@omnioperator/pd-contracts';
import {
  commandDirectory,
  excludedCommandPath,
  executionDeclined,
  toolchainRequest,
} from './command-request.js';
import { maxBuildFileBytes, nodeLauncher, testEntry } from './build-files.js';
import { checkable, requestBody } from './build-target.js';
import { versionProbe } from './fixed-probes.js';

const scriptFile =
  /(?:^|\/)(?:package\.json|Makefile|CMakeLists\.txt|go\.(?:mod|sum|work)|Cargo\.(?:toml|lock)|pyproject\.toml|pytest\.ini|[^/]+\.(?:cmake|sh|bash|zsh|ps1|psm1|psd1|cmd|bat))$/i;
// Build descriptions may be needed before there is executable code.
// Never include local settings.xml, gradle.properties or package caches.
const jvmBuild =
  /(?:^|\/)(?:pom\.xml|(?:build|settings)\.gradle(?:\.kts)?|gradle\.lockfile|libs\.versions\.toml)$/i;
const nativeBuild = /(?:^|\/)(?:GNUmakefile|CMakePresets\.json|[^/]+\.(?:ninja|mk))$/i;
const nativeHeader = /\.(?:h|hh|hpp|hxx|inc|inl)$/i;
const supportFile =
  /(?:^|\/)(?:package-lock\.json|pnpm-(?:workspace|lock)\.yaml|tsconfig(?:\.\w+)?\.json|README\.md|[^/]+\.(?:jsx|tsx|vue|svelte|scss))$/i;
function commandFile(name: string) {
  return (
    !excludedCommandPath.test(name) &&
    (checkable.test(name) ||
      scriptFile.test(name) ||
      jvmBuild.test(name) ||
      nativeBuild.test(name) ||
      nativeHeader.test(name) ||
      supportFile.test(name))
  );
}

// Select inputs, never construct a command from chat text. A launcher's
// imports need not appear in the message. Treat script invocations like
// package tasks even when the path uses Windows separators or quotes.
function invokesScript(text: string) {
  return (
    /(?:\b(?:bash|sh|zsh|source|cmd|powershell|pwsh|node|python3?)(?:\.exe)?[ \t]+(?:[-/][\w-]+[ \t]+)*|^\/(?:run|shell|bash|powershell)[ \t]+(?:&[ \t]+)?|(?:运行|执行|调用)[ \t]+)(?:"[^"\r\n]*|'[^'\r\n]*|[^\s"';&|]+)\.(?:sh|bash|zsh|ps1|cmd|bat|[cm]?[jt]s|py)(?=$|[\s"'，。；、;&|])/i.test(
      text,
    ) ||
    /\b(?:node(?:\.exe)?\s+--run\b|(?:npm|pnpm|yarn)\s+(?:run|test|build|start)\b|(?:cargo|go)\s+(?:check|test|build|run)\b|(?:make|cmake|ctest|ninja|mvn|gradle|javac|pytest)\b)/i.test(
      text,
    )
  );
}

// Development jobs keep their original targets and test selection. Only
// the read-only launchers and manifests join the approved snapshot. Do not
// turn unrelated sources or test suites into mandatory unit checks.
export function scriptInputs(message: string, index: WorkspaceItem[], readable: (name: string) => boolean) {
  const text = requestBody(message);
  if (
    !/(?:运行|执行|调用|跑|验证|测试|\b(?:run|execute|invoke|test|verify)\b)/i.test(text) ||
    executionDeclined(text) ||
    !invokesScript(text)
  )
    return [];
  const normalized = text.replaceAll('\\', '/');
  const node = /\b(?:node(?:\.exe)?|npm|pnpm|yarn|bash|sh|zsh|cmd|powershell|pwsh)\b/i.test(text);
  const jvm = /\b(?:javac?|mvn|gradle)\b/i.test(text);
  const native = /\b(?:make|cmake|ctest|ninja)\b/i.test(text);
  const python = /\b(?:python3?|pytest)\b/i.test(text);
  return index
    .filter(({ file }) => {
      if (excludedCommandPath.test(file) || !readable(file)) return false;
      if (scriptFile.test(file)) return true;
      if (jvm && jvmBuild.test(file)) return true;
      if (native && (nativeBuild.test(file) || nativeHeader.test(file))) return true;
      if (node && nodeLauncher.test(file)) return true;
      if (testEntry.test(file)) return false;
      // Keep launcher imports in scripts/ or tools/ and explicit entry points
      // read-only. Do not pull in unrelated programs or test suites.
      const entry = /(?:^|\/)(?:scripts?|tools?)\//i.test(file) || normalized.includes(file);
      return entry && ((node && /\.[cm]?js$/i.test(file)) || (python && /\.py$/i.test(file)));
    })
    .map(({ file }) => file);
}

// A package, script or test can run before there is an editable entry.
// Arbitrary data files and documentation alone do not grant this capability.
export function hasCommandInputs(index: WorkspaceItem[]) {
  return index.some(
    ({ file, size }) =>
      size > 0 &&
      size <= maxBuildFileBytes &&
      (!/\.(?:md|txt)$/i.test(file) || /(?:^|\/)CMakeLists\.txt$/.test(file)) &&
      commandFile(file),
  );
}

export function commandInputs(
  message: string,
  files: string[],
  automatic: boolean,
  index: WorkspaceItem[],
  readable: (name: string) => boolean,
) {
  if (toolchainRequest(message) || versionProbe(message)) return [];
  if (!automatic) return files.slice();
  const text = requestBody(message);
  // A binary version probe doesn't need to disclose the project's
  // default entry point or any inferred sources to an execution peer.
  const probe =
    /^(?:(?:请|帮我|只|运行|执行|查询|查看|显示|\/run|\/shell|\/bash|\/powershell|run|please|check)\s*)*(?:node|tsc|python3?|pip3?|go|rustc|cargo|cmake|ctest|make|ninja|gcc|g\+\+|javac?|javap|jar|mvn|gradle|curl|zip|unzip|npx|npm|pnpm|yarn|git|bash|zsh|pwsh|powershell|rg|jq|tree)\s+(?:--?version|-v|版本|version)[。？！?!]?$/i.test(
      text,
    );
  const normalized = text.replaceAll('\\', '/');
  const selected = new Set(probe ? [] : files);
  const directory = !probe && commandDirectory(text);
  // Public indexed sources only. A shell never gets a workspace mount,
  // local packages, Git data, user profiles or an inferred write scope.
  const project =
    !probe &&
    (invokesScript(text) ||
      /(?:全项目|整个项目|所有文件|项目目录|全仓|项目结构|项目文件|project files|workspace files|project tree|\bnode(?:\.exe)?\s+--test\b|\bpython3?\s+-m\s+(?:pytest|unittest)\b|\btsc\b|\bgo\s+(?:build|test|list|run)\b|\b(?:npm|pnpm|yarn|npx|pytest|cargo|cmake|ctest|make|rg|find|tree|grep|ls|dir|Get-ChildItem)\b)/i.test(
        text,
      ));
  for (const item of probe ? [] : index) {
    const name = item.file;
    if (selected.has(name) || !readable(name) || !commandFile(name)) continue;
    if (
      project ||
      (directory && name.startsWith(directory + '/')) ||
      normalized.includes(name) ||
      text.includes(name.split('/').at(-1) ?? name)
    )
      selected.add(name);
  }
  return [...selected];
}
