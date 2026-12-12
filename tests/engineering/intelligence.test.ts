import { test, expect } from 'vitest';
import { treeDigest } from '@omnioperator/cp-core';
import { languageSession, offsetOf, describeRepository, instructions } from '@omnioperator/cp-intelligence';
const files = [
  ['src/a.ts', 'export const fact = 42;'],
  ['src/b.ts', "import {fact} from './a';\nconst x:string = fact;"],
  ['AGENTS.md', 'project'],
  ['src/AGENTS.md', 'local'],
  ['test.py', 'print(1)'],
] as const;
test('real TS definition lookup, references, type mismatch and stale session', () => {
  let current = treeDigest(files);
  const l = languageSession('ws', files, () => current);
  try {
    expect(l.symbols('src/a.ts')[0]).toMatchObject({ symbol: 'fact', line: 0, column: 13 });
    expect(l.lookup('src/b.ts', 1, 18, 'utf-16', 'definitions').rows[0]?.path).toBe('src/a.ts');
    expect(l.lookup('src/a.ts', 0, 13, 'utf-16', 'references').rows.length).toBeGreaterThan(1);
    expect(l.diagnostics('src/b.ts').map((d) => d.code)).toContain(2322);
    expect(() => l.symbols('test.py')).toThrow('UNAVAILABLE');
    current = 'revoked';
    expect(() => l.diagnostics('src/b.ts')).toThrow('STALE');
  } finally {
    l.close();
  }
});
test('Unicode columns, unsupported midpoint and layered project instructions', () => {
  for (const [encoding, n] of [
    ['utf-8', 4],
    ['utf-16', 2],
    ['utf-32', 1],
  ] as const)
    expect(offsetOf('first\r\n😀a', 1, n, encoding)).toBe(9);
  expect(() => offsetOf('😀', 0, 1, 'utf-16')).toThrow();
  expect(instructions(files, 'src/a.ts', () => true).map((x) => x.text)).toEqual(['project', 'local']);
  expect(instructions(files, 'src/a.ts', (p) => !p.startsWith('src/'))).toHaveLength(1);
  expect(describeRepository('repo', 1, files).map.languages).toEqual(['typescript', 'python']);
});
