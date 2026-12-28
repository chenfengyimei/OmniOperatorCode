// Check the host projection and the same filtering used by both workbenches.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { digest, openJournal } from '@omnioperator/product-store';
import { sessionActivity } from '../interfaces/workbench-ui/src/session-activity.ts';
import { createConversation } from '../product/composition/dist/history.js';
import { readDirectory } from '../product/composition/dist/session-directory.js';
import { writeStep } from '../product/composition/dist/team-records.js';
import { saveRoster } from '../product/composition/dist/worker-directory.js';
import { linkWorker } from '../product/composition/dist/worker-thread.js';

const project = randomUUID();
const db = openJournal(':memory:', project);
const trust = 2;
function chat(name) {
  return db.atomic(() => {
    const { id } = createConversation(db, trust, name);
    db.put('session-family', id, { trust, family: 'super' });
    return id;
  });
}
function job(session, state, members = [], grant = trust) {
  const id = randomUUID();
  const input = { project, session, mode: 'build', key: randomUUID() };
  const run = { ...input, id, state, revision: 1, created: db.now() };
  db.atomic(() => {
    db.put('run', id, run);
    db.put('input', id, { ...input, text: 'local objective' });
    db.put('binding', id, { trust: grant });
    if (members.length) saveRoster(db, { project, session, trust: grant, run: id, members });
    db.event({ kind: 'model.step', subject: id, run: id, session, revision: 1 });
  });
  return run;
}
const member = (module) => ({ module, workerId: randomUUID(), files: [module + '.js'] });
const step = (run, owner, state) =>
  writeStep(db, run, {
    ...owner,
    id: randomUUID(),
    role: 'worker',
    state,
    revision: 0,
  });
const read = (activity = true) => readDirectory(db, trust, 0, db.cursor(), activity);
try {
  const a = chat('First Super'),
    b = chat('Second Super'),
    c = chat('Idle');
  const link = chat('Follow up');
  const frontend = member('web'),
    backend = member('api');
  const old = job(a, 'completed', [frontend]);
  db.atomic(() => linkWorker(db, trust, { session: a, run: old.id, role: 'developer' }, link));
  const current = job(b, 'running', [frontend, backend]);
  step(current, frontend, 'running');
  step(current, backend, 'completed');
  job(c, 'running', [member('stale')], trust - 1);
  for (const state of ['queued', 'paused', 'approval', 'failed']) job(c, state);
  for (let i = 0; i < 32; i++) job(a, 'completed');
  const rows = read();
  assert.equal(rows.workers.length, 2);
  const active = rows.workers.find((r) => r.workerId === frontend.workerId);
  assert.equal(active.group, a);
  assert.equal(active.running, true);
  assert.equal(active.run, current.id, 'Opening a reused Worker must show its running assignment');
  assert.equal(active.session, b);
  assert.equal(active.linked, null);
  assert.deepEqual(
    rows.sessions.filter((r) => r.running).map((r) => r.id),
    [b],
  );
  const signals = new Map([[b, 'Approval']]);
  const filter = (type, data = rows) => sessionActivity(data, [], [], signals, false, type);
  const executing = filter('running');
  assert.deepEqual(executing.group.get(a), [active]);
  assert.equal(executing.group.has(b), false);
  assert.deepEqual(executing.counts, { all: 3, attention: 1, running: 2 });
  assert.equal(filter('attention').group.size, 0);
  const prior = read(false);
  assert(prior.workers.every((w) => !('running' in w)));
  assert.deepEqual(read(), rows);
  db.atomic(() => {
    db.put('run', current.id, { ...current, state: 'failed' });
    db.event({ kind: 'run.failed', subject: current.id, session: b, run: current.id, revision: 2 });
  });
  const stopped = read();
  assert(stopped.workers.every((w) => !w.running));
  assert.equal(stopped.workers.find((w) => w.workerId === frontend.workerId).linked, link);
  signals.set(link, 'Confirm');
  assert.equal(filter('attention', stopped).group.get(a)[0].linked, link);
  job(link, 'running');
  assert.equal(filter('running', read()).group.get(a)[0].linked, link);
  const legacy = sessionActivity(prior, [], [{ state: 'running', session: b }], signals, false, 'running');
  assert.equal(legacy.group.size, 0);
  const single = job(c, 'running');
  db.atomic(() => {
    const lane = { assignment: { objective: 'Review', at: db.now() }, report: null };
    const payload = {
      project,
      run: single.id,
      developer: { ...lane, report: { summary: 'Done' } },
      reviewer: lane,
      calls: [],
    };
    db.put('worker-thread', single.id, { payload, seal: digest(payload) });
    db.event({ kind: 'model.step', subject: single.id, run: single.id, session: c, revision: 1 });
  });
  const lanes = read().workers.filter((w) => w.run === single.id);
  assert.deepEqual(
    lanes.filter((w) => w.running).map((w) => w.role),
    ['reviewer'],
  );
  assert(!JSON.stringify(lanes).includes('Done'));
  db.atomic(() => db.put('worker-source', link, { ...db.need('worker-source', link), seal: '0'.repeat(64) }));
  assert.throws(() => read(false), /DENIED/);
  console.log(
    'Worker activity: reuse, siblings, links, inactive states, stale grants, decisions, legacy and reviewer passed.',
  );
} finally {
  db.close();
}
