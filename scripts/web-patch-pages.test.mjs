// Exercise both projections against the same temporary product journal.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { treeDigest } from '@omnioperator/cp-core';
import { openJournal } from '@omnioperator/product-store';
import {
  completeReview,
  hunk,
  recentReviews,
  recordReview,
  reviewChange,
  reviewPart,
} from '../product/composition/dist/review.js';
import { dispatch } from '../product/composition/dist/workbench.js';
import { inspectPages } from '../interfaces/sdk/dist/review-pages.js';
import { loadReview as readPages } from '@omnioperator/workbench-client';
const loadReview = (run, read) => readPages(run, read, (data) => crypto.subtle.digest('SHA-256', data));

const tmp = mkdtempSync(join(tmpdir(), 'wb-review-'));
const project = randomUUID(),
  run = randomUUID();
const open = () => openJournal(join(tmp, 'product.sqlite'), project);
let db = open();
try {
  // An approval must carry the same complete manifest as the preview.
  // The old 256 KiB general projection ceiling blocked the user before dispatch.
  const pending = randomUUID();
  const startBefore = db.now() + 60_000;
  const paths = Array.from({ length: 4608 }, (_, i) => 'src/' + 'x'.repeat(60) + i + '.js');
  db.atomic(() => {
    db.put('binding', pending, { trust: 1 });
    db.put('run', pending, { id: pending, project, state: 'approval' });
    db.put('approval', pending, {
      id: pending,
      project,
      run: pending,
      state: 'pending',
      expires: startBefore + 10000,
    });
    db.put('disclosure', pending, {
      prompt: 'change',
      model: 'local',
      spec: { files: paths, writable: paths, suite: { program: 'node' }, startBefore },
    });
  });
  const inbox = (trust) =>
    dispatch(db, () => ({ id: project, trusted: true, revision: trust }), undefined, {
      project,
      generation: db.generation,
      trust,
      body: { action: 'inbox', after: 0, watermark: 0 },
    });
  const { items } = await inbox(1);
  assert.equal(items[0].expires, startBefore);
  assert.deepEqual(items[0].scope.files, paths);
  assert.deepEqual(items[0].scope.writable, paths);
  assert.equal((await inbox(2)).items.length, 0);
  const line = 'v'.repeat(131031) + '🌲'.repeat(1000);
  const before = [
    ['a.js', 'const v=1;'],
    ['b.js', '/*' + line + '*/'],
    ['c.js', 'x'.repeat(32 * 1024 * 1024)],
  ];
  const after = [
    ['a.js', 'const v=2;'],
    ['b.js', '/*新' + line + '*/'],
    ['c.js', 'y'.repeat(32 * 1024 * 1024)],
  ];
  const expected = after.map(([, text], i) => hunk(before[i][1], text));
  const candidate = treeDigest(after);
  const write = () => {
    const record = { id: run, project, state: 'running', mode: 'build' };
    db.put('run', run, record);
    db.put('binding', run, { trust: 1 });
    db.put('candidate', run, { files: after, base: 'initial' });
    recordReview(
      db,
      run,
      before,
      after,
      before.map(([file]) => file),
      candidate,
      [],
      [{ status: 'passed', exit: 0 }],
    );
    db.put('run', run, { ...record, state: 'completed', answer: 'Verified isolated candidate ' + candidate });
  };
  const area = 'review-pages:' + run;
  assert.throws(
    () =>
      db.atomic(() => {
        write();
        throw Error('cut');
      }),
    /cut/,
  );
  assert.equal(db.get(area, '0'), undefined);
  assert.equal(db.get('review', run), undefined);
  assert.deepEqual(db.list('candidate-pages:' + run), []);
  db.atomic(write);
  db.close();
  db = open();
  assert.deepEqual(db.need('candidate', run).files, after);
  assert.deepEqual(db.list('candidate')[0].files, after);
  const review = recentReviews(db, 1, run)[0];
  assert(review.patchPages.length > 128);
  assert(review.changes.every((c) => c.patch === ''));
  const read = async (cmd) => (cmd.part ? reviewPart(db, review, cmd.part) : review);
  const full = await loadReview(run, read);
  assert.deepEqual(
    full.changes.map((c) => c.patch),
    expected,
  );
  assert.deepEqual(completeReview(db, review), full);
  const inspect = (get) =>
    inspectPages({ generation: 7, reviews: [structuredClone(review)] }, (gen, cmd) => {
      assert.equal(gen, 7);
      assert.equal(cmd.run, run);
      return get(cmd);
    });
  assert.deepEqual((await inspect(read)).reviews, [full]);
  assert.deepEqual(await loadReview(run, async () => full), full);
  for (const [i, c] of review.changes.entries())
    assert.equal(reviewChange(db, review, c.file).patch, expected[i]);
  const part = { ...review.patchPages[0], page: 0 };
  assert.throws(() => reviewPart(db, review, { ...part, page: 1 }), /CONFLICT/);
  assert.throws(() => reviewPart(db, review, { ...part, change: 2 }), /CONFLICT/);
  for (const wrong of [{ run: randomUUID() }, { digest: 'a'.repeat(64) }, { pieces: [[0, 'altered']] }]) {
    await assert.rejects(
      inspect(async (cmd) => ({ ...(await read(cmd)), ...wrong })),
      /CONFLICT|REVIEW/,
    );
    await assert.rejects(
      loadReview(run, async (cmd) => (cmd.part ? { ...(await read(cmd)), ...wrong } : review)),
      /CONFLICT|REVIEW/,
    );
  }
  db.atomic(() => db.put(area, '0', [[0, 'tampered']]));
  assert.throws(() => completeReview(db, review), /REVIEW/);
  db.atomic(() => db.put('candidate-pages:' + run, '0', [['a.js', 'tamper']]));
  assert.throws(() => db.need('candidate', run), /REVIEW/);
  db.atomic(() => db.remove('candidate', run));
  assert.deepEqual(db.list('candidate-pages:' + run), []);
  db.atomic(() => db.remove('review', run));
  assert.deepEqual(db.list(area), []);
  console.log(
    'Review pages: >16 MiB, UTF-8, transaction rollback, restart, browser, CLI, Worker, tamper rejection and clear passed.',
  );
} finally {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
}
