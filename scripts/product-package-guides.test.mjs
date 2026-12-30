// Run before packaging. No runtime downloads, staged kit or network are needed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { packageGuides } from './product-package-guides.mjs';

const source = (name) => readFileSync(new URL('../docs/specifications/' + name, import.meta.url), 'utf8');
const product = source('PRODUCT.md');
const web = source('WEB.md');
const guides = packageGuides(product, web);
assert.deepEqual(Object.keys(guides).sort(), ['README.md', 'WEB.md']);
assert.match(guides['README.md'], /^# .+\n\n.*\]\(WEB\.md\)/);
const manual = guides['WEB.md'];
assert.match(manual, /\]\(README\.md\)/);
assert.match(manual, /\]\(#专用-vz-的在途失联试验\)/);
assert.doesNotMatch(manual, /(?:web:check-candidate|test:web-arcs) R\d+/);
// GitHub drops the ideographic comma as well as the punctuation used by
// our older ADR headings. Preserve the words on both sides of the mark.
const headingId = (line) =>
  line
    .replace(/^#+ /, '')
    .toLowerCase()
    .replace(/[.·、]/g, '')
    .replaceAll(' ', '-');
assert.equal(headingId('## ADR-1 消息、回执'), 'adr-1-消息回执');
for (const [, path] of web.matchAll(/\]\(\.\.\/([^)]+)\)/g)) {
  assert(manual.includes('`docs/' + path + '`'), 'Lost repository reference ' + path);
  const [file, anchor] = path.split('#');
  if (anchor) {
    const text = readFileSync(new URL('../docs/' + file, import.meta.url), 'utf8');
    assert(
      text.split(/\r?\n/).some((line) => line.startsWith('#') && headingId(line) === anchor),
      'Missing repository heading ' + path,
    );
  }
}
for (const guide of Object.values(guides)) {
  for (const [, target] of guide.matchAll(/\]\(([^)]*)\)/g)) {
    assert(target.startsWith('#') || Object.hasOwn(guides, target), 'Invalid kit link');
  }
}
assert.deepEqual(packageGuides(product, web), guides);
for (const target of [
  '../../escape',
  '../roadmap/../specifications/WEB.md',
  '/outside',
  'missing.md',
  '../acceptance/missing.md',
  '#missing',
]) {
  assert.throws(() => packageGuides(product, web + '\n[bad](' + target + ')'), /Invalid guide link/);
}
assert.throws(() => packageGuides('', web), /Missing guide title/);
console.log('Offline kit guides, repository references and broken link checks passed');
