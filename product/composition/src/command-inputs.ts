import { publicPath } from '@omnioperator/product-core';
import type { WorkspaceItem } from '@omnioperator/pd-contracts';
import {
  commandDirectory,
  directScript,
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
const nodeManifest =
  /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-(?:workspace|lock)\.yaml|[jt]sconfig(?:\.[\w.-]+)?\.json)$/i;
const supportFile = /(?:^|\/)(?:README\.md|[^/]+\.(?:vue|svelte|scss))$/i;
function commandFile(name: string) {
  return (
    !excludedCommandPath.test(name) &&
    (checkable.test(name) ||
      scriptFile.test(name) ||
      jvmBuild.test(name) ||
      nativeBuild.test(name) ||
      nativeHeader.test(name) ||
      nodeManifest.test(name) ||
      supportFile.test(name))
  );
}

// Select inputs, never construct a command from chat text. A launcher's
// imports need not appear in the message. Treat script invocations like
// package tasks even when the path uses Windows separators or quotes.
function invokesScript(text: string) {
  return (
    directScript(text) ||
    /(?:\b(?:bash|sh|zsh|source|cmd|powershell|pwsh|node|python3?)(?:\.exe)?[ \t]+(?:[-/][\w-]+[ \t]+)*|^\/(?:run|shell|bash|powershell)[ \t]+(?:&[ \t]+)?|(?:运行|执行|调用|跑|\b(?:run|execute))[ \t]+[\x60"']?(?:&[ \t]+)?)(?:"[^"\r\n]*|'[^'\r\n]*|[^\s"';&|]+)\.(?:sh|bash|zsh|ps1|cmd|bat|[cm]?[jt]s|py)(?=$|[\s\x60"'，。；、;&|,!]|\.(?=\s|$))/i.test(
      text,
    ) ||
    /\b(?:node(?:\.exe)?\s+--run\b|(?:npm|pnpm|yarn)\s+(?:run|test|build|start)\b|(?:cargo|go)\s+(?:check|test|build|run)\b|(?:make|cmake|ctest|ninja|mvn|gradle|javac|pytest)\b)/i.test(
      text,
    )
  );
}

// Treat a compiler plus source argument as a build, not a bare mention
// of the compiler in a message or a version-only call.
function compilerInputs(text: string) {
  const invocation =
    /(?:^|运行|执行|调用|跑|\b(?:run|execute|invoke|shell|bash|powershell)\b)[ \t]*(g\+\+|gcc|c\+\+|cc|clang(?:\+\+)?|rustc)[ \t]+([^\r\n;&|]+)/i.exec(
      text,
    );
  const args = invocation?.[2];
  if (!args) return;
  if (invocation[1]?.toLowerCase() === 'rustc')
    return /\.rs(?:$|[\s"'，。；、])/i.test(args) ? 'rust' : undefined;
  if (/\.(?:c|cc|cpp|cxx)(?:$|[\s"'，。；、])/i.test(args)) return 'native';
  return;
}

// Only a literal, single source operand can select a subtree. No shell
// interpretation, glob expansion or filesystem access occurs here.
function archiveSource(text: string) {
  const line = text.replace(/^(?:\/(?:run|shell|bash|powershell)|运行|执行|run|execute)[ \t]+/i, '');
  const args = /^(omni-pack|tar(?:\.exe)?[ \t]+-?c[zjvJ]*f|zip[ \t]+-[qr]*r[q]*)[ \t]+(.+)$/i.exec(line);
  if (!args) return;
  const words = /^("[^"]+"|'[^']+'|[^\s'"]+)[ \t]+("[^"]+"|'[^']+'|[^\s'"]+)$/.exec(args[2] ?? '');
  if (!words) return;
  const paths = words.slice(1).map((word) =>
    word
      .replace(/^(["'])(.*)\1$/, '$2')
      .replaceAll('\\', '/')
      .replace(/^\.\//, '')
      .replace(/\/$/, ''),
  );
  if (args[1]?.toLowerCase() !== 'omni-pack') paths.reverse();
  const [src, dest] = paths;
  if (!src || !dest || !/\.(?:zip|tar|tgz|tar\.gz)$/i.test(dest)) return;
  if (
    paths.some(
      (path) =>
        !/^[\p{L}\p{M}\p{N} _.\-/]+$/u.test(path) ||
        (path !== '.' && (!publicPath(path) || excludedCommandPath.test(path + '/'))),
    )
  )
    return;
  return src;
}

// Development jobs keep their original targets and test selection. Only
// the read-only launchers and manifests join the approved snapshot. Do not
// turn unrelated sources or test suites into mandatory unit checks.
export function scriptInputs(message: string, index: WorkspaceItem[], readable: (name: string) => boolean) {
  const text = requestBody(message);
  const compiler = compilerInputs(text);
  if (
    !/(?:运行|执行|调用|跑|验证|测试|\b(?:run|execute|invoke|test|verify)\b)/i.test(text) ||
    executionDeclined(text) ||
    (!compiler && !invokesScript(text))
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
      if (compiler === 'native' && nativeHeader.test(file)) return true;
      if (compiler === 'rust' && /[.]rs$/i.test(file)) return true;
      if (scriptFile.test(file)) return true;
      if (jvm && jvmBuild.test(file)) return true;
      if (native && (nativeBuild.test(file) || nativeHeader.test(file))) return true;
      if (node && (nodeLauncher.test(file) || nodeManifest.test(file))) return true;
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
    /^(?:(?:请|帮我|只|运行|执行|查询|查看|显示|\/run|\/shell|\/bash|\/powershell|run|please|check)\s*)*(?:node|tsc|python3?|pip3?|go|rustc|cargo|cmake|ctest|make|ninja|gcc|g\+\+|cc|c\+\+|clang(?:\+\+)?|javac?|javap|jar|mvn|gradle|curl|zip|unzip|npx|npm|pnpm|yarn|git|bash|zsh|pwsh|powershell|rg|jq|tree)\s+(?:--?version|-v|版本|version)[。？！?!]?$/i.test(
      text,
    );
  const normalized = text.replaceAll('\\', '/');
  const archive = archiveSource(text);
  const compiler = compilerInputs(text);
  const selected = new Set(probe || archive ? [] : files);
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
    if (archive) {
      if (archive === '.' || name === archive || name.startsWith(archive + '/')) selected.add(name);
      continue;
    }
    if (
      project ||
      (compiler === 'native' && (nativeHeader.test(name) || /\.(?:c|cc|cpp|cxx)$/i.test(name))) ||
      (compiler === 'rust' && /\.rs$/i.test(name)) ||
      (directory && name.startsWith(directory + '/')) ||
      normalized.includes(name) ||
      text.includes(name.split('/').at(-1) ?? name)
    )
      selected.add(name);
  }
  return [...selected];
}
