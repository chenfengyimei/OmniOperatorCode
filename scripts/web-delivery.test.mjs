// Only this isolated test process injects filesystem cuts. The executor
// produces synthetic receipts. Project files and SQLite are real and private.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { treeDigest } from '@omnioperator/cp-core';
import { caps } from '@omnioperator/product-core';
import { openJournal } from '@omnioperator/product-store';
import { board } from '../product/composition/dist/board.js';
import { absentFile, starterContent } from '../product/composition/dist/build-files.js';
import { restoreInputs } from '../product/composition/dist/build-inputs.js';
import { defaultsView, prepareDefaults } from '../product/composition/dist/build-setup.js';
import { operate } from '../product/composition/dist/control.js';
import { buildAnswer } from '../product/composition/dist/main-report.js';
import { saveResult } from '../product/composition/dist/project-save.js';
import { proofSnapshot, verifyCandidate } from '../product/composition/dist/verification.js';
import { inventory, publishIndex, readCompanion, readSource } from '../product/composition/dist/workspace.js';
import {
  checkProjection,
  inventoryDepth,
  inventoryOrder,
  inventoryVisits,
  occupiedPaths,
} from '../product/composition/dist/workspace-paths.js';
import { fixtureEngine, syntheticExecutor } from './web-main-fixture.mjs';

