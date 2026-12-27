import { expect, test } from 'vitest';
import {
  bridgeWindow,
  developmentWindow,
  engineeringExpiry,
  engineeringLeaseMs,
} from '@omnioperator/product-host';

test('managed development can continue for a full lease without extending a grant', () => {
  const start = 1_000_000;
  const grant = { expires: start + engineeringLeaseMs + 60 * 60 * 1000 };
  const expires = engineeringExpiry(start, grant);
  expect(expires).toBe(start + engineeringLeaseMs);
  expect(engineeringExpiry(start + engineeringLeaseMs - 1, grant, expires)).toBe(expires);
  expect(bridgeWindow(start, expires, expires)).toBe(5000 + engineeringLeaseMs);
});

test('verification grants keep their short lifetime and never auto-renew', () => {
  const start = 2_000_000;
  const scope = { expires: start + engineeringLeaseMs, verification: 'unit' };
  const expires = engineeringExpiry(start, scope);
  expect(expires).toBe(start + 15 * 60_000);
  expect(engineeringExpiry(start + 15 * 60_000, scope, expires)).toBe(expires);
});

test('only explicit hourTask grants accept an approved job past the intake deadline', () => {
  const hour = 3600000;
  const start = 100000;
  const closes = start + hour;
  const end = start + 24 * hour;
  for (const active of [false, true])
    expect(developmentWindow(closes, 'hour', active)).toEqual({ admission: closes, expires: closes });
  expect(developmentWindow(closes, undefined, true)).toEqual({ admission: closes, expires: closes });
  expect(developmentWindow(closes, 'hourTask', false)).toEqual({
    admission: closes,
    startBefore: closes,
    expires: end,
  });
  const active = developmentWindow(closes, 'hourTask', true);
  expect(active).toEqual({ admission: end, startBefore: closes, expires: end });
  expect(engineeringExpiry(end - 30000, { ...active, verification: 'unit' }, end)).toBe(end);
  expect(() => developmentWindow(Number.MAX_SAFE_INTEGER, 'hourTask', true)).toThrow('DENIED');
});

test('behavior rechecks get the entire suite window and remain bound to the source ticket', () => {
  const scope = { expires: engineeringLeaseMs, verification: 'unit', regression: 'behavior-v3' };
  expect(engineeringExpiry(0, scope)).toBe(35 * 60_000);
  expect(engineeringExpiry(0, scope, 6000)).toBe(6000);
  expect(engineeringExpiry(0, { ...scope, expires: 1000 })).toBe(1000);
});
