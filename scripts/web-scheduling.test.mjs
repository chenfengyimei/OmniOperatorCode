import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StatementSync } from 'node:sqlite';
import { test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { openJournal } from '@omnioperator/product-store';
import {
  budgetCenter,
  dispatchLimits,
  pendingBudget,
  requestWorkers,
} from '../product/composition/dist/dispatch-budget.js';
import { dispatch } from '../product/composition/dist/workbench.js';
import { chooseWorkers, saveRoster } from '../product/composition/dist/worker-directory.js';
import { coordinator } from '../product/composition/dist/runs.js';
import { validity } from '../product/composition/dist/environment.js';
import { mainRecords } from '../product/composition/dist/main-records.js';
import { interventions } from '../product/composition/dist/interventions.js';
import { traceView } from '../product/composition/dist/observations.js';
import { approvalDigest, decisionPollMs } from '../product/composition/dist/turn-approval.js';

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

function budgetFixture(t, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'worker-offer-'));
  const path = join(directory, 'project.sqlite');
  let now = Date.now();
  const project = randomUUID(),
    session = randomUUID(),
    id = randomUUID();
  const grant = { id: project, trusted: true, revision: 1 };
  const job = {
    id,
    project,
    session,
    mode: 'build',
    revision: 1,
    state: 'queued',
    key: randomUUID(),
    created: now,
  };
  const open = () => openJournal(path, project, () => now);
  let db = open();
  const start = () =>
    coordinator(db, () => grant, directory, { bind: () => assert.fail('unexpected grant') });
  let runs = start();
  t.after(async () => {
    await runs.close();
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const policy = { ...budgetCenter(db).policy, workers: 1 };
  db.atomic(() => {
    db.put('project', project, grant);
    db.put('conversation', session, { id: session, project, state: 'open' });
    db.put('run', id, job);
    db.put('binding', id, { trust: 1, policy, budgetPrompt: true });
    saveRoster(db, chooseWorkers(db, 1, job, 'change', [['frontend/a.js'], ['backend/b.js']]));
  });
  const spec = { mainReport: true, expires: now + 300000, ...options };
  const request = () => requestWorkers(db, runs.get(id), 'change', spec);
  const control = (op) => db.atomic(() => runs.control(id, runs.get(id).revision, op));
  const send = (body, journal = db) =>
    dispatch(
      journal,
      () => grant,
      undefined,
      { project, trust: 1, generation: db.generation, body },
      directory,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => {},
    );
  return {
    id,
    session,
    request,
    control,
    send,
    get db() {
      return db;
    },
    get runs() {
      return runs;
    },
    decision: (decision = 'approve') => ({
      action: 'decideBudget',
      key: randomUUID(),
      session,
      run: id,
      revision: runs.get(id).revision,
      decision,
    }),
    pending: () => pendingBudget(db, runs.get(id)),
    events: () =>
      db
        .page(0)
        .events.map((e) => e.kind)
        .filter((kind) => kind.startsWith('budget.')),
    time: (value) => {
      now = value;
    },
    async reopen() {
      await runs.close();
      db.close();
      db = open();
      runs = start();
    },
  };
}

test('a paused Worker offer survives reopening with one deadline and rejects stale decisions', async (t) => {
  const f = budgetFixture(t);
  assert(f.request());
  const first = f.pending();
  const old = f.decision();
  f.control('pause');
  assert.equal(f.pending(), undefined);
  await assert.rejects(f.send(f.decision()), /CONFLICT/);
  f.time(first.expires - 10000);
  await f.reopen();
  f.runs.wake();
  await nextTurn();
  assert.equal(f.runs.get(f.id).state, 'paused');
  f.control('resume');
  assert.deepEqual(f.pending(), { ...first, revision: 3 });
  await assert.rejects(f.send(old), /CONFLICT/);
  assert.equal((await f.send({ action: 'lookup', intent: old.key })).intent.state, 'declined');
  assert.equal(f.request(), false);
  f.control('pause');
  f.control('resume');
  assert.deepEqual(f.pending(), { ...first, revision: 5 });
  const current = f.decision();
  const receipt = await f.send(current);
  assert.deepEqual(receipt, { id: f.id, revision: 6 });
  await f.reopen();
  assert.deepEqual(await f.send(current), { ...receipt, duplicate: true });
  await assert.rejects(f.send({ ...current, decision: 'decline' }), /CONFLICT/);
  assert.equal(dispatchLimits(f.db, f.id).workers, 2);
  assert.deepEqual(f.events(), ['budget.requested', 'budget.approve']);
  assert.equal(f.db.get('charge', f.id), undefined);
});

test('expiry while paused or offline is recorded exactly once and never unpauses work', async (t) => {
  for (const mode of ['paused', 'restart-paused', 'restart-queued', 'cancelled']) {
    const f = budgetFixture(t);
    assert(f.request());
    const first = f.pending();
    if (mode !== 'restart-queued') f.control('pause');
    if (mode === 'cancelled') f.control('cancel');
    if (mode.startsWith('restart')) await f.reopen();
    f.time(first.expires);
    if (mode.startsWith('restart')) {
      f.runs.wake();
      await nextTurn();
      assert.deepEqual(f.events(), ['budget.requested', 'budget.expired']);
    }
    f.runs.expire();
    f.runs.expire();
    if (mode === 'cancelled') {
      assert.deepEqual(f.events(), ['budget.requested']);
      assert.equal(f.runs.get(f.id).state, 'cancelled');
      continue;
    }
    assert.deepEqual(f.events(), ['budget.requested', 'budget.expired']);
    if (mode !== 'restart-queued') {
      assert.equal(f.runs.get(f.id).state, 'paused');
      f.control('resume');
      assert.equal(f.pending(), undefined);
      assert.equal(f.request(), false);
    }
    await assert.rejects(f.send(f.decision()), /CONFLICT/);
    assert.equal(dispatchLimits(f.db, f.id).workers, 1);
    assert.equal(f.db.get('charge', f.id), undefined);
  }
});

test('the budget prompt closes before hourTask admission even with a longer execution lease', (t) => {
  const startBefore = Date.now() + 40000;
  const f = budgetFixture(t, { startBefore });
  assert(f.request());
  assert.equal(validity(startBefore, f.pending().expires + decisionPollMs), 'declared');
  const late = budgetFixture(t, { startBefore: Date.now() + 18000 });
  assert.equal(late.request(), false);
});

test('an interrupted WB receipt rolls back the budget decision and event with it', async (t) => {
  const f = budgetFixture(t);
  assert(f.request());
  const first = f.pending(),
    command = f.decision();
  const interrupted = {
    ...f.db,
    put(kind, id, row) {
      if (kind === 'web-intent' && row.state === 'accepted') throw Error('DISK_FAILURE');
      f.db.put(kind, id, row);
    },
  };
  const policy = budgetCenter(f.db).policy;
  const update = { ...policy, key: randomUUID(), action: 'setBudgetPolicy', workers: 3 };
  await assert.rejects(f.send(update, interrupted), /DISK_FAILURE/);
  await assert.rejects(f.send(command, interrupted), /DISK_FAILURE/);
  await f.reopen();
  assert.deepEqual(budgetCenter(f.db).policy, policy);
  assert.deepEqual(f.pending(), first);
  assert.deepEqual(f.events(), ['budget.requested']);
  assert.equal(dispatchLimits(f.db, f.id).workers, 1);
  assert.notEqual((await f.send({ action: 'lookup', intent: command.key })).intent?.state, 'accepted');
  await assert.rejects(f.send(command), /REVIEW/);
  const decline = f.decision('decline');
  await f.send(decline);
  assert.equal(dispatchLimits(f.db, f.id).workers, 1);
  const offer = f.db.need('budget-offer', f.id);
  f.db.atomic(() => f.db.put('budget-offer', f.id, { ...offer, decision: 'approve' }));
  assert.throws(() => dispatchLimits(f.db, f.id), /CONFLICT/);
});

test('resuming cannot reseal a changed Worker request or resurrect a decision', async (t) => {
  const f = budgetFixture(t);
  assert(f.request());
  const original = f.db.need('budget-offer', f.id);
  f.control('pause');
  const bad = { ...original, request: { ...original.request, expires: original.request.expires + 120000 } };
  f.db.atomic(() => f.db.put('budget-offer', f.id, bad));
  assert.throws(() => f.control('resume'), /CONFLICT/);
  assert.equal(f.runs.get(f.id).state, 'paused');
  assert.equal(f.runs.get(f.id).revision, 2);
  f.db.atomic(() => f.db.put('budget-offer', f.id, original));
  f.control('resume');
  await f.send(f.decision('decline'));
  f.control('pause');
  f.control('resume');
  assert.equal(f.pending(), undefined);
  assert.equal(f.request(), false);
  assert.deepEqual(f.events(), ['budget.requested', 'budget.decline']);
  assert.equal(dispatchLimits(f.db, f.id).workers, 1);
});

test('hourTask pending views agree at the start cutoff before the timer runs', async (t) => {
  const f = budgetFixture(t);
  const db = f.db;
  const project = db.project;
  const job = { ...f.runs.get(f.id), state: 'approval', revision: 2 };
  const model = {
    project,
    revision: 1,
    provider: 'local',
    model: 'offline',
    endpoint: 'http://127.0.0.1:1/v1',
  };
  const prompt = 'update both modules';
  const spec = {
    files: ['frontend/a.js', 'backend/b.js'],
    writable: ['frontend/a.js'],
    extras: [],
    project,
    suite: { program: 'node' },
    base: 'source',
    startBefore: db.now() + 60000,
  };
  const ticket = {
    id: job.id,
    run: job.id,
    action: 'execute',
    project,
    state: 'pending',
    revision: 1,
    digest: approvalDigest(job, prompt, model, 1, spec),
    expires: spec.startBefore + 23 * 3600000,
  };
  db.atomic(() => {
    db.put('run', f.id, job);
    db.put('turn-model', f.id, model);
    db.put('binding', f.id, { ...db.need('binding', f.id), model: 1 });
    db.put('approval', f.id, ticket);
    db.put('disclosure', f.id, { prompt, model: model.model, endpoint: model.endpoint, spec });
  });
  const summary = async () => {
    const page = { after: 0, watermark: 0 };
    const inbox = await f.send({ action: 'inbox', ...page });
    const overview = await f.send({ action: 'overview', scope: 'attention', ...page });
    const intervention = interventions(db, 1, [job]).alerts[0];
    return {
      inbox: inbox.items.map((a) => a.expires),
      board: overview.items.map((row) => row.approval),
      approvals: f.runs.approvals().map((a) => a.expires),
      inspect: intervention.actions.includes('inspect-approval'),
      expires: intervention.approval.expires,
      status: intervention.approval.state,
      trace: traceView(db, job, { id: project, revision: 1 }).approval,
      main: mainRecords(db, job.session, 1, [job], () => undefined).map((row) => !!row.needsUserDecision),
    };
  };
  const open = [spec.startBefore];
  assert.deepEqual(await summary(), {
    inbox: open,
    board: [0],
    approvals: open,
    inspect: true,
    expires: spec.startBefore,
    status: 'pending',
    trace: 'pending',
    main: [true, true],
  });
  const cursor = db.cursor();
  f.time(spec.startBefore);
  assert.deepEqual(await summary(), {
    inbox: [],
    board: [],
    approvals: [],
    inspect: false,
    expires: spec.startBefore,
    status: 'expired',
    trace: 'expired',
    main: [false, false],
  });
  assert.equal(db.cursor(), cursor);
  assert.deepEqual(db.need('approval', f.id), ticket);
  f.runs.expire();
  f.runs.expire();
  assert.equal(db.need('approval', f.id).state, 'expired');
  assert.equal(f.runs.get(f.id).state, 'cancelled');
  assert.deepEqual(
    db.page(cursor).events.map((e) => e.kind),
    ['approval.expired', 'run.cancelled'],
  );
});

test('scheduler and inbox preserve ticket order without fetching settled approvals or other prompts', async (t) => {
  const f = budgetFixture(t);
  const db = f.db,
    project = db.project;
  const first = f.runs.get(f.id);
  const [second, retired, stale] = [randomUUID(), randomUUID(), randomUUID()];
  const marker = 'historical-approval-';
  const unread = 'private-unselected-prompt-';
  db.atomic(() => {
    for (let i = 0; i < 512; i++) {
      const id = randomUUID();
      db.put('approval', id, { id, project, run: id, state: 'approved', digest: marker + i });
    }
    for (const id of [first.id, second, retired, stale]) {
      db.put('run', id, { ...first, id, state: id === stale ? 'cancelled' : 'approval', revision: 2 });
      db.put('binding', id, { trust: id === retired ? 2 : 1 });
    }
    for (const id of [second, retired, first.id, stale]) {
      db.put('approval', id, {
        id,
        project,
        run: id,
        action: 'disclose',
        state: 'pending',
        revision: 1,
        expires: db.now() + 60000,
      });
      db.put('disclosure', id, {
        model: 'offline',
        prompt: id === second ? 'selected' : unread.repeat(1024),
      });
    }
  });
  const seen = { history: 0, prompts: 0 };
  for (const method of ['get', 'all']) {
    const original = StatementSync.prototype[method];
    t.mock.method(StatementSync.prototype, method, function (...args) {
      const result = original.apply(this, args);
      for (const row of method === 'all' ? result : [result]) {
        if (row?.body?.includes(marker)) seen.history++;
        if (row?.body?.includes(unread)) seen.prompts++;
      }
      return result;
    });
  }
  f.runs.expire();
  const approvals = f.runs.approvals().map((a) => a.id);
  const page = { after: 0, watermark: 0 };
  const inbox = await f.send({ action: 'inbox', ...page });
  const board = await f.send({ action: 'overview', scope: 'attention', ...page });
  assert.deepEqual(seen, { history: 0, prompts: 0 });
  assert.deepEqual(approvals, [second, first.id]);
  assert.equal(inbox.total, 2);
  assert.equal(inbox.items[0].id, second);
  assert.equal(board.items.find((r) => r.run === first.id).approval, 1);
  assert.equal(board.items.find((r) => r.run === second).approval, 0);
  assert.equal(board.items.length, 2);
  assert.equal(
    (await f.send({ action: 'inbox', ...page, after: 1, watermark: inbox.cursor })).items[0].id,
    first.id,
  );
});

test('a stale or cross-wired approval cannot transition either owner or acquire an execution lease', async (t) => {
  const f = budgetFixture(t);
  const db = f.db;
  const original = f.runs.get(f.id);
  const other = randomUUID();
  const ticket = {
    id: f.id,
    project: db.project,
    run: f.id,
    action: 'execute',
    revision: 1,
    state: 'pending',
    expires: db.now() + 60000,
  };
  db.atomic(() => {
    db.put('run', f.id, { ...original, state: 'approval' });
    db.put('run', other, { ...original, id: other, state: 'approval' });
    db.put('approval', f.id, { ...ticket, run: other });
  });
  const approve = () => db.atomic(() => f.runs.decide(f.id, 1, true));
  assert.throws(approve, /CONFLICT/);
  assert.equal(f.runs.get(other).state, 'approval');
  db.atomic(() => {
    db.put('approval', f.id, ticket);
    db.put('binding', f.id, { trust: 2 });
  });
  assert.throws(approve, /DENIED/);
  assert.deepEqual(f.runs.approvals(), []);
  assert.equal(f.runs.get(f.id).state, 'approval');
  assert.equal(db.get('terminal', f.id), undefined);
  assert.equal(db.cursor(), 0);
  assert.deepEqual(db.need('approval', f.id), ticket);
  f.control('cancel');
  assert.equal(f.runs.get(f.id).state, 'cancelled');
});
