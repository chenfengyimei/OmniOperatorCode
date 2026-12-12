import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withTempDirectory } from '@omnioperator/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { compile } from 'json-schema-to-typescript';
import { visit } from 'jsonc-parser';
import ts from 'typescript';
import { expect, test } from 'vitest';

// Neutral compiler fixture. Protocol schemas and their published types belong to N03.
const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'Probe',
  type: 'object' as const,
  properties: { count: { $ref: '#/$defs/Quantity' }, label: { type: 'string' as const } },
  required: ['count'],
  additionalProperties: false,
  $defs: { Quantity: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } },
};
const validate = new Ajv2020({
  strict: true,
  coerceTypes: false,
  useDefaults: false,
  removeAdditional: false,
  ownProperties: true,
}).compile(schema);

test('strict validation resolves local refs and preserves omission and numeric boundaries', () => {
  for (const data of [{ count: 0 }, { count: Number.MAX_SAFE_INTEGER, label: '例' }]) {
    expect(validate(data)).toBe(true);
  }
});

test.each([
  {},
  { count: '1' },
  { count: -1 },
  { count: 1.5 },
  { count: 2 ** 53 },
  { count: 1, label: null },
  { count: 1, extra: true },
])('invalid data is rejected without coercion or repair %j', (data) => {
  const before = structuredClone(data);
  expect(validate(data)).toBe(false);
  expect(validate.errors?.length).toBeGreaterThan(0);
  expect(data).toEqual(before);
});

test('two offline generations agree and strict TypeScript checks both valid and invalid consumers', async () => {
  const generate = () =>
    compile(structuredClone(schema), 'Probe', {
      bannerComment: '',
      $refOptions: { resolve: { external: false } },
    });
  const types = await generate();
  expect(await generate()).toBe(types);
  await withTempDirectory((dir) => {
    const file = join(dir, 'probe.ts');
    writeFileSync(
      file,
      types +
        `
      const emptyLabel: Probe = {count:0};
      const full: Probe = {count:1,label:'ok'};
      // TypeScript's number is wider than a JSON Schema integer.
      const runtimeOnly: Probe = {count:1.5};
      // @ts-expect-error required
      const missing: Probe = {};
      // @ts-expect-error incorrect referenced type
      const wrong: Probe = {count:'1'};
      // @ts-expect-error optional does not imply nullable
      const nil: Probe = {count:0,label:null};
      // @ts-expect-error omission differs from undefined
      const undefinedLabel: Probe = {count:0,label:undefined};
      // @ts-expect-error object literals cannot add keys
      const extra: Probe = {count:0,extra:true};
    `,
    );
    const program = ts.createProgram([file], {
      strict: true,
      exactOptionalPropertyTypes: true,
      types: [],
      target: ts.ScriptTarget.ES2024,
      noEmit: true,
    });
    const diagnostics = ts
      .getPreEmitDiagnostics(program)
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    expect(diagnostics).toEqual([]);
  });
  expect(validate({ count: 1.5 })).toBe(false);
});

test('raw input exposes facts that disappear in the parsed object', () => {
  const input = '{"a":1,"\\u0061":2,"values":[1.0,1e2,-0,9007199254740993]}';
  const keys: string[] = [];
  const numbers: string[] = [];
  visit(
    input,
    {
      onObjectProperty: (key) => keys.push(key),
      onLiteralValue: (_value, start, length) => numbers.push(input.slice(start, start + length)),
      onError: (code) => {
        throw new Error(`invalid JSON: ${code}`);
      },
    },
    { disallowComments: true, allowTrailingComma: false },
  );
  expect(keys).toEqual(['a', 'a', 'values']);
  expect(numbers).toEqual(['1', '2', '1.0', '1e2', '-0', '9007199254740993']);
  expect(JSON.stringify(JSON.parse(input))).toBe('{"a":2,"values":[1,100,0,9007199254740992]}');
});

test('the decoder can preserve a BOM, reject invalid UTF-8 and expose unpaired escapes', () => {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  expect(decoder.decode(Uint8Array.of(0xef, 0xbb, 0xbf, 0x30))).toBe('\uFEFF0');
  expect(() => decoder.decode(Uint8Array.of(0xc0, 0xaf))).toThrow();
  expect(String(JSON.parse('"\\ud800"')).isWellFormed()).toBe(false);
  const bytes = new TextEncoder().encode('界'.repeat(21845));
  expect(bytes.byteLength).toBe(65535);
  expect(new TextEncoder().encode(`${decoder.decode(bytes)}ab`).byteLength).toBe(65537);
});

test('a depth guard can stop the visitor before an unbounded recursive descent', () => {
  let depth = 0;
  const nested = '['.repeat(30000) + ']'.repeat(30000);
  expect(() =>
    visit(nested, {
      onArrayBegin: () => {
        if (++depth > 16) throw new Error('depth limit');
      },
    }),
  ).toThrow('depth limit');
  expect(depth).toBe(17);
});
