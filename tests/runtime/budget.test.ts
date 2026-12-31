import { test, expect } from 'vitest';
import { totals, settle, reserve, within, maximum, defaults, backoff } from '@omnioperator/rt-budget';
import { inputRoom, outputRoom } from '@omnioperator/rt-budget/input-v1';
import type { Charge } from '@omnioperator/rt-contracts';
import { limits, usage } from './fixtures.ts';
const ledger = () => ({
  charges: [] as Charge[],
  limits: { ...limits, tokens: 400, costMicros: 1000 },
  price: { revision: 1, input: 1000000, output: 2000000, cached: 0 },
});
test('reply quotes honour outstanding holds, separate rates, rounding and the context ceiling', () => {
  const data = ledger();
  data.limits.tokens = 10000;
  data.price.output = 2_000_001;
  reserve(data, 'prior', 55, 32);
  settle(data, 'prior', undefined);
  const old = structuredClone(data.charges);
  const output = outputRoom(data, 100);
  expect(output).toBe(389);
  expect(data.charges).toEqual(old);
  expect(() => reserve(structuredClone(data), 'next', 100, output + 1)).toThrow('BUDGET');
  reserve(structuredClone(data), 'next', 100, output);
  data.price.output = 0;
  expect(outputRoom(data, 881)).toBe(0);
  expect(outputRoom(data, 880)).toBe(data.limits.output);
  data.price.input = 0;
  expect(outputRoom(data, data.limits.window - 7)).toBe(7);
  data.limits.tokens = 100;
  expect(outputRoom(data, 10)).toBe(3);
  expect(() => outputRoom(data, -1)).toThrow('INVALID');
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
  expect(defaults.parallel).toBe(32);
  expect(() => maximum({ ...limits, tools: 100 }, limits)).toThrow('DENIED');
});

test('generic runtime defaults do not impose a small cumulative allowance', () => {
  expect(defaults.tokens).toBe(Number.MAX_SAFE_INTEGER);
  expect(defaults.costMicros).toBe(Number.MAX_SAFE_INTEGER);
  expect(defaults.output).toBe(16384);
  expect(defaults.runMs).toBe(24 * 60 * 60 * 1000);
  expect(defaults.requestMs).toBe(60 * 60 * 1000);
  expect(defaults.stepMs).toBe(60 * 60 * 1000);
  expect(defaults.batch).toBe(32);
  expect(defaults.parallel).toBe(32);
  expect(defaults.retries).toBe(8);
  expect(defaults.retryMs).toBe(60000);
});

test('input planning agrees with actual reservations, including unknown holds and rounded prices', () => {
  const d = ledger();
  d.limits = { ...limits, window: 4096, output: 400, tokens: 5000, costMicros: 1000 };
  d.price = { ...d.price, input: 333333, output: 500001 };
  reserve(d, 'first', 120, 51);
  settle(d, 'first', undefined);
  for (const summary of [undefined, 300]) {
    const room = inputRoom(d, summary);
    const actual = structuredClone(d);
    if (summary) reserve(actual, 'summary', summary, d.limits.output);
    expect(room).toBeGreaterThan(0);
    expect(room).toBeLessThan(3000);
    expect(() => reserve(actual, 'too-large', room + 1, d.limits.output)).toThrow('BUDGET');
    reserve(actual, 'decision', room, d.limits.output);
    expect(within(actual)).toBe(true);
  }
  expect(d.charges).toHaveLength(1);
  d.price.input = 0;
  expect(inputRoom(d)).toBe(4096 - 400);
  d.limits.costMicros = 100;
  expect(inputRoom(d)).toBe(0);
  d.price.output = 0;
  d.limits.tokens = 1000;
  expect(inputRoom(d)).toBe(1000 - 171 - 400);
  expect(inputRoom(d, 100)).toBe(0);
});
