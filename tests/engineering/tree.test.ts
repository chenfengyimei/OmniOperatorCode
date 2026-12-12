import { test, expect } from 'vitest';
import { openTree, patchFor, textDigest, recoverPatch, pathOf } from '@omnioperator/cp-core';
const a = '\uFEFFlet n = 1;\r\nrun();\r\n',
  b = 'name\nname\n';
const tree = () =>
  openTree(
    'ws',
    'dev',
    [
      ['lib/a', a],
      ['b', b],
    ],
    () => true,
  );
const edit = { path: 'lib/a', expected: textDigest(a), before: '1;\nrun', after: '2;\nrun' };
test('read before write, CRLF and BOM preserved, no stale replay or duplicate effects', () => {
  const w = tree(),
    p = patchFor('ws', 1, [edit]);
  expect(() => w.apply(p, 'k')).toThrow('STALE');
  expect(w.observe('lib/a')).toMatchObject({ newline: 'crlf', bom: true });
  const digest = w.apply(p, 'k');
  expect(w.read('lib/a')).toBe(a.replace('1', '2'));
  expect(w.apply(p, 'k')).toBe(digest);
  expect(() => w.apply({ ...p, digest: textDigest('other') }, 'k')).toThrow();
  expect(() => w.apply(p, 'k2')).toThrow('STALE');
  expect(w.revision()).toBe(2);
});
test('whole batch fails on ambiguous text or alias and does not leak partial writes', () => {
  const w = tree();
  w.observe('lib/a');
  w.observe('b');
  expect(() =>
    w.apply(
      patchFor('ws', 1, [edit, { path: 'b', expected: textDigest(b), before: 'name', after: 'value' }]),
      'k',
    ),
  ).toThrow('AMBIGUOUS');
  expect(w.read('lib/a')).toBe(a);
  for (const x of ['lib/A', 'LiB/b', 'lib/a/c', 'LIB'])
    expect(() => w.preview('k', [{ kind: 'create', path: x, text: 'x' }])).toThrow('ALIAS');
  expect(() => w.preview('k', [{ kind: 'create', path: 'dir/.git/config', text: 'x' }])).toThrow();
  expect(() => pathOf('LPT1.txt')).toThrow();
});
test('stable search pages and candidate reconciliation', () => {
  const w = tree(),
    q = { workspace: 'ws', query: 'name', kind: 'text' as const, limit: 1 };
  const { cursor } = w.search(q);
  if (!cursor) throw Error();
  expect(w.search({ ...q, cursor }).rows[0]?.line).toBe(2);
  const expected = w.observe('b').digest;
  const change = [{ kind: 'move' as const, path: 'b', destination: 'c', expected }];
  const plan = w.preview('move', change);
  expect(recoverPatch(plan, w.digest())).toBe('unchanged');
  w.commit('move', change, 1, plan.digest);
  expect(recoverPatch(plan, w.digest())).toBe('applied');
  expect(recoverPatch(plan, textDigest('drift'))).toBe('waiting-review');
  expect(() => w.search({ ...q, cursor })).toThrow('STALE');
});
test('proposals cannot export unauthorized inputs', () => {
  const w = openTree(
    'w',
    'a',
    [
      ['private', 's'],
      ['test', 'hi'],
    ],
    (p) => p === 'test',
  );
  expect(w.list()).toEqual(['test']);
  expect(() =>
    w.preview('p', [{ kind: 'delete', path: 'test', expected: w.observe('test').digest }]),
  ).toThrow();
});

test('CP09 recursive globs, bounded expressions and whole identifiers share the same visible snapshot', () => {
  let enabled = true;
  const w = openTree(
    'ws',
    'dev',
    [
      ['lib/a.ts', 'export const x9 = 123;\nconst name=1;\nrename();\n'],
      ['lib/nested/😀.ts', 'let name;\nlet nameFirst;'],
      ['name.ts', 'a_name;\nname;'],
      ['private/file.ts', 'private'],
    ],
    (p) => !p.startsWith('private') && (enabled || p !== 'name.ts'),
  );
  const search = (kind: 'glob' | 'regex' | 'symbol', query: string) =>
    w.search({ kind, query, workspace: 'ws', limit: 30 }).rows;
  expect(search('glob', '**/*.ts').map((r) => r.path)).toEqual(['lib/a.ts', 'lib/nested/😀.ts', 'name.ts']);
  expect(search('glob', 'lib/?.ts')).toHaveLength(1);
  expect(search('glob', 'lib/**/?.ts')).toHaveLength(2);
  expect(search('symbol', 'name').map((r) => r.line)).toEqual([2, 1, 2]);
  expect(search('regex', '^export\\s+const [a-z]\\d = [0-9]+;$')).toHaveLength(1);
  expect(search('regex', '^name;?$')).toHaveLength(1);
  expect(search('regex', '^let .*First;$')).toHaveLength(1);
  expect(search('regex', '[^a-z]name;')).toHaveLength(2);
  for (const q of ['(a+)+', 'x**', '[z-a]', 'a|b', '\\1', '[^]']) expect(() => search('regex', q)).toThrow();
  const page = { workspace: 'ws', kind: 'glob' as const, query: '**/*.ts', limit: 1 };
  const cursor = w.search(page).cursor;
  if (!cursor) throw Error('cursor');
  enabled = false;
  expect(() => w.search({ ...page, cursor })).toThrow('STALE');
  expect(search('glob', '**/*.ts')).toHaveLength(2);
});
test('replayed patch keys cannot return a candidate after path permission revocation', () => {
  let enabled = true;
  const w = openTree('ws', 'dev', [['lib/a', a]], () => enabled);
  w.observe('lib/a');
  const p = patchFor('ws', 1, [edit]);
  w.apply(p, 'same');
  enabled = false;
  expect(() => w.apply(p, 'same')).toThrow('DENIED');
});
test('CP09 fails closed on work limit without evaluating user patterns in a native regex engine', () => {
  const w = openTree('ws', 'dev', [['file', 'x'.repeat(120000)]], () => true);
  expect(() => w.search({ workspace: 'ws', kind: 'regex', query: 'x'.repeat(150), limit: 5 })).toThrow(
    'LIMIT',
  );
});
