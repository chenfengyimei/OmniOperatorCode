import { test, expect } from 'vitest';
import * as SB from '@omnioperator/sb-contracts';
import { fixtures, hash, MockProvider, signal, unwrap } from './fixtures.js';

const ids = Object.keys(fixtures()) as (keyof SB.RecordsByProtocol)[];
test.each(ids)('%s accepts only a canonical, detached, correctly versioned record', (id) => {
  const input = fixtures()[id];
  const record = unwrap(SB.validate(id, input));
  expect(record).toEqual(input);
  expect(record).not.toBe(input);
  const packet = unwrap(SB.encode(id, input));
  expect(unwrap(SB.decode(id, packet))).toEqual(input);
  expect(SB.validate(id, { ...input, unknown: true }).ok).toBe(false);
  expect(SB.validate(id, null).ok).toBe(false);
  const text = new TextDecoder().decode(packet);
  const data = (s: string) => new TextEncoder().encode(s);
  expect(SB.decode(id, data(text.replace('"version":"1.0.0"', '"version":"2.0.0"')))).toMatchObject({
    error: { code: 'VERSION' },
  });
  expect(SB.decode(id, data('{"kind":"' + id + '",' + text.slice(1))).ok).toBe(false);
  expect(SB.decode(id, data(text + ' ')).ok).toBe(false);
  expect(SB.decode(id === 'sb01' ? 'sb02' : 'sb01', packet).ok).toBe(false);
});
test('semantic rejections also apply in nested records and at exact budget boundaries', () => {
  const f = fixtures();
  const bad: SB.RecordsByProtocol = {
    sb01: { ...f.sb01, until: f.sb01.deadline + 1 },
    sb02: { features: ['read', 'read'] },
    sb03: { ...f.sb03, workspace: { ...f.sb04, writable: ['.'] } },
    sb04: { ...f.sb04, readable: ['src/../private'] },
    sb05: { ...f.sb05, revision: 0 },
    sb06: { ...f.sb06, args: ['a\0b'] },
    sb07: { ...f.sb07, outputBytes: 0 },
    sb08: { mode: 'offline', routes: f.sb08.routes },
    sb09: { ...f.sb09, until: 0 },
    sb10: { ...f.sb10, checks: [{ feature: 'read', level: 'verified', proof: hash }] },
    sb11: { ...f.sb11, effect: 'unknown' },
    sb12: { ...f.sb12, evidence: { ...f.sb11, attempt: { ...f.sb01, fence: 2 } } },
  };
  for (const id of ids) expect(SB.validate(id, bad[id]).ok, id).toBe(false);
  expect(SB.validate('sb01', { ...f.sb01, until: f.sb01.deadline }).ok).toBe(true);
  expect(SB.validate('sb03', { ...f.sb03, program: { ...f.sb06, cwd: '..' } }).ok).toBe(false);
  expect(SB.validate('sb07', { wallMs: 1, concurrent: 1, outputBytes: 1 }).ok).toBe(true);
  expect(SB.validate('sb11', { ...f.sb11, stopDigest: undefined }).ok).toBe(false);
  expect(SB.validate('sb12', { ...f.sb12, evidence: { ...f.sb11, stopped: false } }).ok).toBe(false);
  expect(SB.validate('sb09', { ...f.sb09, secret: 'test-only' }).ok).toBe(false);
  expect(SB.decode('sb01', new Uint8Array(65537))).toMatchObject({ error: { code: 'LIMIT' } });
  expect(SB.decode('sb02', new Uint8Array([0xff])).ok).toBe(false);
  let invoked = false;
  expect(
    SB.validate('sb07', {
      ...f.sb07,
      get wallMs() {
        invoked = true;
        return 2;
      },
    }).ok,
  ).toBe(false);
  expect(invoked).toBe(false);
});
test('network routes and references are a closed, one-to-one mapping', () => {
  const f = fixtures();
  const policy: SB.Policy = { ...f.sb03, mode: 'custom-scope', network: f.sb08, credentials: [f.sb09] };
  expect(SB.validate('sb03', policy).ok).toBe(true);
  for (const credentials of [
    [],
    [f.sb09, f.sb09],
    [{ ...f.sb09, until: 0 }],
    [{ ...f.sb09, routeId: 'other' }],
  ])
    expect(SB.validate('sb03', { ...policy, credentials }).ok).toBe(false);
  for (const host of ['a..test', 'a:443', 'user@host', '-abc', 'a/b'])
    expect(SB.validate('sb08', { ...f.sb08, routes: [{ ...f.sb08.routes[0], host }] }).ok).toBe(false);
  const rotated = { ...policy, credentials: [{ ...f.sb09, revision: 2 }] };
  expect(unwrap(SB.policyDigest(rotated))).not.toBe(unwrap(SB.policyDigest(policy)));
});
test('environment state transitions are monotonic, reject stale writers and never reopen', () => {
  const f = fixtures();
  let env: SB.Environment = { ...f.sb05, state: 'creating', revision: 1 };
  expect(SB.transition(env, 'running', 1)).toMatchObject({ error: { code: 'CONFLICT' } });
  for (const state of ['ready', 'running', 'stopping', 'held', 'stopping', 'destroyed'] as const) {
    expect(SB.transition(env, state, env.revision - 1)).toMatchObject({ error: { code: 'STALE' } });
    const next = unwrap(SB.transition(env, state, env.revision));
    expect(next.revision).toBe(env.revision + 1);
    env = next;
  }
  expect(SB.transition(env, 'ready', env.revision).ok).toBe(false);
  expect(
    SB.transition({ ...f.sb05, revision: Number.MAX_SAFE_INTEGER }, 'running', Number.MAX_SAFE_INTEGER),
  ).toMatchObject({ error: { code: 'LIMIT' } });
});
test('test provider has no isolation claims and cannot mint a second execution from a handle', async () => {
  const f = fixtures();
  const provider = new MockProvider();
  const port: SB.Provider = provider;
  expect(unwrap(await port.probe('b'))).toMatchObject({ kind: 'mock', bootId: 'b' });
  expect(port.describeCapabilities()).toEqual([]);
  const handle = unwrap(await port.create(f.sb01, f.sb03));
  expect((await port.create(f.sb01, f.sb03)).ok).toBe(false);
  expect((await port.execute({} as SB.Handle, signal)).ok).toBe(false);
  const result = unwrap(await port.execute(handle, signal));
  expect(result.evidence.stopped).toBe(false);
  expect((await port.execute(handle, signal)).ok).toBe(false);
  unwrap(await port.cancel(handle));
  unwrap(await port.cancel(handle));
  const proof = unwrap(await port.destroy(handle));
  expect(unwrap(await port.destroy(handle))).toEqual(proof);
  expect(unwrap(await port.inspect(f.sb01))).toEqual(proof);
  expect((await port.inspect({ ...f.sb01, bootId: 'other' })).ok).toBe(false);
  expect(provider.calls).toEqual({ execute: 1, cancel: 1, destroy: 1 });
});
