import { expect, it } from 'vitest';
import { createKernel } from '@omnioperator/composition';
import * as P from '@omnioperator/protocols';
import {
  ManualClock,
  TestBackend,
  nextTurn,
  fixtures,
  invokeGrant,
  status,
  testOptions,
  testClient,
  unwrap,
  withTempDirectory,
} from '@omnioperator/testing';

const f = fixtures();
for (const kind of ['memory', 'sqlite'] as const) {
  it(kind + ' SDK admits one effect, grants exact versions and persists task transitions', () =>
    withTempDirectory(async (directory) => {
      const backend = new TestBackend();
      const options = { ...testOptions(backend), storage: { kind, directory } };
      const host = createKernel(options);
      expect(status(host.management())).toBe('CLOSED');
      expect(unwrap(await host.start()).admitting).toBe(true);
      const api = unwrap(host.management()),
        client = await testClient(api);
      expect(Object.isFrozen(client)).toBe(true);
      expect(client).not.toHaveProperty('admin');
      expect(client).not.toHaveProperty('handle');
      const admin = unwrap(api.admin('grants', 'lab'));
      expect(unwrap(await client.discover('test.count', 'counter1'))).toEqual([]);
      const grant = unwrap(await api.grant(admin, invokeGrant()));
      expect(unwrap(await client.discover('test.count', 'counter1'))[0]?.ref).toEqual(f.CapabilityRef);
      const task = unwrap(await client.createTask('task'));
      expect(unwrap(await client.createTask('task'))).toEqual(task);
      const first = { ...f.Request, taskId: task.id };
      backend.fault = 'before-effect';
      const view = unwrap(await client.submit(grant.id, first));
      await nextTurn();
      const retryable = unwrap(await client.readTask(task.id));
      expect(retryable.state).toBe('retryable');
      expect(status(await client.cancelTask(task.id, 1))).toBe('STALE');
      backend.fault = 'none';
      const retry = { ...first, key: 'retry', retryOf: view.id };
      const bytes = unwrap(
        P.encode({ protocol: 'p07', version: '1.0.0', kind: 'request', traceId: 'trace', body: retry }),
      );
      const retryView = unwrap(await client.submitFrame(grant.id, bytes));
      await nextTurn();
      expect(unwrap(await client.readTask(task.id))).toMatchObject({
        state: 'succeeded',
        attempts: [view.id, retryView.id],
      });
      expect(unwrap(await client.byKey('retry')).receipt?.result).toEqual({ count: 1 });
      expect(backend.calls.execute).toBe(2);
      expect(unwrap(api.metrics(unwrap(api.admin('diagnostics', 'lab'))))).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'dispatch_total', value: 2 })]),
      );
      unwrap(await api.revoke(admin, grant.id));
      expect(unwrap(await client.get(retryView.id)).receipt).not.toHaveProperty('result');
      expect(unwrap(await host.close()).complete).toBe(true);
      expect(status(await client.get(view.id))).toBe('CLOSED');
      if (kind === 'sqlite') {
        const second = createKernel(options);
        unwrap(await second.start());
        const rebound = await testClient(unwrap(second.management()));
        expect(unwrap(await rebound.readTask(task.id)).state).toBe('succeeded');
        expect(unwrap(await rebound.byKey('retry')).receipt?.effect).toBe('applied');
        expect(backend.calls.execute).toBe(2);
        unwrap(await second.close());
      }
    }),
  );
}
it('K11 validates durable body, round, receiver and consumption, then deduplicates on redelivery', async () => {
  const clock = new ManualClock();
  const host = createKernel({ ...testOptions(new TestBackend(), clock), instance: { ackMs: 20 } });
  unwrap(await host.start());
  const api = unwrap(host.management()),
    admin = unwrap(api.admin('grants', 'lab'));
  const alice = await testClient(api),
    bob = await testClient(api, f.Message.recipient);
  const { sender, recipient, body, channel } = f.Message;
  const send = unwrap(
    await api.grant(admin, {
      action: 'send',
      subject: sender,
      peer: recipient,
      targetId: channel,
      approval: false,
      until: 5000,
    }),
  );
  const receive = unwrap(
    await api.grant(admin, {
      action: 'receive',
      subject: recipient,
      peer: sender,
      targetId: channel,
      approval: false,
      until: 5000,
    }),
  );
  const id = unwrap(await alice.send(send.id, 'm', recipient, channel, body, 1000));
  expect(unwrap(await alice.send(send.id, 'm', recipient, channel, body, 1000))).toBe(id);
  expect(status(await alice.send(send.id, 'm', recipient, channel, {}, 1000))).toBe('CONFLICT');
  expect(status(await alice.receive(receive.id, channel))).toBe('DENIED');
  const d = unwrap(await bob.receive(receive.id, channel));
  if (!d) throw new Error();
  expect(status(await bob.consume({ ...d, message: { ...d.message, body: null } }))).toBe('CONFLICT');
  const a = unwrap(await bob.consume(d));
  expect(unwrap(await bob.consume(d))).toEqual(a);
  clock.advance(20);
  const second = unwrap(await bob.receive(receive.id, channel));
  if (!second) throw new Error();
  expect(second.number).toBe(2);
  expect(status(await bob.ack(a))).toBe('STALE');
  expect(status(await bob.ack({ ...a, number: second.number }))).toBe('STALE');
  const ack = unwrap(await bob.consume(second));
  unwrap(await bob.ack(ack));
  unwrap(await bob.ack(ack));
  expect(unwrap(await alice.messageStatus(id))).toEqual({ state: 'acked', number: 2 });
  const next = unwrap(await alice.send(send.id, 'm2', recipient, channel, body, 1000));
  unwrap(await api.revoke(admin, send.id));
  expect(unwrap(await bob.receive(receive.id, channel))).toBeUndefined();
  expect(unwrap(await alice.messageStatus(next)).state).toBe('failed');
  unwrap(await host.close());
});
it('K11 a rejected late ack cannot re-open the same round if wall time lags', async () => {
  const clock = new ManualClock();
  const host = createKernel({ ...testOptions(new TestBackend(), clock), instance: { ackMs: 20 } });
  unwrap(await host.start());
  try {
    const api = unwrap(host.management());
    const admin = unwrap(api.admin('grants', 'lab'));
    const { sender, recipient, body, channel } = f.Message;
    const alice = await testClient(api, sender),
      bob = await testClient(api, recipient);
    const policy = { targetId: channel, approval: false, until: 5000 };
    const send = unwrap(
      await api.grant(admin, { ...policy, action: 'send', subject: sender, peer: recipient }),
    );
    const receive = unwrap(
      await api.grant(admin, { ...policy, action: 'receive', subject: recipient, peer: sender }),
    );
    const id = unwrap(await alice.send(send.id, 'm', recipient, channel, body, 1000));
    const first = unwrap(await bob.receive(receive.id, channel));
    if (!first) throw Error('Missing delivery');
    const old = unwrap(await bob.consume(first));
    clock.advance(0, 20);
    expect(status(await bob.ack(old))).toBe('STALE');
    expect(status(await bob.ack(old))).toBe('STALE');
    const second = unwrap(await bob.receive(receive.id, channel));
    if (!second) throw Error('Missing redelivery');
    expect(second.number).toBe(2);
    const next = unwrap(await bob.consume(second));
    clock.advance(0, 19);
    unwrap(await bob.ack(next));
    expect(unwrap(await alice.messageStatus(id))).toEqual({ state: 'acked', number: 2 });
  } finally {
    unwrap(await host.close());
  }
});
it('K12 serializes competing writers, renews and holds a slot until a matching proof', async () => {
  const clock = new ManualClock(),
    backend = new TestBackend(),
    gate = Promise.withResolvers<void>();
  backend.gate = gate.promise;
  backend.holdStop = true;
  const host = createKernel({ ...testOptions(backend, clock), instance: { leaseMs: 100 } });
  unwrap(await host.start());
  const api = unwrap(host.management()),
    client = await testClient(api);
  const g = unwrap(await api.grant(unwrap(api.admin('grants', 'lab')), invokeGrant()));
  const first = unwrap(await client.submit(g.id, f.Request));
  const second = unwrap(await client.submit(g.id, { ...f.Request, key: 'k2' }));
  await nextTurn();
  expect(backend.calls.execute).toBe(1);
  for (let i = 0; i < 4; i++) {
    clock.advance(50);
    await nextTurn();
  }
  expect(unwrap(await client.get(first.id)).phase).toBe('intent');
  gate.resolve();
  await nextTurn();
  expect(unwrap(host.health())).toMatchObject({ active: 1, blocked: 1 });
  expect(unwrap(await client.get(second.id)).phase).toBe('ready');
  backend.holdStop = false;
  unwrap(await api.inspect(unwrap(api.admin('review', 'lab')), first.id));
  await nextTurn();
  expect(backend.counter.count).toBe(2);
  expect(unwrap(host.health()).active).toBe(0);
  expect(unwrap(await host.close()).complete).toBe(true);
});

