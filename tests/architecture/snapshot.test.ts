import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { expect, test } from 'vitest';
import ts from 'typescript';
import { originalLines, reviewedSources } from './reviewed-source.js';

// git ls-tree -r 6566ec30726bfe1b1a7408dff1d7871fd53a2928, verified against Git blobs.
// Git is not needed to verify a fresh source archive.
const frozen = {
  'kernel/contracts': 'd018223582e237bd0e052a5eb2a42044eaf68d6f3ce9845b4795b7b78ba56b7c',
  'kernel/core': 'b2f1f760eca919badfd889ab2c9fc92e781546a66816977f17a25404d59e27c4',
  'kernel/services': '440834c8e6c3232e68b1fba8d5cf2be995c49c8238eb48d19a3d0cbcc3358407',
  'kernel/sdk': 'f7c922b88073b4c52bf99948e91a6d263c68419739ea01e7ada150bd6bb8d24a',
  'protocols/baselines': 'fe3cda477dcb65a215c7cdf91ec3a4a52dc7cfefc8a24f7db8b9f202c165bc4f',
};
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = dir + '/' + entry.name;
    if (entry.isDirectory()) return sources(file);
    if (!entry.isFile()) throw Error('Unexpected source entry ' + file);
    return [file];
  });
}
test('N17 V1 baseline and each exact kernel maintenance change match the reviewed source', () => {
  const groups = Object.entries(frozen).map(([root, expected]) => ({
    root,
    expected,
    files: root.startsWith('kernel/')
      ? [root + '/package.json', root + '/tsconfig.json', ...sources(root + '/src')]
      : [root + '/1.0.0.lock.json'],
  }));
  const baseline = reviewedSources(groups.flatMap(({ files }) => files));
  for (const { root, expected, files } of groups) {
    const h = createHash('sha256');
    for (const file of files.sort()) {
      const bytes = baseline.get(file);
      if (!bytes) throw Error(file);
      h.update(file).update('\0').update(bytes).update('\0');
    }
    expect(h.digest('hex'), root).toBe(expected);
  }
});
test('N17 trusted isolation declarations have a separate, reviewed signature', () => {
  const expected = {
    'kernel/composition/dist/isolated': '8adc807e6d1ec2650eebfd5b21d6f75cb0e0670223fc74068e067cf979c7f311',
    'protocols/dist/probe-scope': 'b8088cdbd5cd15821896449afd58b632659346b7f30f926545860f5b199d298b',
    'protocols/dist/isolation-v2': 'df2bff38a197c79031e682731f4963ce2c6bebb5d46c76ff9f1f9db78eae43f5',
    'infrastructure/execution/dist/index': '8cefc765bbcb55a043ec7a746a9407ec204ebcb849471b97e7608f1b3260b902',
    'sandbox/recovery/dist/settlement': '0ee6a97f212ec67f59faf715f9e0df1aea72aaba2c06219cbe034e91c5e9e209',
  };
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed, removeComments: true });
  for (const [path, signature] of Object.entries(expected)) {
    const file = path + '.d.ts';
    const data = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
    expect(createHash('sha256').update(printer.printFile(data)).digest('hex'), path).toBe(signature);
  }
});

test('maintenance checks reject drift within a hunk and preserve unreviewed bytes for the frozen digest', () => {
  const diff = '@@ -1 +0,0 @@\n-old\n@@ -2 +1 @@\n-left\n+right\n@@ -3,0 +3 @@\n+extra\n';
  expect(originalLines('right\nkeep\nextra\n', diff)).toBe('old\nleft\nkeep\n');
  expect(originalLines('right\ndrift\nextra\n', diff)).not.toBe('old\nleft\nkeep\n');
  expect(() => originalLines('changed\nkeep\nextra\n', diff)).toThrow();
  expect(() => originalLines('prefix\nright\nkeep\nextra\n', diff)).toThrow();
  expect(() => originalLines('right\nkeep\nextra\n', diff.replace('+3', '+20'))).toThrow();
});
