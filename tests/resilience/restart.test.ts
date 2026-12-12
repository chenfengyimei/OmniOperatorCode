import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { it, expect } from 'vitest';
import { createKernel } from '@omnioperator/composition';
import {
  ManualClock,
  TestBackend,
  fixtures,
  invokeGrant,
  nextTurn,
  status,
  testOptions,
  testClient,
  unwrap,
  withTempDirectory,
} from '@omnioperator/testing';
const f = fixtures();
it('P12/P14 mismatched checkpoint is refused before startup writes or backend calls', () =>
  withTempDirectory(async (directory) => {
    const backend = new TestBackend();
    const options = { ...testOptions(backend), storage: { kind: 'sqlite' as const, directory } };
    const first = createKernel(options);
    unwrap(await first.start());
    const api = unwrap(first.management()),
      client = await testClient(api);
    const g = unwrap(await api.grant(unwrap(api.admin('grants', 'lab')), invokeGrant()));
    unwrap(await client.submit(g.id, f.Request));
    await nextTurn();
    unwrap(await first.close());
    const path = join(directory, 'kernel.db'),
      db = new DatabaseSync(path);
    db.exec("UPDATE entries SET value=json_set(value,'$.revision',99) WHERE bucket='checkpoint'");
    db.close();
    const bytes = readFileSync(path);
    const second = createKernel(options);
    expect(status(await second.start())).toBe('BLOCKED');
    expect(unwrap(second.health()).admitting).toBe(false);
    expect(readFileSync(path).equals(bytes)).toBe(true);
    expect(backend.calls.execute).toBe(1);
    expect(unwrap(await second.close()).complete).toBe(true);
  }));
it('P20 persisted time high water rejects a clock rollback without losing the lock for subsequent boots', () =>
  withTempDirectory(async (directory) => {
    const clock = new ManualClock();
    const options = {
      ...testOptions(new TestBackend(), clock),
      storage: { kind: 'sqlite' as const, directory },
    };
    const first = createKernel(options);
    unwrap(await first.start());
    const contender = createKernel(options);
    expect(status(await contender.start())).toBe('BUSY');
    clock.advance(100);
    unwrap(await first.close());
    const earlier = createKernel({ ...options, clock: new ManualClock() });
    expect(status(await earlier.start())).toBe('BLOCKED');
    const later = createKernel(options);
    unwrap(await later.start());
    unwrap(await later.close());
  }));
it('P09 SQLite keeps a single inbox record when the ack is lost across a restart', () =>
  withTempDirectory(async (directory) => {
    const clock = new ManualClock();
    const options = {
      ...testOptions(new TestBackend(), clock),
      storage: { kind: 'sqlite' as const, directory },
      instance: { ackMs: 10, maxDeliveries: 2 },
    };
    const first = createKernel(options);
    unwrap(await first.start());
    const api = unwrap(first.management()),
      admin = unwrap(api.admin('grants', 'lab'));
    const { sender, recipient, channel, body } = f.Message;
    const s = await testClient(api, sender),
      r = await testClient(api, recipient);
    const send = unwrap(
      await api.grant(admin, {
        subject: sender,
        action: 'send',
        targetId: channel,
        peer: recipient,
        until: 5000,
        approval: false,
      }),
    );
    const receive = unwrap(
      await api.grant(admin, {
        subject: recipient,
        action: 'receive',
        targetId: channel,
        peer: sender,
        until: 5000,
        approval: false,
      }),
    );
    const id = unwrap(await s.send(send.id, 'once', recipient, channel, body, 3000));
    const d = unwrap(await r.receive(receive.id, channel));
    if (!d) throw new Error();
    const firstAck = unwrap(await r.consume(d));
    expect(firstAck.number).toBe(1);
    unwrap(await first.close());
    clock.advance(10);
    const second = createKernel(options);
    unwrap(await second.start());
    const rebound = await testClient(unwrap(second.management()), recipient);
    const redelivery = unwrap(await rebound.receive(receive.id, channel));
    if (!redelivery) throw new Error();
    expect(redelivery.number).toBe(2);
    expect(redelivery.message.id).toBe(id);
    expect(status(await rebound.ack(firstAck))).toBe('STALE');
    unwrap(await rebound.ack(unwrap(await rebound.consume(redelivery))));
    unwrap(await second.close());
    const db = new DatabaseSync(join(directory, 'kernel.db'), { readOnly: true });
    try {
      const rows = db.prepare("SELECT value FROM entries WHERE bucket='inbox'").all();
      expect(rows.length).toBe(1);
      expect(JSON.parse(String(rows[0]?.['value'])).consumedAt).toBe(1000);
    } finally {
      db.close();
    }
  }));
