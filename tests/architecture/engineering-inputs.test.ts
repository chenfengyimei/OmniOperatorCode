import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, test } from 'vitest';

test('ADR-244 engineering inputs and reference protection have independent signatures', () => {
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed, removeComments: true });
  const expected = {
    'core/dist/refs-v1': 'b4e61543d1c16930162957d9cea9cd2e4d2f945a70b8f2d5a6c94fe79277dbd2',
    'host/dist/observations-v1': 'e4f2ec6c443f03b296d34a060fc9857be5789ef646177e0c962f4d557056f9d8',
    'pack/dist/project-v1': '0b93f14e2a7fef35a2da24884c1088a13324e8bb8d07da129a451bf34339e4e3',
  };
  for (const [name, value] of Object.entries(expected)) {
    const file = 'coding/' + name + '.d.ts';
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
    expect(createHash('sha256').update(printer.printFile(source)).digest('hex'), name).toBe(value);
  }
});