// Simulate a case-sensitive index even on a normal macOS volume. Missing
// host paths cannot mask clashes with approved, out-of-candidate files.
{
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'workspace-paths-')));
  try {
    const paths = occupiedPaths(
      ['cafe\u0301.js', 'Lib/file.js', 'source/index.js', 'Back'].map((file) => ({ file })),
    );
    for (const file of ['café.js', 'lib/other.js', 'SOURCE', 'back/app.js', 'Lib/FILE.js'])
      assert.throws(() => absentFile(root, file, paths), /CONFLICT/, file);
    absentFile(root, 'Lib/other.js', paths);
    paths.claim('Lib/other.js');
    assert.throws(() => paths.claim('Lib/OTHER.js'), /CONFLICT/);
    assert.throws(() => paths.claim('Lib/other.js/helper.js'), /CONFLICT/);
    // A live file appearing after indexing still wins.
    fs.writeFileSync(join(root, 'late.js'), 'external');
    assert.throws(() => absentFile(root, 'late.js', paths), /CONFLICT/);
    const names = ['lib/sub.js', 'lib.md', 'lib/sub/z.js', 'lib/a.js', 'lib-x.js', 'late.js'];
    const scan = (remaining) => ({
      occupied: occupiedPaths([{ file: 'src/a.js' }]),
      visited: inventoryVisits - remaining,
    });
    const creates = ['src/util/b.js', 'src/util/c.js'];
    checkProjection([{ size: caps.bytes }], creates, scan(3));
    assert.throws(() => checkProjection([], creates, scan(2)), /BUDGET/);
    assert.throws(() => checkProjection([{ size: caps.bytes + 1 }], [], scan(0)), /BUDGET/);
    assert.throws(() => checkProjection(Array(caps.files + 1).fill({ size: 0 }), [], scan(0)), /BUDGET/);
    assert.throws(() => checkProjection([], ['x/'.repeat(inventoryDepth + 1) + 'a.js'], scan(100)), /BUDGET/);
    fs.mkdirSync(join(root, 'lib/sub'), { recursive: true });
    for (const file of names) fs.writeFileSync(join(root, file), 'external');
    assert.deepEqual(
      names.toSorted(inventoryOrder),
      inventory(root).entries.map((item) => item.file),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// Reconstruct the pinned inputs independently of discovery. No current
// project file, test or directory may silently replace the approved ones.
{
  const path = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'recheck-inputs-')));
  try {
    fs.mkdirSync(join(path, 'src'));
    const base = [
      ['src/z.js', 'export const z=0;'],
      ['src/a.js', 'export const a=0;'],
      ['src/z.test.js', "import test from 'node:test';"],
    ];
    for (const [file, text] of base) fs.writeFileSync(join(path, file), text);
    fs.writeFileSync(join(path, 'src/a.test.js'), "import test from 'node:test';");
    fs.writeFileSync(join(path, 'src/empty.test.js'), '\uFEFF\r\n\t ');
    fs.writeFileSync(join(path, 'src/other.test.js'), 'token = fixture');
    fs.writeFileSync(join(path, 'src/binary.test.js'), Buffer.from([255]));
    const { entries: index, identities } = inventory(path);
    const source = { project: { id: 'project', path, revision: 2 }, index, identities };
    const read = (file, fn) => {
      const i = index.findIndex((row) => row.file === file);
      return fn(path, index[i], identities[i]);
    };
    assert.equal(read('src/empty.test.js', readCompanion), undefined);
    assert.throws(() => read('src/empty.test.js', readSource), /DENIED/);
    for (const file of ['src/other.test.js', 'src/binary.test.js'])
      assert.throws(() => read(file, readCompanion), /DENIED/);
    const target = { file: 'src/z.js', create: false, additional: ['src/a.js'] };
    const spec = {
      project: 'project',
      configDigest: 'config',
      workspaceRevision: 7,
      target,
      files: base.map(([file]) => file),
      writable: ['src/z.js', 'src/a.js'],
      createRoots: ['src'],
      base: treeDigest(base),
      regression: 'behavior-v3',
      checkBase: ['src/z.js', 'src/a.js'],
    };
    const candidate = [
      ['src/a.js', 'export const a=1;'],
      ['src/lib/new.js', 'export const b=1;'],
      ['src/z.js', 'export const z=1;'],
      base[2],
    ];
    function restore(files, override = {}, binding = {}) {
      const journal = {
        need: (kind, job) => {
          assert.deepEqual([kind, job], ['disclosure', 'approved']);
          return { spec: { ...spec, ...override } };
        },
      };
      const check = { run: 'approved', trust: 2, candidate: treeDigest(candidate), ...binding };
      return restoreInputs(source, { check, files, target }, journal, 7, 'config');
    }
    const restored = restore(candidate);
    assert.deepEqual(restored.entries, [candidate[2], candidate[0], base[2], candidate[1]]);
    assert.deepEqual(restored.permitted, []);
    assert.deepEqual(restored.creationFiles, []);
    assert.deepEqual(restored.checkBase, spec.checkBase);
    for (const override of [
      { project: 'other' },
      { configDigest: 'changed' },
      { verification: 'other' },
      { workspaceRevision: 8 },
      { files: [...spec.files, spec.files[0]] },
      { writable: ['src/lib/new.js'] },
      { base: 'changed' },
      { target: { ...target, create: true } },
      { createRoots: ['src/lib/new.js'] },
    ])
      assert.throws(() => restore(candidate, override), /CONFLICT/);
    for (const binding of [{ trust: 3 }, { candidate: 'changed' }])
      assert.throws(() => restore(candidate, {}, binding), /CONFLICT/);
    assert.throws(() => restore([...candidate, candidate[1]]), /CONFLICT/);
    for (const files of [
      candidate.slice(1),
      candidate.with(3, ['src/z.test.js', '// changed']),
      candidate.with(1, ['src2/other.js', '// sibling']),
      candidate.with(1, ['src/a.test.js', '// occupied']),
    ])
      assert.throws(() => restore(files, {}, { candidate: treeDigest(files) }), /CONFLICT/);
    fs.mkdirSync(join(path, 'src/lib'));
    fs.writeFileSync(join(path, 'src/lib/new.js'), 'late file');
    assert.throws(() => restore(candidate), /CONFLICT/);
  } finally {
    fs.rmSync(path, { recursive: true, force: true });
  }
}

