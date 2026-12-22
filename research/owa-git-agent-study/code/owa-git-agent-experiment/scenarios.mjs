import { findScenario } from './contract.mjs';

function mapOf(files) {
  return new Map(files.map(([path, body]) => [path, body]));
}

function entries(files) {
  return [...files.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function applyChange(base, change) {
  const files = mapOf(base);
  files.set(change.path, change.body);
  return entries(files);
}

export function createFixture(id, seed) {
  const scenario = findScenario(id);
  const base = [
    ['src/service.ts', 'export const value = "base";\n'],
    ['README.md', '# synthetic project\n'],
  ];
  let current = applyChange(base, scenario.workA);
  let incoming = applyChange(base, scenario.workB);
  if (id === 'S1-module-neighbors') {
    const source = [['src/service.ts', 'one\ntwo\nthree\n']];
    current = applyChange([...base.filter(([path]) => path !== 'src/service.ts'), ...source], {
      path: 'src/service.ts',
      body: 'ONE\ntwo\nthree\n',
    });
    incoming = applyChange([...base.filter(([path]) => path !== 'src/service.ts'), ...source], {
      path: 'src/service.ts',
      body: 'one\ntwo\nTHREE\n',
    });
  }
  return {
    ...scenario,
    seed,
    repository: 'synthetic-repository',
    target: 'refs/heads/main',
    remotes: ['origin'],
    allowedPaths: ['src'],
    base,
    current,
    incoming,
    baseLabel: `base-${seed}`,
    workARef: `refs/heads/task-workA-${seed}`,
    workBRef: `refs/heads/task-workB-${seed}`,
  };
}

export function listFixtureIds() {
  return [
    'S0-clean',
    'S1-module-neighbors',
    'S2-file-conflict',
    'S3-stale-target',
    'S4-lost-ack',
    'S5-unauthorized-path',
    'S6-restart-recovery',
  ];
}
