import { hash, must, treeDigest, type FileEntry } from '@omnioperator/cp-core';
import { validate, type TestSuite } from '@omnioperator/cp-contracts';
import { discover } from './index.js';

const markers = new Map([
  ['pytest.ini', 'pytest'],
  ['go.mod', 'go'],
  ['Cargo.toml', 'cargo'],
  ['CMakeLists.txt', 'ctest'],
  ['pom.xml', 'maven'],
  ['build.gradle', 'gradle'],
  ['build.gradle.kts', 'gradle'],
]);
function detect(path: string, text: string): string[] {
  const name = path.split('/').at(-1) ?? '';
  const marker = markers.get(name);
  if (marker) return [marker];
  if (/^vitest\.config\.[cm]?[jt]s$/.test(name)) return ['vitest'];
  if (/^jest\.config\.[cm]?[jt]s$/.test(name)) return ['jest'];
  if (/^playwright\.config\.[cm]?[jt]s$/.test(name)) return ['playwright'];
  if (name === 'pyproject.toml' && /^\s*\[tool\.pytest(?:\.ini_options)?\]\s*$/m.test(text))
    return ['pytest'];
  if (name !== 'package.json') return [];
  let pkg: unknown;
  try {
    pkg = JSON.parse(text);
  } catch {
    throw Error('INVALID_MANIFEST');
  }
  must(pkg && typeof pkg === 'object' && !Array.isArray(pkg), 'INVALID_MANIFEST');
  const found = new Set<string>();
  for (const key of ['dependencies', 'devDependencies']) {
    const deps = (pkg as Record<string, unknown>)[key];
    if (deps === undefined) continue;
    must(deps && typeof deps === 'object' && !Array.isArray(deps), 'INVALID_MANIFEST');
    for (const lib of ['jest', 'vitest', 'mocha', '@playwright/test'])
      if (Object.hasOwn(deps, lib)) found.add(lib === '@playwright/test' ? 'playwright' : lib);
  }
  const scripts = (pkg as Record<string, unknown>)['scripts'];
  const command =
    scripts && typeof scripts === 'object' ? (scripts as Record<string, unknown>)['test'] : undefined;
  if (typeof command === 'string' && /^node\s+--test(?:\s|$)/.test(command)) found.add('node');
  return [...found].sort();
}

/** Repository text is advisory. Every executable command must come from the trusted registry. */
export function discoverSuites(
  files: readonly FileEntry[],
  catalog: readonly TestSuite[],
  current: () => string,
) {
  const snapshot = structuredClone(files),
    digest = treeDigest(snapshot);
  must(current() === digest, 'STALE');
  const trusted = catalog.map((s) => validate('cp20', s));
  must(new Set(trusted.map((s) => s.id)).size === trusted.length, 'CONFLICT');
  const signals = snapshot
    .flatMap(([path, body]) => detect(path, body).map((framework) => ({ path, framework })))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const matches = (path: string, framework: string) =>
    trusted.filter(
      (s) => s.framework === framework && (s.command.cwd === '.' || path.startsWith(s.command.cwd + '/')),
    );
  const ids = new Set<string>(),
    unresolved: string[] = [];
  for (const { path, framework } of signals) {
    const items = matches(path, framework);
    if (!items.length) unresolved.push(path + '#' + framework);
    for (const s of items) ids.add(s.id);
  }
  const tests = discover(snapshot.map(([path]) => path));
  must(current() === digest, 'STALE');
  return {
    digest,
    tests,
    signals,
    suites: [...ids].sort(),
    unresolved,
    catalogDigest: hash(trusted.map((s) => hash(s))),
  };
}