const web = [
  ['index.html', '<html><body>Test</body></html>'],
  ['style.css', 'body { color: blue }'],
  ['app.js', 'export const answer = 42;'],
];
const edit = [['app.js', 'export const answer = 99;']];
let scenario;
syntheticExecutor({
  delivery: () => scenario,
  onFailure: (error) => {
    console.error(error);
    throw error;
  },
});
const { coordinator } = await import('../product/composition/dist/runs.js');

function cut(method, intercept, run) {
  const original = fs[method];
  fs[method] = (...args) => intercept(original, args);
  syncBuiltinESMExports();
  try {
    return run();
  } finally {
    fs[method] = original;
    syncBuiltinESMExports();
  }
}
async function exercise(name, creating = true) {
  const folder = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'web-delivery-')));
  const id = randomUUID(),
    session = randomUUID();
  const directory = join(folder, 'projects', id),
    path = join(folder, 'project'),
    guest = join(folder, 'guest');
  const p = { id, path, trusted: true, revision: 2 };
  const target = (file) => join(path, file);
  const disk = (file) => fs.readFileSync(target(file), 'utf8');
  const change = (file, bytes) => fs.writeFileSync(target(file), bytes);
  const replace = (file) => {
    const bytes = disk(file);
    change('other.tmp', bytes);
    fs.renameSync(target('other.tmp'), target(file));
  };
  const open = () => openJournal(join(directory, 'product.sqlite'), id);
  let db, host;
  try {
    for (const dir of [directory, path, guest]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fixtureEngine(folder, guest);
    const legacy = name === 'legacy';
    const mixed = name.startsWith('mixed');
    const dynamic = mixed || name === 'starter';
    const starter = ['frontend/index.html', 'backend/server.js', 'visualization/chart.js'];
    const bulk = name === 'bulk';
    const final = bulk
      ? Array.from({ length: process.argv.includes('--bulk-256') ? 256 : 64 }, (_, i) => [
          'src/part' + i + '.js',
          'export const n=' + i + ';',
        ])
      : mixed
        ? [...edit, ['lib/chart.js', 'export const version=2;'], ['lib/colors/data.json', '[1,2]']]
        : dynamic
          ? [
              ...starter.map((file, i) => [file, web[i][1]]),
              ['frontend/assets/colors.css', 'body{color:red}'],
            ]
          : legacy
            ? web.slice(0, 1)
            : creating
              ? web
              : edit;
    const base =
      name === 'empty-rename'
        ? [['app.js', '']]
        : mixed
          ? [web[2], ['lib/chart.js', starterContent('lib/chart.js')]]
          : dynamic
            ? starter.map((f) => [f, starterContent(f)])
            : creating
              ? final.map(([f]) => [f, starterContent(f)])
              : [web[2]];
    scenario = { base, final, reads: mixed ? 520 : 0 };
    const readme = bulk ? 'X'.repeat(1024 * 1024) : 'keep this intact';
    change('README.md', readme);
    // Inventory visits the entire lib/ directory before its sibling lib.md.
    // Flat path sorting would put lib.md first and lose the applied receipt.
    if (name === 'mixed-sibling') change('lib.md', 'intact sibling');
    if (!creating) change(...base[0]);
    db = open();
    db.atomic(() => {
      db.put('project', id, p);
      db.put('settings', 'model', {
        provider: 'local',
        model: 'offline',
        endpoint: 'http://127.0.0.1:11434/v1',
        tokens: 10000000,
        cost: 10000000,
        rate: 1,
        revision: 1,
      });
      db.put('conversation', session, {
        project: id,
        id: session,
        title: 'Delivery',
        revision: 1,
        state: 'open',
      });
      publishIndex(db, p, inventory(path));
    });
    const observe = () => defaultsView(db, p, directory, () => true, false);
    const state = observe();
    assert.equal(state.state, 'prepare');
    prepareDefaults(
      db,
      p,
      directory,
      { action: 'prepareBuild', stamp: state.stamp },
      () => {},
      observe,
      () => assert.fail('already indexed'),
    );
    host = coordinator(db, () => p, directory, { bind: () => {} });
    async function wait(job) {
      host.wake();
      for (let i = 0; i < 300 && ['queued', 'running'].includes(host.get(job).state); i++) await delay(10);
      return host.get(job);
    }
    async function approve(job) {
      const held = await wait(job);
      assert.equal(held.state, 'approval', JSON.stringify(held));
      db.atomic(() => host.decide(job, db.need('approval', job).revision, true));
      const result = await wait(job);
      assert.equal(result.state, 'completed', JSON.stringify(result));
    }
    const text = bulk
      ? '创建 ' + final.map(([file]) => file).join('、')
      : mixed
        ? '修改 app.js 并新建 lib/chart.js'
        : dynamic
          ? '从零开发前后端和可视化项目'
          : legacy
            ? '创建 index.html'
            : creating
              ? '创建 index.html、style.css 和 app.js'
              : '修改 app.js';
    const job = db.atomic(() =>
      host.submit(
        { project: id, session, key: randomUUID(), mode: 'build', text },
        undefined,
        undefined,
        true,
      ),
    );
    await approve(job);
    if (mixed) {
      const review = db.need('review', job);
      assert.equal(review.payload.priorEvidence[0].length, 256);
      assert.equal(proofSnapshot(db, job).operations.length, 527);
      if (name === 'mixed') {
        const saved = db.need('candidate', job);
        const operations = saved.report.operations;
        const finalTest = operations.at(-1);
        // Even when every individual receipt exists, a repeated read must
        // not fill the slot for another read across an evidence page.
        for (const altered of [
          operations.with(-1, {
            ...finalTest,
            test: { ...finalTest.test, candidate: saved.base },
          }),
          operations.with(-1, {
            ...finalTest,
            test: { ...finalTest.test, outputDigest: 'a'.repeat(64) },
          }),
          operations.with(256, operations[0]),
          operations.toSpliced(256, 1),
          operations.with(256, operations[0]).with(0, operations[256]),
          operations.slice(0, -1),
          operations.with(-1, {
            ...finalTest,
            test: { ...finalTest.test, status: 'failed', exit: 1 },
          }),
          [...operations, finalTest],
        ]) {
          db.atomic(() =>
            db.put('candidate', job, {
              ...saved,
              report: { ...saved.report, operations: altered },
            }),
          );
          assert.throws(() => proofSnapshot(db, job), /REVIEW/);
        }
        db.atomic(() => db.put('candidate', job, saved));
        assert.equal(proofSnapshot(db, job).operations.length, 527);
      }
      const prior = review.payload.priorEvidence.pop();
      db.atomic(() => db.put('review', job, review));
      assert.throws(() => proofSnapshot(db, job), /REVIEW/);
      review.payload.priorEvidence.push(prior);
      db.atomic(() => db.put('review', job, review));
    }
    const verify = db.atomic(() =>
      verifyCandidate(db, p, job, treeDigest(final), randomUUID(), (input, ref) =>
        host.get(host.submit(input, ref)),
      ),
    );
    if (name === 'source-replaced') {
      replace('app.js');
      const refusal = await wait(verify.id);
      assert.equal(refusal.state, 'failed', JSON.stringify(refusal));
      assert(!db.get('execution-ref', verify.id));
      assert.equal(disk('app.js'), base[0][1]);
      return;
    }
    await approve(verify.id);
    const verified = db.need('disclosure', verify.id).spec;
    assert.deepEqual(verified.writable, []);
    assert.deepEqual(verified.suite, db.need('disclosure', job).spec.suite);
    assert.equal(verified.base, treeDigest(final));
    assert(!verified.create && !verified.createFiles);
    const action = (a) => operate(db, p, directory, { project: id, key: randomUUID(), ...a });
    const prepare = (kind) => action({ action: 'prepare', kind, run: job });
    const ticket = prepare('apply');
    const command = { action: 'approve', key: randomUUID(), ticket: ticket.id, digest: ticket.digest };
    const resolve = { ...command, action: 'resolve', key: randomUUID() };
    const apply = () => action(command);
    const measure = (run) => {
      const marker = fs.statSync(target('README.md'), { bigint: true });
      let observed = 0;
      const result = cut(
        'readSync',
        (original, args) => {
          const n = original(...args);
          if (fs.fstatSync(args[0], { bigint: true }).ino === marker.ino) observed += n;
          return n;
        },
        run,
      );
      // Two snapshots, the final admission baseline and the settlement
      // scan. Per-file identity checks must not stream this file again.
      assert.equal(observed, 4 * Buffer.byteLength(readme));
      return result;
    };
    if (name === 'expired-scan') {
      const journal = db;
      let expired = false;
      db = { ...journal, now: () => (expired ? ticket.expires : journal.now()) };
      const result = cut(
        'readSync',
        (original, args) => {
          const n = original(...args);
          if (fs.existsSync(target('index.html'))) expired = true;
          return n;
        },
        apply,
      );
      assert(expired);
      assert.equal(result.state, 'review');
      assert.equal(disk('index.html'), web[0][1]);
      assert(!fs.existsSync(target('style.css')));
      assert(!fs.existsSync(target('app.js')));
      assert.equal(apply().state, 'review');
      return;
    }
    if (name === 'changed-sibling' || name === 'changed-first') {
      const result = cut(
        'fsyncSync',
        (original, args) => {
          original(...args);
          if (name === 'changed-sibling') replace('README.md');
          else change('index.html', 'changed in place');
        },
        apply,
      );
      assert.equal(result.state, 'review');
      assert.equal(disk('index.html'), name === 'changed-first' ? 'changed in place' : web[0][1]);
      assert(!fs.existsSync(target('style.css')));
      assert(!fs.existsSync(target('app.js')));
      assert.equal(apply().state, 'review');
      assert.throws(() => action(resolve), /REVIEW/);
      return;
    }
    let result;
    if (name === 'mixed-directory') {
      fs.mkdirSync(target('Lib'));
      assert.throws(apply, /CONFLICT/);
      assert.deepEqual(fs.readdirSync(target('Lib')), []);
      assert(!db.get('delivery-intent', ticket.id));
      assert.equal(disk('app.js'), base[0][1]);
      return;
    }
    if (name === 'mixed-conflict') {
      fs.mkdirSync(target('lib/colors'), { recursive: true });
      change('lib/colors/data.json', 'keep');
      assert.throws(apply, /CONFLICT/);
      assert.equal(disk('lib/colors/data.json'), 'keep');
      assert(!fs.existsSync(target('lib/chart.js')));
      assert.equal(disk('app.js'), base[0][1]);
      return;
    } else if (dynamic && name !== 'mixed-restart') result = apply();
    else if (name === 'second-create') {
      result = cut(
        'openSync',
        (original, args) => {
          if (args[0] === target('style.css') && args[1] === 'wx') throw Error('cut before second create');
          return original(...args);
        },
        apply,
      );
      assert.equal(disk('index.html'), web[0][1]);
      assert(!fs.existsSync(target('style.css')));
    } else if (bulk) result = measure(apply);
    else if (creating && name !== 'normal') {
      let count = 0;
      result = cut(
        'fsyncSync',
        (original, args) => {
          original(...args);
          if (++count === final.length) throw Error('cut after final create');
        },
        apply,
      );
    } else if (name === 'source-changed' || name === 'staging-changed') {
      result = cut(
        'fsyncSync',
        (original, args) => {
          original(...args);
          if (name === 'source-changed') replace('app.js');
          else {
            const temporary = '.omni-' + ticket.id + '-0';
            fs.renameSync(target(temporary), join(folder, 'our-staged-file'));
            change(temporary, 'external data');
          }
        },
        apply,
      );
      assert.equal(disk('app.js'), base[0][1]);
      if (name === 'staging-changed') assert.equal(disk('.omni-' + ticket.id + '-0'), 'external data');
    } else if (!creating) {
      result = cut(
        'renameSync',
        (original, args) => {
          assert(db.need('delivery-intent', ticket.id).appliedIdentity['app.js']);
          original(...args);
          throw Error('cut after physical rename');
        },
        apply,
      );
      assert.equal(disk('app.js'), edit[0][1]);
    } else result = apply();
    if ((!dynamic && name !== 'normal' && !bulk) || name === 'mixed-restart') {
      assert.equal(result.state, 'review', name);
      if (legacy) {
        const prior = db.need('delivery-intent', ticket.id);
        prior.creationIdentity = prior.creationIdentity['index.html'];
        for (const key of ['createdFiles', 'sourceIdentity', 'unaffected']) delete prior[key];
        db.atomic(() => db.put('delivery-intent', ticket.id, prior));
      }
      await host.close();
      host = undefined;
      db.close();
      db = open();
      assert.equal(apply().state, 'review');
      if (name === 'second-create') {
        assert(!fs.existsSync(target('style.css')));
        for (const [file, value] of web.slice(1)) change(file, value);
      }
      if (name === 'foreign-file' || name === 'foreign-rename') replace('app.js');
      if (name === 'foreign-untouched') replace('README.md');
      if (
        !legacy &&
        !['complete-create', 'complete-rename', 'empty-rename', 'mixed-restart'].includes(name)
      ) {
        assert.throws(() => action(resolve), /REVIEW/);
        assert(!db.get('undo', job));
        assert.equal(apply().state, 'review');
        assert.equal(disk('README.md'), 'keep this intact');
        return;
      }
      result = action(resolve);
      assert.deepEqual(action(resolve), result);
    }
    assert.equal(result.state, 'applied', name);
    assert.deepEqual(apply(), result);
    for (const [file, value] of final) assert.equal(disk(file), value);
    const overview = (scope) => board(db, p, { action: 'overview', after: 0, watermark: 0, run: job, scope });
    if (name === 'normal') {
      const request = {
        generation: db.generation,
        trust: p.revision,
        key: host.get(job).key,
        full: 0,
        permission: 0,
        approved: db.need('approval', job).digest,
        job: verify.id,
      };
      const charge = { ...db.get('charge', job), requests: 1, tokens: 1024, state: 'unknown' };
      db.atomic(() => {
        db.put('save-request', job, request);
        db.put('charge', job, charge);
      });
      assert.equal(overview('attention').pending, 0);
      assert.equal(overview('interruptions').items[0].result.delivery, 'applied');
      // Each fault is independent of the outstanding charge. Restore the
      // temporary journal between cases, without ever repeating the write.
      for (const [kind, key, value] of [
        ['applied', job, { ...db.need('applied', job), id: randomUUID() }],
        ['ticket', ticket.id, { ...db.need('ticket', ticket.id), state: 'writing' }],
        ['ticket', ticket.id, { ...db.need('ticket', ticket.id), digest: '0'.repeat(64) }],
        ['save-request', job, { ...request, key: randomUUID() }],
        ['save-request', job, { ...request, job: randomUUID() }],
        ['verification-seal', verify.id, undefined],
        ['build-seal', job, undefined],
        ['publication', job, { run: job, id: randomUUID(), trust: p.revision, state: 'partial' }],
        ['worker-view', job, { run: job, id: randomUUID(), taskId: randomUUID(), state: 'review' }],
      ]) {
        const prior = db.get(kind, key);
        const replace = (v) =>
          db.atomic(() => (v === undefined ? db.remove(kind, key) : db.put(kind, key, v)));
        replace(value);
        assert.equal(overview('attention').items[0]?.attention, 'inspect', kind);
        assert.equal(overview('interruptions').total, 0, kind);
        replace(prior);
        assert.equal(overview('attention').pending, 0, kind);
      }
      assert.deepEqual(db.need('charge', job), charge);
      assert.equal(db.list('ticket').length, 1);
      // A settled meter must not mask a lost final delivery receipt, either.
      const applied = db.need('applied', job);
      db.atomic(() => {
        db.put('charge', job, { ...charge, state: 'settled' });
        db.remove('applied', job);
      });
      assert.equal(overview('attention').items[0]?.attention, 'inspect', 'missing delivery receipt');
      assert.equal(saveResult(db, host.get(job)), 'uncertain');
      assert.match(buildAnswer(db, host.get(job), db.need('input', job), p.revision), /无法确认/);
      assert.throws(() => prepare('undo'), /REVIEW/);
      assert.equal(db.list('ticket').length, 1);
      db.atomic(() => {
        db.put('applied', job, applied);
        db.put('charge', job, charge);
      });
    }
    if (legacy) {
      const oldUndo = db.need('undo', job);
      assert.equal(typeof oldUndo.creationIdentity, 'string');
      delete oldUndo.creationIdentity;
      db.atomic(() => db.put('undo', job, oldUndo));
    } else if (creating)
      assert.deepEqual(
        Object.keys(db.need('undo', job).creationIdentity).sort(),
        final.map(([f]) => f).sort(),
      );
    if (name === 'empty-rename') {
      const saved = db.need('undo', job);
      assert.deepEqual(saved.original, [['app.js', '']]);
      assert(!saved.created && !saved.createdFiles);
      for (const original of [[], [['app.js', '!!']]]) {
        db.atomic(() => db.put('undo', job, { ...saved, original }));
        assert.throws(() => prepare('undo'), /REVIEW/);
        assert.equal(disk('app.js'), edit[0][1]);
      }
      db.atomic(() => db.put('undo', job, saved));
    }
    const undo = prepare('undo');
    const revert = { action: 'approve', key: randomUUID(), ticket: undo.id, digest: undo.digest };
    const restored = bulk ? measure(() => action(revert)) : action(revert);
    assert.equal(restored.state, 'restored', JSON.stringify(restored));
    if (name === 'normal') {
      assert.equal(overview('attention').pending, 0);
      assert.equal(overview('interruptions').items[0].result.delivery, 'restored');
      const last = db.need('applied', job);
      db.atomic(() => db.put('applied', job, { id: ticket.id, run: job, state: 'applied' }));
      assert.equal(overview('attention').items[0].attention, 'inspect');
      assert.equal(saveResult(db, host.get(job)), 'uncertain');
      db.atomic(() => db.put('applied', job, last));
    }
    assert.deepEqual(action(revert), restored);
    if (creating) assert.deepEqual(fs.readdirSync(path), ['README.md']);
    else {
      assert.equal(disk('app.js'), base[0][1]);
      if (mixed) assert(!fs.existsSync(target('lib')));
      if (name === 'mixed-sibling') assert.equal(disk('lib.md'), 'intact sibling');
    }
    assert.equal(disk('README.md'), readme);
    if (bulk)
      console.log(
        'Created and undid',
        final.length,
        'files. Unchanged 1 MiB sibling read 4 times per ticket.',
      );
  } finally {
    await host?.close();
    db?.close();
    fs.rmSync(folder, { recursive: true, force: true });
  }
}
try {
  for (const name of [
    'starter',
    'legacy',
    'normal',
    'changed-sibling',
    'changed-first',
    'expired-scan',
    'bulk',
    'second-create',
    'complete-create',
    'foreign-file',
    'foreign-untouched',
  ])
    await exercise(name);
  for (const name of [
    'mixed-directory',
    'mixed-sibling',
    'mixed',
    'mixed-conflict',
    'mixed-restart',
    'complete-rename',
    'empty-rename',
    'foreign-rename',
    'source-replaced',
    'source-changed',
    'staging-changed',
  ])
    await exercise(name, false);
  console.log(
    'Offline delivery: three-file creation, independent verification, interrupted writes, restart, identity checks, repeated receipts and undo passed.',
  );
} finally {
  mock.restoreAll();
}
