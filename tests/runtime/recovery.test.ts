import { test, expect } from 'vitest';
import { hash } from '@omnioperator/rt-contracts';
import { adopt, checkpoint, reconstruct, interruptConsultation } from '@omnioperator/rt-recovery';
import { memory } from '@omnioperator/rt-persistence';
import { Book, fresh, enqueue, claim, get, move } from '@omnioperator/rt-session';
import { Catalog } from '@omnioperator/rt-tools';
import { reserve } from '@omnioperator/rt-budget';
import { definition, limits, session, price, port, tool, assignment } from './fixtures.ts';
function setup() {
  const store = memory(),
    catalog = new Catalog([{ spec: tool, workspace: 'w', mode: 'read', identity: 'a', port }]);
  store.create(fresh(session, 'bind'));
  const b = new Book(
    store,
    session,
    () => 1,
    () => {},
  );
  b.change((d, emit) => {
    enqueue(
      d,
      { runId: 'r', key: 'i', text: 'do', state: 'queued', kind: 'turn' },
      { limits, price, definition },
      1,
    );
    const r = get(d, 'r');
    move(r, 'running');
    claim(d, r);
    r.view.step = 1;
    emit('r', 'state');
    checkpoint(d, r, 'c', emit);
  });
  return { b, store, catalog, recover: () => adopt(store, session.id, 'bind', catalog, ['read'], 2) };
}
test('sent attempts keep unknown cost after two adoptions and invalidate old owner', () => {
  const { store, b, recover } = setup();
  b.change((d, emit) => {
    const r = get(d, 'r');
    const prefix = 'a'.repeat(16384);
    enqueue(
      d,
      { runId: 'r', key: 'queued', text: prefix, state: 'queued', kind: 'steer' },
      { limits, price, definition },
      1,
      prefix + 'discarded tail',
    );
    reserve(r, 'a', 100, 100);
    r.attempts.push({ id: 'a', step: 1, attempt: 0, kind: 'decision', state: 'sent' });
    emit('r', 'attempt');
  });
  recover();
  expect(recover().generation).toBe(3);
  expect(store.read(session.id)?.inputs.at(-1)?.state).toBe('discarded');
  expect(JSON.stringify(store.read(session.id))).not.toContain('discarded tail');
  expect(() => b.read()).toThrow('CONFLICT');
  expect(store.read(session.id)?.runs[0]).toMatchObject({
    view: { state: 'failed', reason: 'INTERRUPTED' },
    charges: [{ tokens: 200, status: 'unknown' }],
  });
  store.close();
});
test('stable sent intents inspected after repeated adoption and never resubmitted', async () => {
  const { store, b, catalog, recover } = setup();
  b.change((d, emit) => {
    const r = get(d, 'r'),
      calls = [{ id: 'c0', name: 'read', arguments: '{}' }];
    r.pending = { role: 'assistant', content: '', calls };
    r.intents = catalog.plan(calls, ['read'], 'r', 1).map((t) => ({ ...t, state: 'sent' }));
    emit('r', 'tool');
  });
  recover();
  recover();
  const intents = store.read(session.id)?.runs[0]?.intents;
  if (!intents) throw Error();
  const saved: string[] = [];
  await catalog.advance(
    intents,
    1,
    () => false,
    (i) => saved.push(i.state),
  );
  expect(saved).toEqual(['settled']);
  store.close();
});
test('reject corrupted history, binding change or unpaired tail', () => {
  const { store, b, catalog } = setup();
  const state = b.read();
  expect(reconstruct(state).prefix).toHaveLength(1);
  state.history.push({ runId: 'r', message: { role: 'assistant', content: 'done' } });
  expect(reconstruct(state).tail).toHaveLength(1);
  state.history.shift();
  expect(() => reconstruct(state)).toThrow('CORRUPT');
  expect(() => adopt(store, session.id, 'other', catalog, [], 2)).toThrow('DENIED');
  store.close();
});

test('Main recovery cannot adopt a Worker or release a workspace without the matching project record', () => {
  const store = memory();
  try {
    const key = 'consult',
      id = hash(['worker', key, key]),
      runId = hash([id, key]);
    const budget = { ...limits, steps: 1, tools: 0, retries: 0 };
    const request = { ...assignment, assignmentId: key, budget };
    const initial = fresh({ ...session, agentId: key, id }, 'binding', request);
    enqueue(
      initial,
      { key, runId, kind: 'turn', state: 'queued', text: 'question' },
      { limits: budget, price, definition },
      1,
    );
    store.create(initial);
    const data = store.read(id);
    expect(interruptConsultation(store, id, 'wrong-project', () => true, 2)).toBe(false);
    expect(interruptConsultation(store, id, request.workspaceBinding, () => false, 2)).toBe(false);
    expect(store.read(id)).toEqual(data);

    for (const patch of [
      { allowedCapabilities: ['read'] },
      { outputContract: 'json' as const },
      { budget: { ...budget, tools: 1 } },
      { budget: { ...budget, retries: 1 } },
      { assignmentId: 'other' },
    ]) {
      const testStore = memory();
      try {
        const candidate = { ...initial, assignment: { ...request, ...patch } };
        testStore.create(candidate);
        expect(interruptConsultation(testStore, id, request.workspaceBinding, () => true, 2)).toBe(false);
        expect(testStore.read(id)).toEqual(candidate);
      } finally {
        testStore.close();
      }
    }

    expect(interruptConsultation(store, id, request.workspaceBinding, (k) => k === key, 2)).toBe(true);
    expect(store.read(id)).toMatchObject({
      runs: [{ view: { state: 'failed', reason: 'INTERRUPTED' }, attempts: [], charges: [] }],
      inputs: [{ state: 'discarded' }],
    });
    expect(interruptConsultation(store, id, request.workspaceBinding, () => true, 3)).toBe(false);
    expect(store.events(id, 0, 5)).toMatchObject([{ kind: 'recovered', at: 2 }]);
  } finally {
    store.close();
  }
});

test('a later attempt cannot hide an earlier unresolved send on adoption', () => {
  const { store, b, recover } = setup();
  try {
    b.change((d, emit) => {
      const r = get(d, 'r');
      for (const id of ['first', 'last']) {
        reserve(r, id, 100, 100);
        r.attempts.push({ id, kind: 'decision', step: 1, attempt: 0, state: 'sent' });
      }
      emit('r', 'attempt');
    });
    expect(recover).toThrow('CORRUPT');
    expect(b.read().session.generation).toBe(1);
    expect(b.read().runs[0]?.charges.map((item) => item.status)).toEqual(['reserved', 'reserved']);
  } finally {
    store.close();
  }
});
