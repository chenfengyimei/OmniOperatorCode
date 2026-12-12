import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { openTree, hash, bindScope, treeDigest } from '@omnioperator/cp-core';
import { languageSession } from '@omnioperator/cp-intelligence';
import { selectTests, fingerprint, evaluate } from '@omnioperator/test-governance';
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
  // Paired observations use identical inputs, edit and final oracle. Rotate order to share warm-up costs.
  const arms = ['tree', 'scoped', 'journaled', 'governed'];
  const before = [[path, 'export const a=1;']],
    after = [[path, 'export const a=2;']];
  const expected = treeDigest(after);
  for (let n = 0; n < samples; n++) {
    for (let j = 0; j < arms.length; j++) {
      const level = (j + n) % arms.length;
      measure('paired-' + arms[level], () => {
        const access = {
          actor: 'author',
          project: 'p',
          workspace: 'ws',
          assignment: 'job',
          generation: 1,
          revision: 1,
          expires: 100,
          read: ['src'],
          write: ['src'],
          tools: ['edit'],
          policy: 'fixed',
        };
        const tree = openTree('ws', 'author', before, (p) => p === path);
        const key = hash(['operation', n]);
        const changes = [
          { kind: 'edit', value: { path, expected: tree.observe(path).digest, before: '1', after: '2' } },
        ];
        const p = tree.preview(key, changes);
        if (level >= 1) {
          const scope = bindScope(
            access,
            () => 1,
            () => hash(access),
          );
          scope.authorize({ tool: 'edit', mode: 'write', paths: [path], inputDigest: p.digest });
        }
        const db = level >= 2 ? openEngineeringLedger('p', 'owner') : undefined;
        try {
          db?.begin({
            key,
            kind: 'edit',
            scope: hash(access),
            actor: 'author',
            workspace: 'ws',
            request: p.digest,
            input: p.prior,
            before: p.prior,
            after: p.candidate,
          });
          const result = tree.commit(key, changes, 1, p.digest);
          assert.equal(result, expected);
          assert.equal(tree.read(path), after[0][1]);
          db?.settle(key, hash(access), 'synthetic', hash(result), result);
          if (level === 3) {
            const plan = selectTests(
              result,
              [path],
              [{ id: 'math', roots: ['src'], dependsOn: [] }],
              [suite],
            );
            const context = {
              project: 'p',
              workspace: 'ws',
              producer: 'author',
              policy: 'fixed',
              contract: 'fixed',
              environment: 'fixture',
              validator: 'exact',
              dependencies: p.prior,
            };
            const ev = {
              id: 'verified',
              candidate: result,
              author: 'checker',
              suite: 'unit',
              fingerprint: fingerprint(plan, suite, context),
              count: 1,
              result: 'passed',
              expires: 100,
            };
            assert(evaluate(plan, [suite], [ev], context, 1, (e) => e.candidate === expected).accepted);
          }
        } finally {
          db?.close();
        }
      });
    }
  }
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
      paired: { files: 1, editsPerSample: 1, oracle: 'exact-text-and-digest', arms },
    }),
  );
} else console.log('Coding smoke passed: observation, edit, compiler, test selection and ledger');
