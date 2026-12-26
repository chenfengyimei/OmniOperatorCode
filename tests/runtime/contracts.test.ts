import { test, expect } from 'vitest';
import { validate, transition, terminal, hash, codeOf, RuntimeFault } from '@omnioperator/rt-contracts';
import { fixtures, run } from './fixtures.ts';
for (const k of Object.keys(fixtures) as Array<keyof typeof fixtures>) {
  test(k + ' closed records and version', () => {
    const v = fixtures[k];
    expect(validate(k, v)).toEqual(v);
    expect(validate(k, v)).not.toBe(v);
    expect(() => validate(k, { ...v, authority: true })).toThrow('INVALID');
    expect(() => validate(k, null)).toThrow('INVALID');
    expect(() => validate(k, v, '2.0.0')).toThrow('VERSION');
  });
}
test('assignment objectives keep the frozen RT14 limit', () => {
  const text = '要求'.repeat(16000);
  expect(() => validate('rt14', { ...fixtures.rt14, objective: text })).toThrow('INVALID');
});
test('invalid transitions, stale revision and cross-field errors', () => {
  const started = transition(run, 'running');
  expect(() => transition(started, 'completed', 0)).toThrow('CONFLICT');
  const end = transition(started, 'completed');
  expect(terminal(end.state)).toBe(true);
  expect(() => transition(end, 'running')).toThrow('CONFLICT');
  expect(() => validate('rt04', { role: 'user', content: 'x', callId: 'c' })).toThrow();
  expect(() => validate('rt07', { kind: 'done', text: 'x' })).toThrow();
  expect(() => validate('rt09', { ...fixtures.rt09, to: 0 })).toThrow();
  expect(() => validate('rt10', { ...fixtures.rt10, window: 1 })).toThrow();
  expect(hash('你好'.repeat(10000))).toHaveLength(64);
});
test('ordinary provider failures keep a stable code without trusting arbitrary text', () => {
  expect(codeOf(new Error('fetch failed'))).toBe('UNAVAILABLE');
  expect(codeOf(new Error('ETIMEDOUT'))).toBe('TIMEOUT');
  expect(codeOf(new Error('429 from an unrelated payload'))).toBe('UNKNOWN');
  expect(codeOf(new Error('429'))).toBe('UNKNOWN');
  expect(codeOf(new Error('RATE_LIMIT'))).toBe('UNKNOWN');
  expect(codeOf({ code: 'RATE_LIMIT', message: 'provider rejected' })).toBe('RATE_LIMIT');
  expect(codeOf(new RuntimeFault('RATE_LIMIT'))).toBe('RATE_LIMIT');
  let read = false;
  expect(
    codeOf({
      get message() {
        read = true;
        return 'fetch failed';
      },
    }),
  ).toBe('UNKNOWN');
  expect(read).toBe(false);
});
test('accessors are rejected before schema validation', () => {
  let read = false;
  expect(() =>
    validate('rt01', {
      ...fixtures.rt01,
      get spaceId() {
        read = true;
        return 'x';
      },
    }),
  ).toThrow();
  expect(read).toBe(false);
});
