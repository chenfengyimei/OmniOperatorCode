import { test, expect } from 'vitest';
import { validate, transition, transitions } from '@omnioperator/ar-contracts';
import { fixtures } from './fixtures.js';
for (const kind of Object.keys(fixtures) as (keyof typeof fixtures)[])
  test(kind + ' roundtrip, version, extra, missing, malformed and accessor', () => {
    const input = fixtures[kind];
    expect(validate(kind, input)).toEqual(input);
    for (const bad of [
      {},
      { ...input, grantId: 'fake' },
      null,
      { ...input, [Object.keys(input)[0] ?? '']: false },
      Object.defineProperty({}, 'id', {
        get: () => {
          throw Error('access');
        },
      }),
    ])
      expect(() => validate(kind, bad)).toThrow('INVALID');
    expect(() => validate(kind, input, '2.0.0')).toThrow('VERSION');
  });
test('all registered state pairs', () => {
  for (const [machine, table] of Object.entries(transitions))
    for (const [from, edges] of Object.entries(table))
      for (const to of Object.keys(table)) {
        const apply = () => transition(machine as keyof typeof transitions, from as never, to as never);
        if ((edges as string[]).includes(to)) expect(apply()).toBe(to);
        else expect(apply).toThrow('CONFLICT');
      }
});
