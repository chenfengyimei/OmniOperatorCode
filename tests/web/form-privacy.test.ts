import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, test } from 'vitest';

// A browser can persist form state independently of HTTP caching or Web Storage.
// Forms and individual fields both opt out, including controls outside a form.
function unprotected(file: string, text: string) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  const missing: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source);
      if (['form', 'input', 'select', 'textarea'].includes(tag)) {
        let off = false;
        for (const attr of node.attributes.properties) {
          if (ts.isJsxSpreadAttribute(attr)) off = false;
          else if (attr.name.getText(source).toLowerCase() === 'autocomplete')
            off =
              !!attr.initializer && ts.isStringLiteral(attr.initializer) && attr.initializer.text === 'off';
        }
        if (!off) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          missing.push(`${file}:${line + 1} ${tag}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return missing;
}

test('N205 treats omitted, dynamic and overridden form restoration settings as unsafe', () => {
  const sample = `<form autoComplete="off">
    <input autoComplete="on" />
    <select {...options} autoComplete="off" />
    <textarea autoComplete="off" {...options} />
    <input autoComplete={mode} />
    <textarea />
  </form>`;
  expect(unprotected('sample', sample)).toEqual([
    'sample:2 input',
    'sample:4 textarea',
    'sample:5 input',
    'sample:6 textarea',
  ]);
});

test('N205 every workbench form and control opts out of browser session restoration', () => {
  for (const folder of ['web', 'workbench-ui']) {
    const dir = fileURLToPath(new URL('../../interfaces/' + folder + '/src/', import.meta.url));
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((file) =>
      file.endsWith('.tsx'),
    );
    if (folder === 'workbench-ui') expect(files).toContain('conversation.tsx');
    expect(files.flatMap((file) => unprotected(file, readFileSync(join(dir, file), 'utf8')))).toEqual([]);
  }
});
