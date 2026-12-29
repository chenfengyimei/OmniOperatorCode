import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StatementSync } from 'node:sqlite';
import { test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { openJournal } from '@omnioperator/product-store';
import { coordinator } from '../product/composition/dist/runs.js';

test('reopening the scheduler recovers pending charges independently of run state, exactly once', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'scheduler-restart-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'project.sqlite');
  const project = randomUUID();
  const session = randomUUID();
  const grant = { id: project, trusted: true, revision: 1 };
  const [talk, work, cancelled, completed] = Array.from({ length: 4 }, () => randomUUID());
  const initial = openJournal(path, project);
  try {
    initial.atomic(() => {
      initial.put('project', project, grant);
      for (const [id, mode, state, tokens] of [
        [talk, 'ask', 'running', 9],
        [work, 'build', 'running', 12],
        [cancelled, 'ask', 'cancelled', 17],
        [completed, 'ask', 'completed', 3],
      ]) {
        initial.put('run', id, {
          id,
          project,
          session,
          created: initial.now(),
          key: randomUUID(),
          mode,
          state,
          revision: 3,
          ...(state === 'completed' && { answer: 'Done' }),
        });
        initial.put('charge', id, {
          id,
          requests: 1,
          tokens,
          cost: 1,
          state: state === 'completed' ? 'settled' : 'reserved',
        });
      }
    });
  } finally {
    initial.close();
  }
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected replay'));
  for (let i = 0; i < 2; i++) {
    const db = openJournal(path, project);
    let runs;
    try {
      runs = coordinator(db, () => grant, directory, { bind: () => assert.fail('unexpected grant') });
      runs.wake();
      await nextTurn();
      assert.equal(runs.get(talk).reason, 'MODEL_RESTART');
      assert.equal(runs.get(work).reason, 'REVIEW');
      assert.equal(runs.get(cancelled).state, 'cancelled');
      assert.equal(runs.get(completed).answer, 'Done');
      assert.deepEqual(
        db.page(0).events.map((e) => [e.run, e.kind]),
        [
          [talk, 'run.review'],
          [work, 'run.review'],
        ],
      );
      assert.deepEqual(db.checkpoint().unresolved, [talk, work]);
      assert.deepEqual(runs.usage(), { project, tokens: 3, unknown: 38, reserved: 0, cost: 4, requests: 4 });
      assert.equal(fetch.mock.callCount(), 0);
    } finally {
      await runs?.close();
      db.close();
    }
  }
});

test('starting the scheduler and answering a new Super do not load unrelated replies', async (t) => {
  const project = randomUUID();
  const session = randomUUID();
  const previous = randomUUID();
  const db = openJournal(':memory:', project);
  const directory = mkdtempSync(join(tmpdir(), 'scheduler-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const grant = { id: project, trusted: true, revision: 1 };
  const marker = 'unrelated-history-';
  const count = 512;
  const answer = marker.padEnd(32000, 'x');
  db.atomic(() => {
    db.put('project', project, grant);
    db.put('settings', 'model', {
      provider: 'local',
      model: 'offline',
      endpoint: 'http://127.0.0.1:1/v1',
      tokens: 1000000,
      cost: 1000000,
      rate: 1,
      revision: 1,
    });
    for (const id of [session, previous]) {
      db.put('conversation', id, { id, project, state: 'open', revision: 1, title: 'Session' });
      db.put('session-family', id, { trust: 1, family: 'super' });
    }
    for (let i = 0; i < count; i++) {
      const id = randomUUID(),
        key = randomUUID();
      db.put('run', id, {
        id,
        project,
        session: previous,
        created: db.now(),
        key,
        mode: 'ask',
        state: 'completed',
        revision: 3,
        answer,
      });
      db.put('binding', id, { trust: 1, model: 1 });
    }
  });
  let bytes = 0;
  // Count historical payload fetched across the SQLite boundary, including
  // repeated reads. This is not a measurement of storage device throughput.
  for (const method of ['get', 'all']) {
    const original = StatementSync.prototype[method];
    t.mock.method(StatementSync.prototype, method, function (...args) {
      const result = original.apply(this, args);
      for (const row of method === 'all' ? result : [result]) {
        if (row?.body?.includes(marker)) bytes += Buffer.byteLength(answer);
      }
      return result;
    });
  }
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    assert(!body.includes(marker));
    const frames = [
      { choices: [{ index: 0, delta: { content: 'Ready' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 13, completion_tokens: 4, total_tokens: 17 } },
    ];
    return new Response(
      frames.map((frame) => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n',
      {
        headers: { 'content-type': 'text/event-stream' },
      },
    );
  });
  let runs;
  try {
    runs = coordinator(db, () => grant, directory, { bind: () => {} });
    const opening = bytes;
    const id = db.atomic(() =>
      runs.submit(
        { project, session, key: randomUUID(), mode: 'ask', text: 'Is the project ready?' },
        undefined,
        undefined,
        false,
        true,
        undefined,
        undefined,
        'super',
      ),
    );
    const admission = bytes - opening;
    runs.wake();
    const signal = AbortSignal.timeout(8000);
    while (['queued', 'running'].includes(runs.get(id).state)) await nextTurn(undefined, { signal });
    await nextTurn();
    assert.equal(runs.get(id).answer, 'Ready', JSON.stringify(runs.get(id)));
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(runs.usage().tokens, 17);
    assert.deepEqual(
      { opening, admission, execution: bytes - opening - admission },
      { opening: 0, admission: 0, execution: 0 },
    );
  } finally {
    await runs?.close();
    db.close();
  }
});