it('K03 frees silent subscriptions at either identity or grant expiry without waiting for an event', async () => {
  const clock = new ManualClock();
  const host = createKernel({ ...testOptions(new TestBackend(), clock), instance: { maxSubscriptions: 1 } });
  unwrap(await host.start());
  try {
    const api = unwrap(host.management());
    const admin = unwrap(api.admin('grants', 'lab'));
    const client = await testClient(api);
    const short = await testClient(api, f.Subject, 1020);
    const observe = async (until: number) =>
      unwrap(
        await api.grant(admin, {
          action: 'observe',
          subject: f.Subject,
          targetId: 'execution',
          until,
          approval: false,
        }),
      ).id;
    const a = await observe(1010);
    const b = await observe(5000);
    const listen = () => {};
    const first = unwrap(client.subscribe(a, 'execution', listen));
    expect(status(short.subscribe(b, 'execution', listen))).toBe('LIMIT');
    clock.advance(10);
    const second = unwrap(short.subscribe(b, 'execution', listen));
    expect(first.state).toBe('closed');
    clock.advance(10);
    await nextTurn();
    expect(second.state).toBe('closed');
    const third = unwrap(client.subscribe(b, 'execution', listen));
    unwrap(client.unsubscribe(first));
    unwrap(client.unsubscribe(third));
    unwrap(client.unsubscribe(third));
    expect(status(short.unsubscribe(third))).toBe('DENIED');
  } finally {
    unwrap(await host.close());
  }
});

it('K16 captures host choices once while leaving the supplied objects mutable', async () => {
  const backend = new TestBackend();
  const options = testOptions(backend);
  const instance = { maxSubscriptions: 1 };
  const binding = options.backend;
  if (!binding) throw new Error();
  const config = { ...options, backend: { ...binding }, instance };
  const host = createKernel(config);
  for (const { actor } of config.principals) actor.spaceId = 'other';
  config.backend.adapter = new TestBackend();
  config.definitions = [];
  instance.maxSubscriptions = 0;
  unwrap(await host.start());
  try {
    const api = unwrap(host.management());
    expect(status(api.admin('identity', 'other'))).toBe('DENIED');
    const client = await testClient(api);
    const grant = unwrap(await api.grant(unwrap(api.admin('grants', 'lab')), invokeGrant()));
    const op = unwrap(await client.submit(grant.id, f.Request));
    await nextTurn();
    expect(unwrap(await client.get(op.id)).receipt?.effect).toBe('applied');
    expect(backend.calls.execute).toBe(1);
  } finally {
    unwrap(await host.close());
  }
});
