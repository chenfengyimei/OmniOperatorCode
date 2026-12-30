import { DiagnosticArgumentFault, diagnosticArguments, diagnosticParameters } from '@omnioperator/cp-core';
import { type Binding, Catalog } from '@omnioperator/rt-tools';
import { attach } from '@omnioperator/rt-tools/projection-v2';
import { expect, test } from 'vitest';
import { port, settled } from '../runtime/fixtures.js';

const object = (properties: object) => ({
  type: 'object',
  properties,
  additionalProperties: false,
  required: Object.keys(properties),
});
const item = object({ file: { type: 'string', maxLength: 100 }, line: { type: 'integer', minimum: 1 } });
const array = { type: 'array', minItems: 1, maxItems: 2, items: item };

test('diagnostic correction reports only a field and cannot hide a denied selector or path', () => {
  for (const [args, field] of [
    [{}, 'command'],
    [{ command: 'a'.repeat(12001) }, 'command'],
    [{ command: 'probe', stdin: 'a'.repeat(12001) }, 'stdin'],
    [{ command: 'probe', timeoutMs: 0 }, 'timeoutMs'],
  ] as const) {
    expect(() => diagnosticArguments(args)).toThrow(DiagnosticArgumentFault);
    expect(() => diagnosticArguments(args)).toThrow(expect.objectContaining({ field }));
  }
  for (const args of [
    { cwd: '..', timeoutMs: 0 },
    { command: '', env: 'HOME' },
    { command: 'probe', stdin: 'a\0', timeoutMs: 0 },
    Object.create({ command: 'inherited' }),
  ])
    expect(() => diagnosticArguments(args)).toThrow('DENIED');
});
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
  const command = { type: 'string', minLength: 1, maxLength: 12000 };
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
  expect(() => catalog('bash', { command: { ...command, maxLength: 12001 } })).toThrow();
  const c = catalog('bash', { command });
  const plan = (args: object) =>
    c.plan([{ id: 'check', name: 'bash', arguments: JSON.stringify(args) }], ['bash'], 'run', 1);
  expect(plan({ command: 'node --test' })).toHaveLength(1);
  expect(() => plan({ command: 'node --test', cwd: '/' })).toThrow();
  expect(() => plan({ command: '' })).toThrow();
  expect(() => plan({ command: 'x'.repeat(12001) })).toThrow();
});

test('managed commands carry only approved arguments through RT and CP', () => {
  const registered = { ...port };
  attach(registered, () => undefined);
  const catalog = (schema: object) =>
    new Catalog([
      {
        spec: { name: 'bash', description: 'offline shell', parameters: JSON.stringify(schema) },
        mode: 'exclusive',
        identity: 'trusted',
        workspace: 'ws',
        port: registered,
      },
    ]);
  const schema = diagnosticParameters();
  const props = schema.properties;
  for (const fields of [
    { command: props.command, cwd: props.cwd },
    { ...props, env: { type: 'string' } },
    { ...props, stdin: { type: 'string', maxLength: 12001 } },
    { ...props, timeoutMs: { type: 'integer', minimum: 0, maximum: 3300000 } },
  ])
    expect(() => catalog({ ...schema, properties: fields })).toThrow();
  expect(() => catalog({ ...schema, required: [] })).toThrow();
  const c = catalog(schema);
  const plan = (raw: string) => c.plan([{ id: 'command', name: 'bash', arguments: raw }], ['bash'], 'run', 1);
  const args = { command: 'node -', cwd: '源码/子 目录', stdin: 'console.log("你好")\r\n', timeoutMs: 2500 };
  expect(diagnosticArguments(args)).toEqual(args);
  expect(() => diagnosticArguments(args, false)).toThrow();
  for (const item of [
    args,
    { command: 'ls' },
    { command: 'cat', cwd: '.', stdin: '界'.repeat(12000), timeoutMs: 3300000 },
  ])
    expect(plan(JSON.stringify(item))).toHaveLength(1);
  expect(() => plan('{"command":"x","cwd":".","cwd":"src"}')).toThrow();
  for (const bad of [
    { command: '' },
    { stdin: 'x'.repeat(12001) },
    { cwd: '' },
    { env: 'HOME' },
    { timeoutMs: 0 },
    { timeoutMs: 1.5 },
    { timeoutMs: 3300001 },
  ]) {
    expect(() => diagnosticArguments({ ...args, ...bad })).toThrow();
    expect(() => plan(JSON.stringify({ ...args, ...bad }))).toThrow();
  }
  for (const cwd of [
    '..',
    'a/../b',
    'a/./b',
    '/etc',
    'C:/Users',
    'dir\\etc',
    'a//b',
    '.git',
    'bad\0name',
    'name/',
  ])
    expect(() => diagnosticArguments({ ...args, cwd })).toThrow();
  for (const invalid of [{ stdin: 'x\0' }, { command: '  ' }, { stdin: '\ud800' }])
    expect(() => diagnosticArguments({ ...args, ...invalid })).toThrow();
});

test('managed command boundaries count Unicode code points and preserve the full request envelope', () => {
  const registered = { ...port };
  attach(registered, () => undefined);
  const schema = diagnosticParameters();
  const catalog = new Catalog([
    {
      spec: { name: 'bash', description: 'offline shell', parameters: JSON.stringify(schema) },
      mode: 'exclusive',
      identity: 'trusted',
      workspace: 'ws',
      port: registered,
    },
  ]);
  for (const command of ['a'.repeat(12000), '界'.repeat(12000), '🌾'.repeat(12000)]) {
    expect(diagnosticArguments({ command })).toEqual({ command });
    expect(
      catalog.plan(
        [{ id: 'boundary', name: 'bash', arguments: JSON.stringify({ command }) }],
        ['bash'],
        'run',
        1,
      ),
    ).toHaveLength(1);
  }
  expect(() => diagnosticArguments({ command: '🌾'.repeat(12001) })).toThrow(
    expect.objectContaining({ field: 'command' }),
  );
});
