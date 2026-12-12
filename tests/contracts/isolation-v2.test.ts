import { expect, test } from 'vitest';
import * as P from '@omnioperator/protocols';
import { sealProbe, type ProbeScope } from '@omnioperator/protocols/isolation-v2';
import { unwrap, hash } from '../sandbox/fixtures.js';

const observation: P.Probe = { backendId: 'backend', revision: 1, kind: 'isolated', available: true };
const scope: ProbeScope = {
  version: '2.0.0',
  bootId: 'boot',
  targetId: 'root',
  binding: hash,
  observedAt: 1000,
  until: 1300,
};
const request: P.Request = {
  key: 'key',
  capability: { name: 'sandbox.run', version: '2.0.0', generation: 1 },
  targetId: 'root',
  args: { binding: hash },
  isolation: 'isolated',
  timeoutMs: 5000,
};
const proof: P.Attestation = {
  backendId: 'backend',
  bootId: 'boot',
  revision: 1,
  level: 'isolated',
  until: 1800,
};
const check = (probe: P.Probe, r = request, a = proof, now = 1100) =>
  P.backendCheck('isolated', r, probe, a, 'boot', now);
const validate = (q: P.Probe) => unwrap(P.validate('Probe', q));
const fresh = () => validate(unwrap(sealProbe(observation, scope)));

test('P15 wire-compatible values, copies and a repeated validation cannot recreate an isolated probe', () => {
  const issued = unwrap(sealProbe(observation, scope));
  expect(check(observation).ok).toBe(false);
  expect(check(validate(structuredClone(issued))).ok).toBe(false);
  expect(check(validate(JSON.parse(JSON.stringify(issued)))).ok).toBe(false);
  const live = validate(issued);
  expect(check(validate(issued)).ok).toBe(false);
  expect(check(validate(live)).ok).toBe(false);
  expect(check(live).ok).toBe(true);
  expect(check(live).ok).toBe(false);
  expect(P.backendCheck('mock', request, fresh(), proof, 'boot', 1100).ok).toBe(false);
});
test('P15 v2 requires the exact clocks, trusted scope and proof ceiling', () => {
  for (const patch of [
    { targetId: 'other' },
    { args: { binding: hash, extra: true } },
    { args: { binding: 'b'.repeat(64) } },
    { isolation: 'mock' as const },
  ]) {
    expect(check(fresh(), { ...request, ...patch }).ok).toBe(false);
  }
  for (const patch of [
    { bootId: 'old' },
    { revision: 2 },
    { level: 'mock' as const },
    { backendId: 'wrong' },
    { until: 1100 },
    { until: 2101 },
  ]) {
    expect(check(fresh(), request, { ...proof, ...patch }).ok).toBe(false);
  }
  for (const t of [999, 1300, Number.NaN]) expect(check(fresh(), request, proof, t).ok).toBe(false);
  expect(sealProbe(observation, { ...scope, version: '3.0.0' as ProbeScope['version'] }).ok).toBe(false);
  expect(sealProbe({ ...observation, kind: 'mock' }, scope).ok).toBe(false);
  expect(sealProbe(observation, { ...scope, until: 2001 }).ok).toBe(false);
});
