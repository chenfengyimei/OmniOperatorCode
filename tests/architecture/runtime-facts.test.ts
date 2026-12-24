import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, test } from 'vitest';

test('ADR-242 versioned tool, observation and budget APIs have independent signatures', () => {
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed, removeComments: true });
  const expected = {
    'contracts/dist/facts-v1': '609fdf580dfc277bc32de0ffc6ba171cb836e76a24c0d8b4a26f8cf9a6bc2812',
    'composition/dist/facts-v1': 'eb95e8214f3f368eb686c479e02c8b0f3cc9b973fa59df399909c59ec6bc4338',
    'budget/dist/plan-v1': 'ddded0abee3abe71d298f7e200ca4f98e444951fe89ada38df2f0bceb7415f97',
    'tools/dist/projection-v3': '0e2d1d0b3aa7a7b62f4c19856d63c67aeb07a471d73ff4696d13d13efd0c5c48',
  };
  for (const [name, value] of Object.entries(expected)) {
    const file = 'runtime/' + name + '.d.ts';
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
    expect(createHash('sha256').update(printer.printFile(source)).digest('hex'), name).toBe(value);
  }
});
