import { test, expect } from 'vitest';
import { Catalog, type Binding } from '@omnioperator/rt-tools';
import { attach } from '@omnioperator/rt-tools/projection-v2';
import { port, settled } from '../runtime/fixtures.js';
const object = (properties: object) => ({
  type: 'object',
  properties,
  additionalProperties: false,
  required: Object.keys(properties),
});
const item = object({ file: { type: 'string', maxLength: 100 }, line: { type: 'integer', minimum: 1 } });
const array = { type: 'array', minItems: 1, maxItems: 2, items: item };
const bind = (items: object, structured: boolean, submit: Binding['port']['submit'] = port.submit) => {
  const backend = { ...port, submit };
  if (structured) attach(backend, () => undefined);
  return new Catalog([
    {
      spec: { name: 'batch', description: 'read a line', parameters: JSON.stringify(object({ items })) },
      mode: 'exclusive',
      identity: 'trusted',
      workspace: 'ws',
      port: backend,
    },
  ]);
};
const payload = JSON.stringify({ items: [{ file: 'file.ts', line: 4 }] });
test('N80 ordinary bindings stay scalar. Only registered engineering ports accept bounded nested declarations', () => {
  expect(() => bind(array, false)).toThrow();
  for (const descriptor of [
    { ...array, maxItems: 0 },
    { ...array, maxItems: 65 },
    { type: 'array', items: item },
    { ...array, items: { ...item, additionalProperties: true } },
    { ...array, items: object({ file: { type: 'string' } }) },
    { ...array, items: object({ grantId: { type: 'string', maxLength: 8 } }) },
    { ...array, items: object({ headers: object({}) }) },
    { ...array, items: { $ref: 'external' } },
  ]) {
    expect(() => bind(descriptor, true)).toThrow();
  }
});
test('N80 a corrupt restored intent stops the whole engineering batch before effects, sent keys still use inspect', async () => {
  const seen: unknown[] = [];
  const c = bind(array, true, async (_, id, args) => {
    seen.push(args);
    return settled(id);
  });
  const plan = (text: string) =>
    c.plan(
      [
        { id: 'a', name: 'batch', arguments: payload },
        { id: 'b', name: 'batch', arguments: text },
      ],
      ['batch'],
      'run',
      1,
    );
  for (const bad of [
    '{"items":[]}',
    '{"items":[{"file":"test","line":2,"line":3}]}',
    '{"items":[{"file":"test","line":0}]}',
    '{"items":[{"file":"test","line":2,"extra":true}]}',
    '{"items":[{"file":"test","line":9999999999999999}]}',
  ])
    expect(() => plan(bad)).toThrow();
  const waiting = plan(payload);
  const last = waiting[1];
  if (!last) throw Error();
  last.call.arguments = '{"items":[]}';
  await expect(
    c.advance(
      waiting,
      1,
      () => false,
      () => {},
    ),
  ).rejects.toThrow();
  expect(seen).toHaveLength(0);
  last.state = 'sent';
  expect(
    await c.advance(
      waiting,
      1,
      () => false,
      () => {},
    ),
  ).toBe('settled');
  expect(seen).toEqual([JSON.parse(payload)]);
});

test('managed Bash accepts only a registered closed command declaration', () => {
  const command = { type: 'string', minLength: 1, maxLength: 4096 };
  const registered = { ...port };
  attach(registered, () => undefined);
  const catalog = (name: string, properties: object, backend: Binding['port'] = registered) =>
    new Catalog([
      {
        spec: { name, description: 'isolated diagnostic', parameters: JSON.stringify(object(properties)) },
        mode: 'exclusive',
        identity: 'trusted',
        workspace: 'ws',
        port: backend,
      },
    ]);
  expect(() => catalog('bash', { command }, port)).toThrow();
  expect(() => catalog('run', { command })).toThrow();
  expect(() => catalog('bash', { command, other: command })).toThrow();
  expect(() => catalog('bash', { nested: object({ command }) })).toThrow();
  expect(() => catalog('bash', { command: { ...command, maxLength: 4097 } })).toThrow();
  const c = catalog('bash', { command });
  const plan = (args: object) =>
    c.plan([{ id: 'check', name: 'bash', arguments: JSON.stringify(args) }], ['bash'], 'run', 1);
  expect(plan({ command: 'node --test' })).toHaveLength(1);
  expect(() => plan({ command: 'node --test', cwd: '/' })).toThrow();
  expect(() => plan({ command: '' })).toThrow();
  expect(() => plan({ command: 'x'.repeat(4097) })).toThrow();
});
