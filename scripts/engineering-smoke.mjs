import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { openTree } from '@omnioperator/cp-core';
import { languageSession } from '@omnioperator/cp-intelligence';
import { selectTests } from '@omnioperator/test-governance';
import { codingManifest } from '@omnioperator/coding-pack';
import { openEngineeringLedger } from '@omnioperator/engineering-host';
const baseline = process.argv.includes('--baseline');
const samples = baseline ? 9 : 1;
const rss = process.memoryUsage().rss;
const groups = new Map();
const path = 'src/math.ts';
const suite = {
  id: 'unit',
  framework: 'node',
  modules: ['math'],
  command: {
    program: 'node',
    args: ['test.mjs'],
    cwd: '.',
    timeoutMs: 1000,
    environmentRefs: [],
    shell: false,
  },
};
function measure(label, fn) {
  const start = performance.now();
  const result = fn();
  if (!groups.has(label)) groups.set(label, []);
  groups.get(label).push(performance.now() - start);
  return result;
}
for (let n = 0; n < samples; n++) {
  const files = Array.from({ length: 32 }, (_, i) => [
    'src/f' + i + '.ts',
    'export const f' + i + ' = ' + i + ';',
  ]);
  files.push([path, 'export const add = (a:number,b:number) => a-b;']);
  const candidate = measure('observe-edit', () => {
    const tree = openTree('workspace', 'actor', files, () => true);
    const edits = [
      { kind: 'edit', value: { path, expected: tree.observe(path).digest, before: 'a-b', after: 'a+b' } },
    ];
    const preview = tree.preview('edit', edits);
    assert.equal(tree.commit('edit', edits, 1, preview.digest), preview.candidate);
    return preview;
  });
  measure('typescript', () => {
    const l = languageSession('workspace', candidate.files, () => candidate.candidate);
    try {
      assert.equal(l.symbols(path)[0].symbol, 'add');
      assert.equal(l.diagnostics(path).length, 0);
    } finally {
      l.close();
    }
  });
  measure('test-selection', () => {
    const plan = selectTests(
      candidate.candidate,
      [path],
      [{ id: 'math', roots: ['src'], dependsOn: [] }],
      [suite],
    );
    assert.deepEqual(plan.suites, ['unit']);
  });
  measure('ledger', () => {
    const j = openEngineeringLedger('project', 'owner');
    try {
      j.check('workspace', candidate.prior);
      j.checkpoint();
    } finally {
      j.close();
    }
  });
}
assert.equal(codingManifest().contributions.filter((c) => c.kind === 'domain').length, 2);
if (baseline) {
  const milliseconds = {};
  for (const [k, rows] of groups) {
    rows.sort((a, b) => a - b);
    milliseconds[k] = Object.fromEntries(
      [50, 95, 99].map((q) => ['p' + q, Number(rows[Math.ceil((q * samples) / 100) - 1].toFixed(3))]),
    );
  }
  console.log(
    JSON.stringify({
      samples,
      files: 33,
      milliseconds,
      rssBefore: rss,
      rssAfter: process.memoryUsage().rss,
      models: 0,
      externalOperations: 0,
    }),
  );
} else console.log('Coding smoke passed: observation, edit, compiler, test selection and ledger');
