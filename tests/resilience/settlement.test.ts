import { expect, it } from 'vitest';
import * as P from '@omnioperator/protocols';
import { createKernel } from '@omnioperator/composition';
import type { Finding } from '@omnioperator/composition';
import { openMemory } from '@omnioperator/storage';
import {
  fixtures,
  ManualClock,
  TestBackend,
  invokeGrant,
  nextTurn,
  status,
  testClient,
  testOptions,
  unwrap,
} from '@omnioperator/testing';
const f = fixtures();
async function setup() {
  const clock = new ManualClock(),
    backend = new TestBackend();
  const trusted = new WeakMap<P.ProofHandle, Finding>();
  const host = createKernel({
    ...testOptions(backend, clock),
    verify: (handle) => {
      const evidence = trusted.get(handle);
      return evidence ? P.ok(evidence) : P.fail('DENIED');
    },
  });
  unwrap(await host.start());
  const api = unwrap(host.management()),
    client = await testClient(api);
  const grant = unwrap(await api.grant(unwrap(api.admin('grants', 'lab')), invokeGrant()));
  const admin = unwrap(api.admin('review', 'lab'));
  const submit = (request = f.Request) => client.submit(grant.id, request);
  function record(id: string, finding: P.Effect, invalid = false) {
    const view = unwrap(api.review(admin, id)),
      lease = view.lease;
    if (!lease) throw new Error();
    const proof = {} as P.ProofHandle;
    trusted.set(proof, {
      ...lease,
      reviewId: id,
      source: 'inspection',
      proof: unwrap(P.digest('evidence', [id, finding])),
      finding,
      fence: lease.fence + Number(invalid),
    });
    return api.appendEvidence(admin, proof);
  }
  return { clock, backend, host, api, client, admin, submit, record };
}
it('K13 separates stop proof, immutable UNKNOWN and a single audited decision', async () => {
  const { backend, host, api, client, admin, submit, record } = await setup();
  backend.fault = 'after-effect';
  backend.holdStop = true;
  const task = unwrap(await client.createTask('work'));
  const op = unwrap(await submit({ ...f.Request, taskId: task.id }));
  await nextTurn();
  const unknown = unwrap(await client.get(op.id)),
    id = unknown.reviewId;
  if (!id) throw new Error('missing review');
  expect(unknown.receipt?.code).toBe('UNKNOWN');
  expect(unwrap(await client.readTask(task.id)).state).toBe('review');
  expect(status(await submit({ ...f.Request, key: 'unrelated-key' }))).toBe('BLOCKED');
  expect(status(await api.appendEvidence(admin, {} as P.ProofHandle))).toBe('DENIED');
  expect(status(await record(id, 'none', true))).toBe('DENIED');
  const evidence = unwrap(await record(id, 'applied'));
  expect(unwrap(await record(id, 'applied')).id).toBe(evidence.id);
  expect(status(await api.resolveReview(admin, id, 1, 'key', [evidence.id], 'applied'))).toBe('STALE');
  const decision = unwrap(await api.resolveReview(admin, id, 2, 'key', [evidence.id], 'applied'));
  expect(unwrap(await api.resolveReview(admin, id, 2, 'key', [evidence.id], 'applied'))).toEqual(decision);
  expect(status(await api.resolveReview(admin, id, 3, 'flip', [evidence.id], 'none'))).toBe('CONFLICT');
  expect(unwrap(await client.get(op.id))).toMatchObject({
    phase: 'settled',
    receipt: unknown.receipt,
    cleanup: 'held',
    resolution: 'applied',
  });
  expect(unwrap(await client.readTask(task.id)).state).toBe('failed');
  backend.holdStop = false;
  unwrap(await api.inspect(admin, op.id));
  expect(unwrap(await client.get(op.id)).cleanup).toBe('clear');
  expect(backend.calls.execute).toBe(1);
  expect(status(await submit({ ...f.Request, key: 'retry', retryOf: op.id, taskId: task.id }))).toBe(
    'BLOCKED',
  );
  unwrap(await record(id, 'none'));
  expect(status(await submit({ ...f.Request, key: 'late' }))).toBe('BLOCKED');
  unwrap(await host.close());
});
it('K13 contradictory evidence stays blocked even if the reviewer selects only one side', async () => {
  const { backend, host, api, client, admin, submit, record } = await setup();
  backend.fault = 'contradiction';
  const op = unwrap(await submit());
  await nextTurn();
  const id = unwrap(await client.get(op.id)).reviewId;
  if (!id) throw new Error();
  expect(unwrap(host.health())).toMatchObject({ blocked: 1, active: 0 });
  const one = unwrap(await record(id, 'applied'));
  unwrap(await record(id, 'none'));
  expect(status(await api.resolveReview(admin, id, 3, 'pick', [one.id], 'applied'))).toBe('BLOCKED');
  expect(unwrap(api.review(admin, id)).review.state).toBe('open');
  unwrap(await host.close());
});
it('K06 timed out execution cancels a stalled backend, records uncertainty and frees running quota only on proof', async () => {
  const { clock, backend, host, client, submit, api, admin } = await setup();
  const gate = Promise.withResolvers<void>();
  backend.gate = gate.promise;
  const op = unwrap(await submit());
  await nextTurn();
  clock.advance(1000);
  await nextTurn();
  expect(backend.calls.cancel).toBe(1);
  expect(unwrap(await client.get(op.id))).toMatchObject({
    phase: 'review',
    receipt: { reason: 'timeout', code: 'UNKNOWN' },
    cleanup: 'held',
  });
  expect(unwrap(host.health()).active).toBe(1);
  gate.resolve();
  await nextTurn();
  expect(backend.calls.destroy).toBe(1);
  expect(backend.counter.count).toBe(0);
  expect(unwrap(host.health())).toMatchObject({ active: 0, blocked: 1 });
  const late = unwrap(await client.get(op.id));
  expect(late.receipt?.code).toBe('UNKNOWN');
  expect(unwrap(api.review(admin, late.reviewId ?? '')).evidence).toMatchObject([
    { source: 'backend', finding: 'none' },
  ]);
  expect(unwrap(await host.close()).complete).toBe(true);
});
it('K01 shares cleanup across close callers and does not report a blocked backend as stopped', async () => {
  const { host, backend, submit } = await setup();
  const gate = Promise.withResolvers<void>();
  backend.gate = gate.promise;
  unwrap(await submit());
  await nextTurn();
  const trigger = unwrap(await host.close(0));
  expect(trigger.complete).toBe(false);
  expect(trigger.residual).toContain('execution');
  const one = host.close(),
    two = host.close();
  expect(status(await host.start())).toBe('CLOSED');
  gate.resolve();
  expect(unwrap(await one).complete).toBe(true);
  expect(unwrap(await two).complete).toBe(true);
  expect(backend.calls.cancel).toBe(1);
  expect(backend.calls.destroy).toBe(1);
});
it('P20 clock regression stops admission until restart', async () => {
  const { clock, host, submit, backend } = await setup();
  clock.advance(-1, 1);
  expect(status(await submit())).toBe('BLOCKED');
  expect(unwrap(host.health()).admitting).toBe(false);
  expect(backend.calls.execute).toBe(0);
  unwrap(await host.close());
});

