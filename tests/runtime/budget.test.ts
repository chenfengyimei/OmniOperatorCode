import { test, expect } from 'vitest';
import { totals, settle, reserve, within, maximum, defaults, backoff } from '@omnioperator/rt-budget';
import type { Charge } from '@omnioperator/rt-contracts';
import { limits, usage } from './fixtures.ts';
const ledger = () => ({
  charges: [] as Charge[],
  limits: { ...limits, tokens: 400, costMicros: 1000 },
  price: { revision: 1, input: 1000000, output: 2000000, cached: 0 },
});
test('reservation, actual usage, duplicate and missing metering', () => {
  const data = ledger();
  reserve(data, 'a', 100, 200);
  expect(() => reserve(data, 'a', 100, 200)).toThrow('CONFLICT');
  expect(() => reserve(data, 'b', 100, 200)).toThrow('BUDGET');
  settle(data, 'a', usage);
  settle(data, 'a', usage);
  expect(totals(data.charges)).toEqual({ tokens: 12, costMicros: 14, unknown: false });
  expect(() => settle(data, 'a', undefined)).toThrow('CONFLICT');
  reserve(data, 'b', 100, 100);
  settle(data, 'b', undefined);
  expect(totals(data.charges)).toEqual({ tokens: 212, costMicros: 314, unknown: true });
  const restart = structuredClone(data);
  expect(() => reserve(restart, 'c', 100, 100)).toThrow('BUDGET');
});
test('overrun recorded, explicit rejection releases cost and retries bounded', () => {
  const d = ledger();
  reserve(d, 'a', 10, 10);
  settle(d, 'a', 'rejected');
  expect(totals(d.charges).tokens).toBe(0);
  reserve(d, 'b', 10, 10);
  settle(d, 'b', { ...usage, input: 500 });
  expect(within(d)).toBe(false);
  expect(backoff(limits, 2, 300)).toBe(0);
  expect(backoff(limits, 0, limits.retryMs)).toBe(0);
  expect(defaults.parallel).toBe(4);
  expect(() => maximum({ ...limits, tools: 100 }, limits)).toThrow('DENIED');
});
