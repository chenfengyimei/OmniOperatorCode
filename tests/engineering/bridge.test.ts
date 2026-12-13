import { test, expect } from 'vitest';
import { exchange, openPeer } from '@omnioperator/engineering-host/bridge-v1';
import { openEngineeringLedger } from '@omnioperator/engineering-host';
import { hash } from '@omnioperator/cp-core';
test('N79 mismatched pins, lost ack, suspended effect, stale generation and independent stop proof', async () => {
  const ledger = openEngineeringLedger('project', 'owner');
  const pins = {
    project: 'project',
    program: hash(1),
    workspace: hash(2),
    policy: hash(3),
    guest: hash(4),
    generation: 1,
    expires: 2000,
  };
  const key = hash(pins);
  let count = 0,
    stopped = false,
    now = 10;
  const port = {
    allowed: (s: string) => s === key,
    async submit(): Promise<never> {
      count++;
      throw Error('lost');
    },
    async inspect() {
      return { operation: 'op', evidence: hash(1), effect: 'known' as const, stopped };
    },
  };
  const send = (method: 'inspect' | 'submit', raw = pins) =>
    exchange(
      openPeer(ledger, pins, port, () => now),
      raw,
      method,
      key,
      () => now,
    );
  await expect(send('submit', { ...pins, policy: hash(5) })).rejects.toThrow();
  expect((await send('inspect')).state).toBe('missing');
  await expect(send('submit')).rejects.toThrow('lost');
  expect((await send('submit')).state).toBe('review');
  expect((await send('inspect')).state).toBe('review');
  stopped = true;
  now = 3000;
  await expect(send('submit')).rejects.toThrow();
  expect((await send('inspect')).state).toBe('verified');
  expect(count).toBe(1);
  const changed = { ...pins, generation: 2 };
  await expect(
    exchange(
      openPeer(ledger, changed, port, () => now),
      changed,
      'inspect',
      key,
      () => now,
    ),
  ).rejects.toThrow('CONFLICT');
  const peer = openPeer(ledger, pins, port, () => now);
  const { session } = await peer.hello(hash('nonce'), hash(['vz-v1', pins]));
  const frame = { session, key, method: 'inspect' as const };
  await peer.forward(frame);
  await expect(peer.forward(frame)).rejects.toThrow('STALE');
  ledger.close();
});
