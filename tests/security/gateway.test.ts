import { expect, it } from 'vitest';
import * as P from '@omnioperator/protocols';
import { createKernel, type Options } from '@omnioperator/composition';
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
async function setup(changes: Partial<Options> = {}) {
  const backend = new TestBackend(),
    clock = new ManualClock();
  const host = createKernel({ ...testOptions(backend, clock), ...changes });
  unwrap(await host.start());
  const api = unwrap(host.management()),
    client = await testClient(api);
  const grants = unwrap(api.admin('grants', 'lab')),
    approval = unwrap(api.admin('approval', 'lab'));
  const grant = unwrap(await api.grant(grants, invokeGrant(true)));
  const waiting = async () => {
    const op = unwrap(await client.submit(grant.id, f.Request));
    if (!op.approvalId) throw new Error('missing approval');
    return unwrap(api.approval(approval, op.approvalId));
  };
  return { clock, backend, host, api, client, grants, approval, grant, waiting };
}
it('K05 requires a live role, isolated identity and exact approval, even for repeated decisions', async () => {
  const { api, host, waiting, backend, approval, client } = await setup();
  const a = await waiting();
  expect(status(await api.decide({ ...approval }, a.id, a.fingerprint, true))).toBe('DENIED');
  expect(status(await api.decide(approval, a.id, '0'.repeat(64), true))).toBe('CONFLICT');
  expect(status(api.admin('grants', 'other'))).toBe('DENIED');
  expect(status(await api.grant(approval as unknown as P.Admin<'grants'>, invokeGrant()))).toBe('DENIED');
  expect(
    status(
      await api.grant(unwrap(api.admin('grants', 'lab')), {
        ...invokeGrant(),
        subject: { ...f.Subject, spaceId: 'other' },
      }),
    ),
  ).toBe('DENIED');
  expect(backend.calls.execute).toBe(0);
  unwrap(await api.decide(approval, a.id, a.fingerprint, true));
  await nextTurn();
  expect(unwrap(await api.decide(approval, a.id, a.fingerprint, true)).state).toBe('consumed');
  expect(status(await api.decide(approval, a.id, a.fingerprint, false))).toBe('CONFLICT');
  expect(backend.calls.execute).toBe(1);
  expect(unwrap(await client.get(a.operationId)).receipt?.reason).toBe('succeeded');
  const bob = await testClient(api, f.Message.recipient);
  expect(status(await bob.get(a.operationId))).toBe('NOT_FOUND');
  const identity = unwrap(api.admin('identity', 'lab'));
  expect(unwrap(await api.invalidate(identity, f.Subject, 1))).toBe(2);
  expect(status(await api.invalidate(identity, f.Subject, 1))).toBe('STALE');
  expect(status(await client.get(a.operationId))).toBe('DENIED');
  const rebound = await testClient(api);
  expect(unwrap(await rebound.get(a.operationId)).receipt).not.toHaveProperty('result');
  unwrap(await host.close());
});
it('K05 invalidates the original approval on deadline and blocks self approval', async () => {
  const { host, backend, waiting, clock, api, approval, client } = await setup();
  const a = await waiting();
  clock.advance(0, 1000);
  await nextTurn();
  expect(unwrap(await client.get(a.operationId)).receipt?.code).toBe('TIMEOUT');
  expect(status(await api.decide(approval, a.id, a.fingerprint, true))).toBe('STALE');
  expect(backend.calls.execute).toBe(0);
  unwrap(await host.close());
  const options = testOptions();
  const self = await setup({
    principals: options.principals.map((p) => (p.role === 'approval' ? { ...p, actor: f.Subject } : p)),
  });
  const view = unwrap(await self.client.submit(self.grant.id, f.Request));
  expect(
    status(await self.api.decide(self.approval, view.approvalId ?? '', f.Operation.fingerprint, true)),
  ).toBe('DENIED');
  unwrap(await self.host.close());
});
it('K05 revocation after approval wins while B is probing, with no consumed permit', async () => {
  const { api, approval, waiting, backend, host, client, grants, grant } = await setup();
  const a = await waiting(),
    gate = Promise.withResolvers<void>();
  backend.probe = async () => {
    await gate.promise;
    return P.ok(backend.observation);
  };
  unwrap(await api.decide(approval, a.id, a.fingerprint, true));
  await nextTurn();
  unwrap(await api.revoke(grants, grant.id));
  gate.resolve();
  await nextTurn();
  expect(unwrap(await client.get(a.operationId)).receipt).toMatchObject({ code: 'DENIED', effect: 'none' });
  expect(backend.calls.create).toBe(0);
  expect(unwrap(api.approval(approval, a.id)).state).toBe('invalid');
  unwrap(await host.close());
});
it('K08 denies isolated execution, retains only audit metadata and bounds searches by a snapshot', async () => {
  const { host, api, client, backend, grant } = await setup();
  for (let i = 0; i < 3; i++)
    expect(status(await client.submit(grant.id, { ...f.Request, isolation: 'isolated' }))).toBe('ISOLATION');
  expect(backend.calls.create).toBe(0);
  const admin = unwrap(api.admin('audit', 'lab'));
  let page = unwrap(await api.listAudit(admin, 'lab', 2)),
    count = 0;
  const ceiling = page.next?.ceiling;
  expect(ceiling).toBeDefined();
  for (;;) {
    for (const row of page.items) {
      expect(row.sequence).toBeLessThanOrEqual(ceiling ?? 0);
      if (row.code === 'ISOLATION') count++;
      expect(row).not.toHaveProperty('args');
    }
    if (!page.next) break;
    page = unwrap(await api.listAudit(admin, 'lab', 2, page.next));
  }
  expect(count).toBe(3);
  expect(status(await api.listAudit(admin, 'other', 1))).toBe('DENIED');
  unwrap(await host.close());
});
it('K03 serializes observers independently, gaps a stalled listener and drops revoked queues', async () => {
  const { api, grants, client, host, waiting } = await setup({ instance: { eventDepth: 1 } });
  const g = unwrap(
    await api.grant(grants, {
      subject: f.Subject,
      action: 'observe',
      targetId: 'execution',
      approval: false,
      until: 5000,
    }),
  );
  const latch = Promise.withResolvers<void>(),
    seen: [number, P.Json | undefined][] = [];
  const slow = unwrap(client.subscribe(g.id, 'execution', () => latch.promise));
  const fast = unwrap(
    client.subscribe(g.id, 'execution', (ev) => {
      seen.push([ev.seq, ev.data['phase']]);
      throw new Error('private');
    }),
  );
  const a = await waiting();
  await nextTurn();
  unwrap(await api.decide(unwrap(api.admin('approval', 'lab')), a.id, a.fingerprint, true));
  await nextTurn();
  expect(slow.state).toBe('gap');
  expect(fast.state).toBe('active');
  expect(seen).toEqual([
    [1, 'waiting'],
    [2, 'ready'],
    [3, 'intent'],
    [4, 'settled'],
  ]);
  unwrap(await api.revoke(grants, g.id));
  expect(fast.state).toBe('closed');
  latch.resolve();
  unwrap(client.unsubscribe(slow));
  expect(slow.state).toBe('gap');
  unwrap(await host.close());
});
it('P15 does not install a backend by default and rejects unsupported isolation', async () => {
  const options = testOptions();
  delete options.backend;
  const host = createKernel(options);
  unwrap(await host.start());
  const api = unwrap(host.management()),
    client = await testClient(api);
  const g = unwrap(await api.grant(unwrap(api.admin('grants', 'lab')), invokeGrant()));
  expect(status(await client.submit(g.id, f.Request))).toBe('UNAVAILABLE');
  expect(status(await client.submit(g.id, { ...f.Request, isolation: 'isolated' }))).toBe('ISOLATION');
  expect(status(await client.byKey('k1'))).toBe('NOT_FOUND');
  unwrap(await host.close());
});

