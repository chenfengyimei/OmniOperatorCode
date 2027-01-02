import type { WorkspaceItem } from '@omnioperator/pd-contracts';
import type { BuildOptions } from '@omnioperator/wb-contracts';
import { checkable, maxBuildFileBytes, starterProject, testEntry } from './build-files.js';
import { plainName } from './build-target.js';
import { hasCommandInputs } from './command-inputs.js';
import { scriptEngine } from './script-check.js';

export function scriptSupported(file: string, platform: BuildOptions['platform']) {
  const engine = scriptEngine(file);
  return (
    !engine ||
    (platform !== 'other' && engine === (platform === 'windows' ? 'windows-powershell' : 'linux-bash'))
  );
}
// Windows AppContainer only carries the bundled Node/TypeScript runtime.
// A compiler absent from the current peer cannot be its default check.
export function supportedEntry(file: string, platform: BuildOptions['platform']) {
  return (
    scriptSupported(file, platform) &&
    !(platform === 'windows' && /\.(?:py|java|c|cc|cpp|cxx|go|rs)$/i.test(file))
  );
}
// Prefer a source entry over a launcher. Only its fixed check may run.
function entry(items: WorkspaceItem[], platform: BuildOptions['platform']) {
  let best = -1,
    score = -1;
  for (const [i, item] of items.entries()) {
    const name = item.file;
    if (
      item.size > maxBuildFileBytes ||
      !checkable.test(name) ||
      !supportedEntry(name, platform) ||
      (/\.txt$/i.test(name) && (!plainName(name) || /^(?:readme|licen[cs]e)\./i.test(name))) ||
      testEntry.test(name) ||
      /(?:^|\/)(?:tests?|fixtures?|vendor|build|generated|out)\/|(?:\.d|\.config|_test)\.[^/]+$/i.test(name)
    )
      continue;
    const rank =
      Number(item.size > 0) * 32 +
      (scriptEngine(name) ? 0 : /\.txt$/i.test(name) ? 8 : 16) +
      Number(/(?:^|\/)src\//.test(name)) * 4 +
      Number(/(?:^|\/)(?:index|main|app|server|lib)\.[^/]+$/i.test(name)) * 2 +
      Number(!name.includes('/'));
    if (rank > score) {
      score = rank;
      best = i;
    }
  }
  return best;
}

// Preserve the preferred editable source. If only project tools exist,
// bind an empty selection and choose the command inputs at approval time.
export function automaticEntry(
  items: WorkspaceItem[],
  platform: BuildOptions['platform'],
  previous?: number | null,
) {
  if (starterProject(items)) return 'starter';
  if (previous != null) {
    const saved = items[previous];
    if (saved && supportedEntry(saved.file, platform)) return previous;
  }
  const file = entry(items, platform);
  return file >= 0 ? file : hasCommandInputs(items) ? 'starter' : 'empty';
}
