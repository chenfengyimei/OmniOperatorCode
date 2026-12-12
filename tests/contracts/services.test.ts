import { test, expect } from 'vitest';
import {
  defaultSettings,
  fail,
  ok,
  validate,
  checkTime,
  pathSegments,
  type Delivery,
} from '@omnioperator/protocols';
import {
  CleanupProbe,
  RegistryProbe,
  PluginProbe,
  CounterCapability,
  counterPlugin,
  ManualSignal,
  ManualClock,
  EventProbe,
  MessageProbe,
  DiagnosticProbe,
  testConfiguration,
  fixtures,
  status,
  unwrap,
} from '@omnioperator/testing';

test('P05 cleanup is reverse ordered, and closing twice will not run work twice', async () => {
  const scope = new CleanupProbe(),
    seen: string[] = [];
  for (const name of ['a', 'b'])
    unwrap(
      scope.own(name, async () => {
        seen.push(name);
        return ok(undefined);
      }),
    );
  expect(status(scope.own('a', async () => ok(undefined)))).toBe('CONFLICT');
  expect(unwrap(await scope.close()).complete).toBe(true);
  expect(unwrap(await scope.close()).complete).toBe(true);
  expect(seen).toEqual(['b', 'a']);
  expect(validate('Health', { ...fixtures().Health, state: 'opening' }).ok).toBe(false);
});
test('P05 paused cleanup prevents release of dependencies until the next successful close', async () => {
  const scope = new CleanupProbe(),
    gate = Promise.withResolvers<void>();
  let entered = 0;
  unwrap(scope.own('lock', async () => ok(undefined)));
  unwrap(
    scope.own('backend', async () => {
      entered++;
      await gate.promise;
      return ok(undefined);
    }),
  );
  expect(unwrap(await scope.close(false)).residual).toEqual(['backend', 'lock']);
  const joined = scope.close();
  gate.resolve();
  expect(unwrap(await joined).complete).toBe(true);
  expect(entered).toBe(1);
});
test('P05 a retry after failed cleanup skips previously cleaned entries', async () => {
  let n = 0;
  const scope = new CleanupProbe();
  unwrap(scope.own('a', async () => (++n === 1 ? fail('BUSY') : ok(undefined))));
  unwrap(scope.own('b', async () => ok(undefined)));
  expect(unwrap(await scope.close()).residual).toEqual(['a']);
  expect(unwrap(await scope.close()).residual).toEqual([]);
});
test('P06 discovers authorized numeric versions, rejects an entire conflicting batch and fences stale refs', () => {
  const registry = new RegistryProbe(),
    base = fixtures().Declaration;
  const defs = ['1.2.0', '1.10.0'].map((version) => ({ ...base, version }));
  const refs = unwrap(registry.register(defs));
  expect(registry.discover(refs).map((r) => r.version)).toEqual(['1.10.0', '1.2.0']);
  expect(registry.discover([])).toEqual([]);
  expect(status(registry.register([base, ...defs]))).toBe('CONFLICT');
  expect(status(registry.resolve(fixtures().CapabilityRef))).toBe('STALE');
  registry.removeAll();
  const newer = unwrap(registry.register(defs));
  expect(registry.discover(refs)).toEqual([]);
  expect(newer[0]?.generation).toBe(2);
  expect(validate('Capability', { ...fixtures().Capability, ref: newer[0] }).ok).toBe(false);
  expect(validate('CapabilityName', 'no_segment').ok).toBe(false);
});
test('P08 rollback emits nothing, revocation loses pending notifications, slow subscribers get a gap', () => {
  const stream = new EventProbe(1);
  stream.publish(false);
  stream.publish(true);
  stream.publish(true);
  stream.complete(true);
  expect(stream.seen).toEqual([1, 2]);
  stream.publish(true);
  stream.complete(false);
  expect(stream.state).toBe('closed');
  expect(stream.seen).toEqual([1, 2]);
  const slow = new EventProbe(1);
  for (let i = 0; i < 3; i++) slow.publish(true);
  slow.complete(true);
  expect(slow.state).toBe('gap');
  expect(slow.seen).toEqual([1]);
  expect(status(validate('Event', { ...fixtures().Event, data: { long: 'x'.repeat(8192) } }))).toBe('LIMIT');
});

