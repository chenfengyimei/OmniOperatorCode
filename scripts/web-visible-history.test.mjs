import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { StatementSync } from 'node:sqlite';
import { test } from 'node:test';
import { openJournal } from '@omnioperator/product-store';
import { createConversation, saveBranch } from '../product/composition/dist/history.js';
import { indexMerge } from '../product/composition/dist/session-merge.js';
import { dispatch } from '../product/composition/dist/workbench.js';

function fixture(t) {
  const project = randomUUID();
  const trust = 2;
  const db = openJournal(':memory:', project);
  t.after(() => db.close());
  const call = (body) =>
    dispatch(db, () => ({ id: project, trusted: true, revision: trust }), undefined, {
      project,
      generation: db.generation,
      trust,
      body: { after: 0, watermark: 0, ...body },
    });
  const session = () => db.atomic(() => createConversation(db, trust, 'test').id);
  const add = (session, text, answer, options = {}) => {
    const id = db.id();
    db.atomic(() => {
      const base = { project, session, key: db.id(), mode: options.mode ?? 'ask' };
      db.put('run', id, {
        ...base,
        id,
        created: db.now(),
        state: options.state ?? 'completed',
        revision: 3,
        answer,
      });
      db.put('input', id, { ...base, text });
      db.put('binding', id, { trust: options.trust ?? trust, model: 1 });
    });
    return id;
  };
  const search = async (query) =>
    (await call({ action: 'find', query, scope: 'history' })).items.map((c) => c.id);
  return { db, call, session, add, search, trust };
}

test('search follows thread visibility and excludes hidden and stale rows', async (t) => {
  const { db, session, add, call, search } = fixture(t);
  const a = session();
  const base = add(a, 'Visible ask', 'Visible answer');
  const check = add(a, 'hidden check input', 'hidden check response', { mode: 'build' });
  const next = add(a, 'batch private prompt', 'next batch', { mode: 'build' });
  add(a, 'retired', 'old response', { trust: 1 });
  db.atomic(() => {
    db.put('recheck', check, { run: base });
    db.put('module-source', next, {});
  });
  const page = await call({ action: 'thread', session: a });
  assert.deepEqual(
    page.items.map((row) => row.input),
    ['', 'Visible ask'],
  );
  for (const term of ['Visible ASK', 'visible Answer', 'next batch'])
    assert.deepEqual(await search(term), [a]);
  for (const term of [
    'hidden check input',
    'hidden check response',
    'batch private prompt',
    'retired',
    'old response',
  ]) {
    assert.deepEqual(await search(term), [], term);
  }
});

test('current branch and merged messages are searchable only while visible', async (t) => {
  const { db, session, add, search, trust } = fixture(t);
  const a = session(),
    b = session(),
    merge = session(),
    child = session();
  add(a, 'one source', 'merge needle');
  db.atomic(() => {
    indexMerge(db, trust, merge, a, b);
    saveBranch(db, child, trust, [{ input: 'branch input', answer: 'branch answer' }]);
  });
  assert.deepEqual(await search('merge needle'), [merge, a]);
  assert.deepEqual(await search('branch answer'), [child]);
  db.atomic(() => {
    db.put('conversation', a, { ...db.need('conversation', a), state: 'cleared' });
    db.remove('branch-scope', child);
  });
  assert.deepEqual(await search('merge needle'), []);
  assert.deepEqual(await search('branch answer'), []);
});

test('diagnostics never disclose identifiers from a retired grant through an old checkpoint', async (t) => {
  const { db, session, add, call } = fixture(t);
  const a = session();
  const old = add(a, 'old', undefined, { trust: 1, state: 'review' });
  const current = add(a, 'current', undefined, { state: 'review' });
  const point = db.checkpoint();
  const page = await call({ action: 'diagnostics' });
  assert.deepEqual(
    page.unresolved.map((r) => r.id),
    [current],
  );
  assert(!JSON.stringify(page).includes(old));
  assert.deepEqual(db.need('checkpoint', 'latest'), point);
  const visible = db.checkpoint((row) => row.id === current);
  assert.deepEqual((await call({ action: 'diagnostics' })).checkpoint, visible);
});

test('broken inputs and inherited pages cannot disclose hidden text or break other search results', async (t) => {
  const { db, session, add, search, call, trust } = fixture(t);
  const valid = session(),
    bad = session(),
    stale = session();
  add(valid, 'valid input', 'correct match');
  add(bad, 'other input', 'correct match');
  const wrong = add(bad, 'wrong input', 'bad match');
  db.atomic(() => {
    db.put('input', wrong, { ...db.need('input', wrong), mode: 'plan' });
    saveBranch(db, stale, trust, [{ input: 'input', answer: 'original' }]);
    db.put('branch', stale, [{ input: 'bad match', answer: 'tampered' }]);
  });
  await assert.rejects(call({ action: 'thread', session: bad }), /DENIED/);
  await assert.rejects(call({ action: 'thread', session: stale }), /REVIEW/);
  assert.deepEqual(await search('bad match'), []);
  assert.deepEqual(await search('correct match'), [bad, valid]);
});

test('history searches stop at the newest hit without fetching older replies', async (t) => {
  const { db, session, add, search } = fixture(t);
  const a = session();
  const old = add(a, 'old input', 'old answer');
  add(a, 'new input', 'hit');
  const reads = t.mock.method(db, 'need');
  for (let i = 0; i < 2; i++) assert.deepEqual(await search('hit'), [a]);
  assert(!reads.mock.calls.some(({ arguments: [kind, id] }) => kind === 'run' && id === old));
});

test('board, task list, execution, activity, diagnostics, organization and review selection avoid unrelated chat bodies', async (t) => {
  const { session, add, call } = fixture(t);
  const a = session();
  const marker = 'old-chat-text-';
  const answer = marker.padEnd(32000, 'x');
  for (let i = 0; i < 64; i++) add(a, 'earlier', answer);
  const run = add(a, 'recent', 'done', { mode: 'build' });
  let bytes = 0;
  for (const method of ['get', 'all']) {
    const original = StatementSync.prototype[method];
    t.mock.method(StatementSync.prototype, method, function (...args) {
      const out = original.apply(this, args);
      for (const value of method === 'all' ? out : [out])
        if (value?.body?.includes(marker)) bytes += Buffer.byteLength(answer);
      return out;
    });
  }
  const records = {};
  for (const action of ['overview', 'tasks', 'execution', 'activity', 'diagnostics', 'organization']) {
    const before = bytes;
    const result = await call({ action, ...(action === 'execution' && { run, flow: 'information' }) });
    assert(!JSON.stringify(result).includes(marker));
    if (action === 'overview') assert.equal(result.total, 65);
    records[action] = bytes - before;
  }
  assert.deepEqual(records, {
    overview: 0,
    tasks: 0,
    execution: 0,
    activity: 0,
    diagnostics: 0,
    organization: 0,
  });
});
