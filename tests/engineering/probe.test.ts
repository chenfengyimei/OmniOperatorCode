import { test, expect } from 'vitest';
import * as P from '@omnioperator/protocols';
import { sealSet } from '@omnioperator/protocols/isolation-v3';
import { unwrap, hash } from '../sandbox/fixtures.js';
const cap = { name: 'sandbox.run', version: '3.0.0', generation: 1 };
const probe = { kind: 'isolated' as const, available: true, backendId: 'linux', revision: 1 };
const proof = { backendId: 'linux', revision: 1, level: 'isolated' as const, bootId: 'b', until: 800 };
const scope = { bootId: 'b', targetId: 't', observedAt: 100, until: 400 };
const request: P.Request = {
  key: 'r',
  targetId: 't',
  args: { binding: hash },
  timeoutMs: 900,
  isolation: 'isolated',
  capability: cap,
};
function issue(rows: P.Request[] = [request]) {
  return unwrap(sealSet(probe, scope, rows));
}
function use(r: P.Request, p = issue(), now = 101) {
  return P.backendCheck('isolated', r, unwrap(P.validate('Probe', p)), proof, 'b', now).ok;
}
test('P15 V3 exact snapshots, single consumption, expiry, key and target isolation', () => {
  const later = { ...request, key: 's' };
  const arr = [request],
    first = issue(arr);
  arr.push(later);
  expect(use(later, first)).toBe(false);
  const both = issue(arr);
  expect(use(later, both)).toBe(true);
  expect(use(later, both)).toBe(false);
  expect(use(request, structuredClone(issue()))).toBe(false);
  expect(use(request, issue(), 400)).toBe(false);
  for (const diff of [
    { targetId: 'x' },
    { key: 'x' },
    { timeoutMs: 901 },
    { taskId: 't' },
    { args: { binding: hash, extra: 1 } },
  ])
    expect(use({ ...request, ...diff })).toBe(false);
  expect(() => issue([request, request])).toThrow();
  expect(use(request)).toBe(true);
});
