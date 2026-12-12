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
