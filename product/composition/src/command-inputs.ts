import type { WorkspaceItem } from '@omnioperator/pd-contracts';
import { toolchainRequest } from './agent-capabilities.js';
import { maxBuildFileBytes } from './build-files.js';
import { checkable, requestBody } from './build-target.js';
import { versionProbe } from './fixed-probes.js';

const excluded = /(?:^|\/)(?:node_modules|vendor|dist|build|out|generated|\.[^/]+)\//;
const supportFile =
  /(?:^|\/)(?:package(?:-lock)?\.json|pnpm-(?:workspace|lock)\.yaml|tsconfig(?:\.\w+)?\.json|Makefile|go\.(?:mod|sum|work)|Cargo\.(?:toml|lock)|pyproject\.toml|pytest\.ini|README\.md|[^/]+\.(?:jsx|tsx|vue|svelte|scss|h|hpp|hxx|cmake|sh|zsh|ps1|cmd|bat))$/i;
function commandFile(name: string) {
  return !excluded.test(name) && (checkable.test(name) || supportFile.test(name));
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
    /^(?:(?:请|帮我|只|运行|执行|查询|查看|显示|\/run|\/shell|run|please|check)\s*)*(?:node|tsc|python3?|pip3?|go|rustc|cargo|cmake|ctest|gcc|g\+\+|javac?|npm|pnpm|yarn|git|bash|zsh|pwsh|powershell|rg|jq|tree)\s+(?:--?version|-v|版本|version)[。？！?!]?$/i.test(
      text,
    );
  const selected = new Set(probe ? [] : files);
  // Public indexed sources only. A shell never gets a workspace mount,
  // local packages, Git data, user profiles or an inferred write scope.
  const project =
    !probe &&
    /(?:全项目|整个项目|所有文件|项目目录|全仓|项目结构|项目文件|project files|workspace files|project tree|\bnode(?:\.exe)?\s+--(?:run|test)\b|\bpython3?\s+-m\s+(?:pytest|unittest)\b|\btsc\b|\bgo\s+(?:build|test|list|run)\b|\b(?:npm|pnpm|yarn|npx|pytest|cargo|cmake|ctest|make|rg|find|tree|grep|ls|dir|Get-ChildItem)\b)/i.test(
      text,
    );
  for (const item of probe ? [] : index) {
    const name = item.file;
    if (selected.has(name) || !readable(name) || !commandFile(name)) continue;
    if (project || text.includes(name) || text.includes(name.split('/').at(-1) ?? name)) selected.add(name);
  }
  return [...selected];
}
