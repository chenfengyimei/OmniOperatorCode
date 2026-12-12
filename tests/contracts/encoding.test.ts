import { readFileSync } from 'node:fs';
import {
  canonicalize,
  decode,
  encode,
  validate,
  transition,
  type Result,
  type Machine,
  fingerprint,
  recordNames,
} from '@omnioperator/protocols';
import { unwrap, fixtures } from '@omnioperator/testing';
import { expect, test } from 'vitest';

const raw = (s: string) => new TextEncoder().encode(s);
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const frame = fixtures().Frame;
const source = JSON.stringify(frame);
function code(result: Result<unknown>) {
  return result.ok ? 'accepted' : result.error.code;
}
const read = (s: string) => code(decode(raw(s), 'p02', 'fault'));

test('P01 bounds include the last valid byte and reject one more', () => {
  expect(read(source.padEnd(65536))).toBe('accepted');
  expect(read(source.padEnd(65537))).toBe('LIMIT');
  expect(code(validate('Id', 'a'.repeat(64)))).toBe('accepted');
  expect(code(validate('Id', 'a'.repeat(65)))).toBe('INVALID');
  expect(code(validate('Version', '65535.0.65535'))).toBe('accepted');
  for (const bad of ['65536.0.0', '1.00.0', '01.0.0', '1.0.0-dev'])
    expect(validate('Version', bad).ok).toBe(false);
  expect(code(canonicalize('界'.repeat(5461) + 'a'))).toBe('accepted');
  expect(code(canonicalize('界'.repeat(5461) + 'ab'))).toBe('LIMIT');
  expect(code(canonicalize({ ['x'.repeat(129)]: 1 }))).toBe('LIMIT');
  expect(code(canonicalize(Array(256).fill(1)))).toBe('accepted');
  expect(code(canonicalize(Array(257).fill(1)))).toBe('LIMIT');
  expect(read('['.repeat(30000) + ']'.repeat(30000))).toBe('LIMIT');
});

test.each([
  '1.0',
  '1e2',
  '-0',
  '9007199254740992',
  '-9007199254740993',
  '"\\ud800"',
  '{"a":1,"\\u0061":2}',
  '[1,]',
  '/* disabled */1',
])('raw value %s is refused before accepting an arbitrary args object', (token) => {
  const wire = JSON.stringify({
    protocol: 'p07',
    kind: 'request',
    version: '1.0.0',
    traceId: 'tr',
    body: fixtures().Request,
  });
  const bytes = raw(wire.replace('"delta":1', `"delta":${token}`));
  expect(code(decode(bytes, 'p07', 'request'))).toBe('INVALID');
});
test('P01 rejects malformed input and selects only the designated exact type', () => {
  for (const bytes of [Uint8Array.of(0xc0, 0xaf), Uint8Array.of(0xef, 0xbb, 0xbf, ...raw(source))]) {
    expect(code(decode(bytes, 'p02', 'fault'))).toBe('INVALID');
  }
  expect(code(decode(raw(source), 'p07', 'request'))).toBe('VERSION');
  expect(read(source.replace('"fault"', '"constructor"'))).toBe('VERSION');
  expect(read(source.replace('"fault"', '"unknown"'))).toBe('VERSION');
  expect(read(source.replace('"1.0.0"', 'false'))).toBe('INVALID');
  expect(read(source.replace('"1.0.0"', '"1.0.1"'))).toBe('VERSION');
  expect(code(validate('Frame', { ...frame, version: '1.0.1' }))).toBe('VERSION');
  expect(code(encode({ ...frame, protocol: 'p01', kind: 'frame', body: frame }))).toBe('VERSION');
});
test('P01 encoding preserves numeric key order, own __proto__ and absent vs null, never invokes getters', () => {
  expect(text(unwrap(canonicalize(JSON.parse('{"2":0,"10":null,"__proto__":1}'))))).toBe(
    '{"10":null,"2":0,"__proto__":1}',
  );
  let readCount = 0;
  const obj = {
    get secret() {
      readCount++;
      return 'no';
    },
  };
  const cycle: unknown[] = [];
  cycle.push(cycle);
  for (const data of [
    cycle,
    obj,
    { a: undefined },
    -0,
    1.1,
    NaN,
    Infinity,
    1n,
    new Array(4),
    Symbol('ref'),
    new Map(),
  ]) {
    expect(code(canonicalize(data))).toBe('INVALID');
  }
  expect(readCount).toBe(0);
  expect(text(unwrap(canonicalize({})))).not.toEqual(text(unwrap(canonicalize({ a: null }))));
});
test('P01 counts containers on both paths and measures canonical payload bytes', () => {
  const packet = {
    protocol: 'p07',
    kind: 'request',
    version: '1.0.0',
    traceId: 'tr',
    body: fixtures().Request,
  };
  function tryValue(value: unknown) {
    const data = { ...packet, body: { ...packet.body, args: { v: value } } };
    return [code(encode(data)), code(decode(raw(JSON.stringify(data)), 'p07', 'request'))];
  }
  let nested: unknown = null;
  for (let i = 0; i < 13; i++) nested = [nested];
  expect(tryValue(nested)).toEqual(['accepted', 'accepted']);
  expect(tryValue([nested])).toEqual(['LIMIT', 'LIMIT']);
  expect(tryValue('x'.repeat(16376))).toEqual(['accepted', 'accepted']);
  expect(tryValue('x'.repeat(16377))).toEqual(['LIMIT', 'LIMIT']);
  expect(tryValue(Array(257).fill(null))).toEqual(['LIMIT', 'LIMIT']);
});
test('F01-F03 identify the effective request independently of its key or transport', () => {
  const { Subject, Request, Operation } = fixtures();
  const base = unwrap(fingerprint(Subject, Request));
  expect(base).toBe(Operation.fingerprint);
  expect(unwrap(fingerprint(Subject, { ...Request, key: 'k2', args: { delta: 1, label: 'ok' } }))).toBe(base);
  expect(unwrap(fingerprint(Subject, { ...Request, args: { delta: 2, label: 'ok' } }))).toBe(
    '1004daea35bd808490f0e32fb79be1c54b1bce590e2ad39094487a6f36e41378',
  );
  expect(recordNames()).toHaveLength(45);
});
const scenarios = readFileSync('docs/protocols/SCENARIOS.md', 'utf8');
const paths = [...scenarios.matchAll(/^\| ([TX]\d\d) \| (P\d\d) \| ([^|]+) \|/gm)];
test('all N01 paths are included', () => expect(paths).toHaveLength(41));
for (const [, id, protocol, path] of paths) {
  test(`${id} ${protocol} ${path}`, () => {
    if (!protocol || !path || !id) throw new Error('missing N01 path');
    const steps = path.split(' → ');
    for (const [i, from] of steps.slice(0, -1).entries()) {
      const result = transition(protocol.toLowerCase() as Machine, from, steps[i + 1] ?? '');
      expect(code(result)).toBe(id.startsWith('X') ? 'CONFLICT' : 'accepted');
    }
  });
}
