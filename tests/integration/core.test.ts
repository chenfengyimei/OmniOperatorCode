import { it, expect } from 'vitest';
import * as P from '@omnioperator/protocols';
import { Context, Engine, Lifecycle, type Hooks, take } from '@omnioperator/core';
import {
  fixtures,
  ManualClock,
  TestBackend,
  storeContracts,
  testRecordKey,
  status,
} from '@omnioperator/testing';
import { openMemory } from '@omnioperator/storage';

const f = fixtures(),
  actor = { spaceId: 'lab', principalId: 'admin' };
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
async function start(approval = false) {
  const backend = new TestBackend(),
    clock = new ManualClock(),
    db = take(openMemory(clock, 'boot'));
  const hooks: Hooks = {
    audit: (t, _, row) => t.insert('audit', String(t.rows.sequence * 10 + t.ordinal++), row),
    attach: () => {},
    settle: () => {},
    checkpoint: () => {},
    openReview: () => 'review',
    blocked: () => false,
    held: (t, id) => !!t.get('lease', id),
    claim: (t, p) => {
      t.set('lease', p.op.id, true);
      return { ...f.Lease, operationId: p.op.id };
    },
    renew: () => f.Lease,
    validLease: () => true,
    fence: () => {},
    clear: (t, p, proof) => {
      if (proof?.stopped && !p.reviewId) t.rows.remove('lease', p.op.id);
    },
    diagnostic: () => {},
  };
  let id = 0;
  const c = new Context({
    db,
    clock,
    ids: { newId: () => P.ok('i' + ++id) },
    hooks,
    config: f.ConfigSnapshot,
    backend: {
      adapter: backend,
      level: 'mock',
      backendId: backend.observation.backendId,
      revision: 1,
      issue: (d) => backend.issue(d),
    },
  });
  const e = new Engine(c);
  const def = { declaration: backend.counter.declaration, validator: backend.counter.validator };
  const register = () =>
    c.run(true, (t) => e.registry.register(t, actor, 'kernel', [def], f.Manifest.content));
  const life = new Lifecycle({
    bootId: 'boot',
    clock,
    budget: 1000,
    async open(l) {
      take(l.own('db', () => db.close()));
      take(
        l.own('core', async () => {
          e.close();
          return P.ok(undefined);
        }),
      );
      return register().ok ? P.ok(undefined) : P.fail('CONFLICT');
    },
    recover: async () => P.ok(undefined),
    ready() {
      c.admitting = true;
    },
    drain() {
      c.admitting = false;
      e.stopAll('shutdown');
    },
    stats: () => ({ active: e.running.size, blocked: 0, admitting: c.admitting }),
  });
  const init = life.start();
  expect(status(await life.start())).toBe('BUSY');
  take(await init);
  const h = take(await e.auth.bind(c.issue('identity', actor), f.Subject, 5000));
  const grants = c.issue('grants', actor);
  const grant = take(
    await e.auth.grant(grants, {
      subject: f.Subject,
      action: 'invoke',
      targetId: f.Request.targetId,
      capability: f.CapabilityRef,
      until: 5000,
      approval,
    }),
  );
  const submit = (request = f.Request) => e.submit(h, grant.id, request);
  return { e, c, db, clock, backend, life, h, grant, grants, submit, register };
}
for (const test of storeContracts())
  it('memory ' + test.name, async () => {
    const store = take(openMemory(new ManualClock(), 'boot'));
    const key = testRecordKey();
    await test.run({ store, state: store.stateFor(key), key });
    take(await store.close());
  });
it('K01–06 serializes A, B and C and reuses the result for a concurrent duplicate', async () => {
  const { e, c, life, h, backend, submit, register } = await start();
  expect(status(await life.start())).toBe('CONFLICT');
  expect(status(register())).toBe('CONFLICT');
  const results = await Promise.all([submit(), submit()]);
  expect(new Set(results.map((x) => take(x).id)).size).toBe(1);
  await turn();
  expect(take(await e.byKey(h, 'k1')).receipt?.result).toEqual({ count: 1 });
  expect(backend.calls.execute).toBe(1);
  expect(take(c.run(false, (t) => t.list<P.Audit>('audit').map((a) => a.action)))).toEqual(
    expect.arrayContaining(['admit', 'permit', 'settle']),
  );
  expect(status(await submit({ ...f.Request, args: { delta: 2, label: 'ok' } }))).toBe('CONFLICT');
  expect(take(await life.close()).complete).toBe(true);
  expect(status(await life.start())).toBe('CLOSED');
});
it('rejects forged handles, incorrect input and isolation with no dispatch', async () => {
  const { e, h, grant, submit, backend, life } = await start();
  expect(status(await e.submit({ ...h }, grant.id, f.Request))).toBe('DENIED');
  expect(status(await submit({ ...f.Request, isolation: 'isolated' }))).toBe('ISOLATION');
  expect(status(await submit({ ...f.Request, args: { delta: 3, label: 'ok' } }))).toBe('INVALID');
  expect(backend.calls.execute).toBe(0);
  take(await life.close());
});
it('revocation before B invalidates approval and leaves no effect', async () => {
  const { e, c, h, grants, grant, submit, backend, life } = await start(true);
  const a = take(await submit());
  expect(a.phase).toBe('waiting');
  take(await e.auth.revoke(grants, grant.id));
  expect(
    status(
      await e.auth.decide(c.issue('approval', actor), a.approvalId ?? '', f.Operation.fingerprint, true),
    ),
  ).toBe('STALE');
  expect(take(await e.get(h, a.id)).receipt?.effect).toBe('none');
  expect(backend.calls.execute).toBe(0);
  take(await life.close());
});
it('after B preserves the first stop and fences writes if the deadline passes', async () => {
  const { e, clock, h, backend, submit, life } = await start();
  const gate = Promise.withResolvers<void>();
  backend.gate = gate.promise;
  const a = take(await submit());
  await turn();
  expect(backend.calls.execute).toBe(1);
  take(await e.cancel(h, a.id));
  clock.advance(1000);
  await turn();
  expect(take(await e.get(h, a.id))).toMatchObject({
    phase: 'review',
    cleanup: 'held',
    receipt: { reason: 'cancel', effect: 'unknown' },
  });
  gate.resolve();
  await turn();
  expect(backend.calls.cancel).toBe(1);
  expect(backend.counter.count).toBe(0);
  take(await life.close());
});
