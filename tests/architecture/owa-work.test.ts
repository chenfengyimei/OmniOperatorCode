import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, test } from 'vitest';

test('ADR-243 scoped work and Runtime observations retain their own declarations', () => {
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed, removeComments: true });
  const expected = {
    'owa/adapters/dist/facts-v1': '775741a7ee7c10969ebdb74ca9dd8d61e08857dcd4d61023bda4fd4b9c085228',
    'owa/composition/dist/work-v1': 'cc2c6b55121241d6d46fe663066758b37687410f585d29c31e04ee775dda6198',
    'owa/composition/dist/progress': 'aa064cb71c108de1ce77e25dc245267545ea1a534232df633d3f18f0af120b8a',
    'owa/composition/dist/work-store': '48e38db6dcbad857ba6bbb1ac5bb6982b8f11e6cb8a89dc55b1a17499ebfd6f5',
  };
  for (const [name, value] of Object.entries(expected)) {
    const file = name + '.d.ts';
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
    expect(createHash('sha256').update(printer.printFile(source)).digest('hex'), name).toBe(value);
  }
});
