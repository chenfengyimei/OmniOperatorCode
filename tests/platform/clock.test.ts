import { setImmediate } from 'node:timers/promises';
import { expect, test } from 'vitest';

test('wall milliseconds and monotonic elapsed time are independently observable across a turn', async () => {
  const before = process.hrtime.bigint();
  const wall = Date.now();
  await setImmediate();
  const after = process.hrtime.bigint();
  expect(Number.isSafeInteger(wall)).toBe(true);
  expect(wall).toBeGreaterThan(0);
  expect(after).toBeGreaterThanOrEqual(before);
  expect(Number.isSafeInteger(Number(after / 1000000n))).toBe(true);
});