function receive(probe: MessageProbe, now: number): Delivery {
  const result = unwrap(probe.receive(now));
  if (!result) throw new Error('Missing delivery');
  return result;
}
test('P09 a lost ack creates another delivery, with a fresh round but no repeated application', () => {
  const inbox = new MessageProbe({ ...defaultSettings, ackMs: 100 });
  const first = receive(inbox, 1000),
    recipient = first.message.recipient;
  const lost = unwrap(inbox.consume(1001, first, recipient));
  expect(unwrap(inbox.receive(1099))).toBeUndefined();
  const second = receive(inbox, 1100);
  expect(second.number).toBe(2);
  expect(second.message.id).toBe(first.message.id);
  expect(status(inbox.ack(1101, lost))).toBe('STALE');
  expect(status(inbox.ack(1101, { ...lost, number: second.number }))).toBe('STALE');
  const ack = unwrap(inbox.consume(1101, second, recipient));
  unwrap(inbox.ack(1102, ack));
  unwrap(inbox.ack(1103, ack));
  expect(inbox.effects).toBe(1);
  expect(inbox.state).toBe('acked');
});
test('P09 changed payload, cross-principal ack, receiver denial and revoked sender are rejected', () => {
  const inbox = new MessageProbe();
  expect(status(inbox.receive(1000, false))).toBe('DENIED');
  const delivery = receive(inbox, 1000),
    recipient = delivery.message.recipient;
  const forged = structuredClone(delivery);
  forged.message.body = 'replacement';
  expect(status(inbox.consume(1000, forged, recipient))).toBe('CONFLICT');
  expect(inbox.effects).toBe(0);
  const ack = unwrap(inbox.consume(1001, delivery, recipient));
  expect(status(inbox.ack(1001, { ...ack, recipient: delivery.message.sender }))).toBe('DENIED');
  inbox.revokeSender();
  expect(unwrap(inbox.receive(1002))).toBeUndefined();
  expect(inbox.state).toBe('failed');
  expect(inbox.effects).toBe(1);
});
test('P09/P17 ackUntil is exclusive and new settings cannot increase the existing budget', () => {
  const settings = { ...defaultSettings, maxDeliveries: 1, ackMs: 50 };
  const inbox = new MessageProbe(settings),
    delivery = receive(inbox, 1000);
  const ack = unwrap(inbox.consume(1001, delivery, delivery.message.recipient));
  settings.maxDeliveries = 8;
  expect(status(inbox.ack(delivery.ackUntil, ack))).toBe('STALE');
  expect(inbox.state).toBe('failed');
  expect(unwrap(inbox.receive(1100))).toBeUndefined();
  const next = new MessageProbe(settings);
  receive(next, 1000);
  expect(receive(next, 1050).number).toBe(2);
});
test('P16 bad content and invalid batches never publish a plugin', async () => {
  const plugin = counterPlugin(new CounterCapability()),
    probe = new PluginProbe(plugin);
  expect(status(await probe.stage({ ...plugin.manifest, content: '0'.repeat(64) }))).toBe('DENIED');
  expect(plugin.calls.factory).toBe(0);
  const conflict = {
    ...plugin.manifest,
    capabilities: [...plugin.manifest.capabilities, ...plugin.manifest.capabilities],
  };
  expect(validate('Manifest', conflict).ok).toBe(false);
  expect(status(validate('Manifest', { ...plugin.manifest, protocol: '2.0.0' }))).toBe('VERSION');
  expect(
    validate('Manifest', {
      ...plugin.manifest,
      capabilities: [{ ...fixtures().Declaration, name: 'kernel.private' }],
    }).ok,
  ).toBe(false);
});
test('P16 trusted plugin drains before unload, closes the old handle and frees once', async () => {
  const plugin = counterPlugin(new CounterCapability()),
    probe = new PluginProbe(plugin);
  unwrap(await probe.stage(plugin.manifest));
  const handle = probe.handle;
  if (!handle) throw new Error('missing handle');
  expect(probe.allowed(handle)).toBe(true);
  const gate = Promise.withResolvers<void>();
  unwrap(
    probe.cleanups.own('last', async () => {
      await gate.promise;
      return ok(undefined);
    }),
  );
  expect(unwrap(await probe.unload(false))).toContain('last');
  expect(probe.allowed(handle)).toBe(false);
  expect(probe.state).toBe('draining');
  expect(status(await probe.stage(plugin.manifest))).toBe('CONFLICT');
  gate.resolve();
  unwrap(await probe.unload());
  unwrap(await probe.unload());
  expect(probe.state).toBe('absent');
  expect(plugin.calls.cleanup).toBe(1);
});
test('P16 failed initialization releases every staged resource', async () => {
  const plugin = counterPlugin(new CounterCapability());
  const probe = new PluginProbe({
    manifest: plugin.manifest,
    factory: async (scope) => {
      await plugin.factory(scope);
      throw new Error('injected');
    },
  });
  expect(status(await probe.stage(plugin.manifest))).toBe('INTERNAL');
  expect(probe.state).toBe('absent');
  expect(plugin.calls.cleanup).toBe(1);
});

