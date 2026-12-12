import { test, expect } from 'vitest';
import { Catalog, type Binding } from '@omnioperator/rt-tools';
import { port, tool, settled } from './fixtures.ts';
function binding(name: string, mode: Binding['mode'] = 'read'): Binding {
  return { spec: { ...tool, name }, workspace: 'w', identity: 'same', mode, port };
}
const call = (name: string, i: number) => ({ id: 'c' + i, name, arguments: '{}' });
test('reject full batch before any dispatch, including authority and duplicate keys', () => {
  const catalog = new Catalog([binding('one')]);
  for (const args of ['{}{}', '{"grantId":"x"}', '{"a":1,"a":1}', '{', 'null']) {
    expect(() =>
      catalog.plan([call('one', 0), { ...call('one', 1), arguments: args }], ['one'], 'r', 1),
    ).toThrow();
  }
  expect(() => catalog.plan([call('one', 0)], [], 'r', 1)).toThrow('DENIED');
  expect(() => catalog.describe(['one'], 'other')).toThrow('DENIED');
  expect(() => new Catalog([binding('one'), { ...binding('two'), identity: 'other' }])).toThrow('CONFLICT');
});
test('independent calls bounded, ordered feedback, write fence and durable intent', async () => {
  const sequence: string[] = [],
    completed: string[] = [];
  const gate = Promise.withResolvers<void>();
  const catalog = new Catalog(
    ['a', 'b', 'write', 'c'].map((name) => ({
      ...binding(name, name === 'write' ? 'exclusive' : 'read'),
      port: {
        ...port,
        async submit(_: string, id: string) {
          sequence.push(id);
          if (id === 'c0') await gate.promise;
          if (id === 'c1') gate.resolve();
          completed.push(id);
          return settled(id);
        },
      },
    })),
  );
  const names = ['a', 'b', 'write', 'c'];
  const intents = catalog.plan(names.map(call), names, 'r', 2);
  const changes: string[] = [];
  expect(
    await catalog.advance(
      intents,
      2,
      () => false,
      (t) => changes.push(t.state),
    ),
  ).toBe('settled');
  expect(completed).toEqual(['c1', 'c0', 'c2', 'c3']);
  expect(sequence).toEqual(intents.map((t) => t.result?.callId));
  expect(changes.slice(0, 2)).toEqual(['sent', 'sent']);
});
test('ambiguous admission and bad result never trigger resubmit', async () => {
  let sends = 0;
  const catalog = new Catalog([
    {
      ...binding('a'),
      port: {
        async submit() {
          sends++;
          throw Error();
        },
        async inspect() {
          return { ...settled('wrong') };
        },
      },
    },
  ]);
  const intents = catalog.plan([call('a', 0)], ['a'], 'r', 1);
  for (let i = 0; i < 3; i++)
    expect(
      await catalog.advance(
        intents,
        2,
        () => false,
        () => {},
      ),
    ).toBe('review');
  expect(sends).toBe(1);
});