it('K12 rechecks wall-clock lease expiry after delayed environment creation', async () => {
  const backend = new TestBackend(),
    clock = new ManualClock(),
    gate = Promise.withResolvers<void>();
  const create = backend.create.bind(backend);
  backend.create = async (d, p) => {
    await gate.promise;
    return create(d, p);
  };
  const host = createKernel({ ...testOptions(backend, clock), instance: { leaseMs: 100 } });
  unwrap(await host.start());
  const api = unwrap(host.management()),
    client = await testClient(api);
  const grant = unwrap(await api.grant(unwrap(api.admin('grants', 'lab')), invokeGrant()));
  const op = unwrap(await client.submit(grant.id, f.Request));
  await nextTurn();
  expect(unwrap(await client.get(op.id)).phase).toBe('intent');
  clock.advance(101, 0);
  gate.resolve();
  await nextTurn();
  expect(backend.calls.execute).toBe(0);
  expect(backend.calls.destroy).toBe(1);
  expect(unwrap(await client.get(op.id))).toMatchObject({
    cleanup: 'clear',
    receipt: { code: 'TIMEOUT', effect: 'none' },
  });
  unwrap(await host.close());
});

// Both submissions obtain probes in one turn. The first synchronous commit consumes the second's proof window.
for (const mode of ['refresh', 'unavailable', 'revoked'] as const)
  it('P15 rechecks a queued probe immediately before admission · ' + mode, async () => {
    const clock = new ManualClock(),
      backend = new TestBackend();
    let slow = false;
    const host = createKernel({
      ...testOptions(backend, clock),
      storage: {
        kind: 'adapter',
        open(time, boot, id) {
          const opened = openMemory(time, boot, id);
          const db = unwrap(opened),
            atomic = db.atomic.bind(db);
          db.atomic = (write, work) => {
            const result = atomic(write, work);
            if (slow && write && result.ok) {
              slow = false;
              clock.advance(1000);
            }
            return result;
          };
          return opened;
        },
      },
    });
    unwrap(await host.start());
    try {
      const api = unwrap(host.management()),
        client = await testClient(api);
      const grants = unwrap(api.admin('grants', 'lab'));
      const grant = unwrap(await api.grant(grants, invokeGrant(true)));
      let probes = 0;
      backend.probe = async () => {
        if (++probes === 3) {
          if (mode === 'revoked') unwrap(await api.revoke(grants, grant.id));
          if (mode === 'unavailable') return P.ok({ ...backend.observation, available: false });
        }
        return P.ok(backend.observation);
      };
      slow = true;
      const submit = (key: string) => client.submit(grant.id, { ...f.Request, key, timeoutMs: 3000 });
      const [a, b] = await Promise.all([submit('a'), submit('b')]);
      expect(unwrap(a).phase).toBe('waiting');
      expect(status(b)).toBe(mode === 'refresh' ? 'ok' : mode === 'revoked' ? 'DENIED' : 'UNAVAILABLE');
      expect(probes).toBe(3);
      expect(status(await client.byKey('b'))).toBe(mode === 'refresh' ? 'ok' : 'NOT_FOUND');
      expect(backend.calls.create).toBe(0);
    } finally {
      expect(unwrap(await host.close()).complete).toBe(true);
    }
  });