it('K12 counts pending work per subject separately from actual execution slots', async () => {
  const { host, api, client, backend, grants, approval, waiting, grant } = await setup({
    instance: { maxActive: 1, maxPerSubject: 1, maxPending: 1 },
  });
  const gate = Promise.withResolvers<void>();
  backend.gate = gate.promise;
  const a = await waiting();
  expect(status(await client.submit(grant.id, { ...f.Request, key: 'alice2' }))).toBe('BUSY');
  const bob = await testClient(api, f.Message.recipient);
  const bobGrant = unwrap(await api.grant(grants, { ...invokeGrant(true), subject: f.Message.recipient }));
  const other = unwrap(await bob.submit(bobGrant.id, f.Request));
  expect(other.phase).toBe('waiting');
  expect(unwrap(host.health()).active).toBe(0);
  unwrap(await api.decide(approval, a.id, a.fingerprint, true));
  await nextTurn();
  expect(unwrap(host.health()).active).toBe(1);
  const next = unwrap(await client.submit(grant.id, { ...f.Request, key: 'alice2' }));
  const second = unwrap(api.approval(approval, next.approvalId ?? ''));
  unwrap(await api.decide(approval, second.id, second.fingerprint, true));
  await nextTurn();
  expect(unwrap(await client.get(next.id)).phase).toBe('ready');
  expect(backend.calls.execute).toBe(1);
  gate.resolve();
  await nextTurn();
  expect(backend.calls.execute).toBe(2);
  expect(unwrap(await bob.cancel(other.id)).receipt?.effect).toBe('none');
  unwrap(await host.close());
});

it('K06 refuses a non-boolean input verdict from a JavaScript validator', async () => {
  const backend = new TestBackend();
  const declaration = backend.counter.declaration;
  const validator = { ...backend.counter.validator, accepts: () => 'yes' as unknown as boolean };
  const host = createKernel({ ...testOptions(backend), definitions: [{ declaration, validator }] });
  unwrap(await host.start());
  try {
    const api = unwrap(host.management());
    const client = await testClient(api);
    const g = unwrap(await api.grant(unwrap(api.admin('grants', 'lab')), invokeGrant()));
    expect(status(await client.submit(g.id, f.Request))).toBe('INVALID');
    expect(backend.calls.create).toBe(0);
  } finally {
    unwrap(await host.close());
  }
});