test('P17 exact origin, revision and digest follow effective values, no partial update', () => {
  const config = testConfiguration.resolveConfig;
  const a = unwrap(config({ maxActive: 12 }, { maxActive: 8 }));
  expect(a.values.maxActive).toBe(8);
  expect(a.origins.maxActive).toBe('instance');
  expect(a.origins.closeMs).toBe('default');
  const b = unwrap(config({ maxActive: 8 }, {}, a));
  expect(b.revision).toBe(1);
  expect(b.origins.maxActive).toBe('host');
  expect(unwrap(config({}, {}, b)).revision).toBe(2);
  expect(status(config({ maxActive: 2 }, {}, a))).toBe('INVALID');
  const bypass = { maxActive: 8, bypassApproval: true };
  expect(status(config(bypass, {}, a))).toBe('INVALID');
  expect(a.values.maxActive).toBe(8);
  expect(validate('ConfigSnapshot', { ...a, values: { ...a.values, closeMs: 100 } }).ok).toBe(false);
});

test('P18 diagnostics drop unregistered names, raw errors, overflow and sink failures without retries', () => {
  const sink = new DiagnosticProbe(),
    d = fixtures().Diagnostic;
  sink.emit({ ...d, event: 'external' });
  sink.emit({ ...d, secret: 'sensitive' });
  for (let i = 0; i < 1025; i++) sink.emit(d);
  expect(sink.dropped).toBe(3);
  expect(sink.pending.length).toBe(1024);
  expect(JSON.stringify(sink.pending)).not.toContain('sensitive');
  let calls = 0;
  sink.flush(() => {
    calls++;
    throw new Error('output');
  });
  expect(calls).toBe(1024);
  expect(sink.dropped).toBe(1027);
  expect(validate('Sample', { name: 'startup_ms', value: 12, at: 1012 }).ok).toBe(true);
  expect(validate('Sample', { name: 'tagged', value: 12, at: 1012 }).ok).toBe(false);
});
test('P19 audit ordering and page ceiling never expose raw parameters or inconsistent positions', () => {
  const a = fixtures().Audit,
    b = { ...a, id: 'au2', ordinal: 1 };
  const page = { items: [a, b], next: { sequence: 1, ordinal: 1, ceiling: 2 } };
  expect(validate('AuditPage', page).ok).toBe(true);
  expect(validate('AuditPage', { ...page, items: [b, a] }).ok).toBe(false);
  expect(validate('AuditPage', { ...page, items: [a, a] }).ok).toBe(false);
  expect(validate('AuditPage', { ...page, next: { ...page.next, ceiling: 0 } }).ok).toBe(false);
  expect(validate('Audit', { ...a, args: { key: 'secret' } }).ok).toBe(false);
});
test('P20 wall or monotonic expiry, cancellation and clock rollback', async () => {
  const clock = new ManualClock(),
    signal = new ManualSignal();
  clock.advance(49);
  expect(status(checkTime(clock.sample(), 1050, 250))).toBe('ok');
  const pending = clock.waitUntil(250, signal);
  clock.advance(0, 1);
  expect(status(checkTime(clock.sample(), 1050, 250))).toBe('TIMEOUT');
  expect(status(await pending)).toBe('ok');
  const waiting = clock.waitUntil(300, signal);
  signal.abort();
  expect(status(await waiting)).toBe('CANCELLED');
  const wake = new ManualClock();
  wake.advance(50, 1);
  expect(status(checkTime(wake.sample(), 1050, 250))).toBe('TIMEOUT');
  const pendingWake = wake.waitUntil(300, new ManualSignal());
  wake.advance(-51, 0);
  expect(status(await pendingWake)).toBe('BLOCKED');
  expect(wake.sample().trusted).toBe(false);
  expect(status(checkTime(wake.sample(), 1050, 250))).toBe('BLOCKED');
  expect(status(checkTime({ ...wake.sample(), trusted: true }, 1050, 250, 1000))).toBe('BLOCKED');
});

test('P20 reject traversal, ambiguous device names and unsafe segments before resolving a host path', () => {
  expect(unwrap(pathSegments(['workspace', 'records.db']))).toEqual(['workspace', 'records.db']);
  for (const invalid of [
    '.',
    '..',
    'db.',
    'con.db',
    'lpt1',
    'aux',
    'nul',
    'prn.txt',
    'com9',
    'a/b',
    'a\\b',
    'CON',
    'x:db',
  ]) {
    expect(status(pathSegments([invalid]))).toBe('INVALID');
  }
  expect(pathSegments(Array(32).fill('x')).ok).toBe(true);
  expect(pathSegments(Array(33).fill('x')).ok).toBe(false);
});