it('K06 quarantines a write with a non-boolean result verdict instead of publishing its output', async () => {
  const backend = new TestBackend();
  const declaration = backend.counter.declaration;
  const validator = { ...backend.counter.validator, returns: () => 1 as unknown as boolean };
  const host = createKernel({ ...testOptions(backend), definitions: [{ declaration, validator }] });
  unwrap(await host.start());
  try {
    const api = unwrap(host.management());
    const client = await testClient(api);
    const g = unwrap(await api.grant(unwrap(api.admin('grants', 'lab')), invokeGrant()));
    const op = unwrap(await client.submit(g.id, f.Request));
    await nextTurn();
    const view = unwrap(await client.get(op.id));
    expect(view.phase).toBe('review');
    expect(view.receipt).not.toHaveProperty('result');
    expect(unwrap(await client.submit(g.id, f.Request)).id).toBe(op.id);
    expect(backend.calls.execute).toBe(1);
  } finally {
    unwrap(await host.close());
  }
});

it('K16 never treats a mock adapter’s own isolation claim as authorization', async () => {
  const { host, client, backend, grant } = await setup();
  try {
    backend.observation.kind = 'isolated';
    expect(status(await client.submit(grant.id, f.Request))).toBe('ISOLATION');
    expect(backend.calls.create).toBe(0);
  } finally {
    unwrap(await host.close());
  }
});

it.each(['identity', 'grant'] as const)(
  'P03/P04 retain the original %s budget through admission and approval',
  async (short) => {
    const { api, host, backend, clock, approval, grants, client } = await setup();
    try {
      const submitter = await testClient(api, f.Subject, short === 'identity' ? 1100 : 5000);
      const grant = unwrap(await api.grant(grants, invokeGrant(true, short === 'grant' ? 1100 : 5000)));
      // The wall clock stalls for most of the original lifetime, including
      // time spent probing the backend before transaction A.
      clock.advance(0, 80);
      const probe = backend.probe.bind(backend);
      backend.probe = async () => {
        clock.advance(0, 10);
        backend.probe = probe;
        return probe();
      };
      const op = unwrap(await submitter.submit(grant.id, f.Request));
      const ticket = unwrap(api.approval(approval, op.approvalId ?? ''));
      clock.advance(0, 10);
      expect(status(await api.decide(approval, ticket.id, ticket.fingerprint, true))).toBe('STALE');
      await nextTurn();
      expect(unwrap(await client.get(op.id))).toMatchObject({
        phase: 'settled',
        cleanup: 'clear',
        receipt: { code: 'TIMEOUT', effect: 'none' },
      });
      expect(ticket.until).toBe(1010);
      expect(backend.calls.create).toBe(0);
      expect(backend.calls.execute).toBe(0);
    } finally {
      unwrap(await host.close());
    }
  },
);

it('P03/P07 an approval within the original lifetime can still run once', async () => {
  const { api, host, backend, clock, approval, grant, client } = await setup();
  try {
    const submitter = await testClient(api, f.Subject, 1100);
    clock.advance(0, 90);
    const op = unwrap(await submitter.submit(grant.id, f.Request));
    const ticket = unwrap(api.approval(approval, op.approvalId ?? ''));
    clock.advance(0, 9);
    unwrap(await api.decide(approval, ticket.id, ticket.fingerprint, true));
    await nextTurn();
    expect(unwrap(await client.get(op.id)).receipt).toMatchObject({ reason: 'succeeded', effect: 'applied' });
    expect(unwrap(await client.submit(grant.id, f.Request)).id).toBe(op.id);
    expect(backend.calls.execute).toBe(1);
  } finally {
    unwrap(await host.close());
  }
});

it('P03/P07 a renewed handle cannot extend a queued operation past its original binding', async () => {
  const { api, host, backend, clock, grants, client } = await setup();
  const gate = Promise.withResolvers<void>();
  try {
    const grant = unwrap(await api.grant(grants, invokeGrant()));
    const short = await testClient(api, f.Subject, 1100);
    backend.gate = gate.promise;
    unwrap(await client.submit(grant.id, { ...f.Request, key: 'occupant' }));
    await nextTurn();
    expect(backend.calls.execute).toBe(1);
    clock.advance(0, 90);
    const queued = unwrap(await short.submit(grant.id, f.Request));
    const renewed = await testClient(api, f.Subject, 5000);
    expect(unwrap(await renewed.submit(grant.id, f.Request)).id).toBe(queued.id);
    await nextTurn();
    clock.advance(0, 10);
    await nextTurn();
    gate.resolve();
    await nextTurn();
    expect(backend.calls.execute).toBe(1);
    expect(unwrap(await renewed.get(queued.id)).receipt).toMatchObject({ code: 'TIMEOUT', effect: 'none' });
    expect(unwrap(host.health())).toMatchObject({ active: 0, blocked: 0, admitting: true });
  } finally {
    gate.resolve();
    unwrap(await host.close());
  }
});
