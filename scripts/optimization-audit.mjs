// Read-only inventory. The architecture table owns paths and allowed edges.
// Run from a checkout, after staging additions, to audit the intended change.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { parseArgs } from 'node:util';
import { rows } from './architecture-docs.mjs';

const { values } = parseArgs({ options: { json: { type: 'boolean' } } });
const read = (file) => readFileSync(file, 'utf8');
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const layers = rows('architecture/DEPENDENCIES', /^[a-z][a-z-]*$/, 4);
const scope = rows('roadmap/OPTIMIZATION', /^O\d\d$/, 5);
const owners = new Map();
for (const [node, [, names]] of scope) {
  if (names === '—') continue;
  for (const name of names.split(/,\s*/)) {
    assert(layers.has(name), 'Unknown component ' + name);
    assert(!owners.has(name), 'Duplicate component ' + name);
    owners.set(name, node);
  }
}
const packages = new Set(files.filter((p) => p.endsWith('/package.json')));
const source = files.filter(
  (file) =>
    file.includes('/src/') ||
    file.includes('/native/') ||
    file.endsWith('/openapi.json') ||
    file.endsWith('/index.html'),
);
const modules = [];
const large = [];
for (const [name, [path, , responsibility]] of layers) {
  const node = owners.get(name);
  assert(node, 'No audit node for ' + name);
  if (name !== 'tests') assert(packages.delete(path + 'package.json'), 'Missing package ' + path);
  const entries = source.filter((p) => p.startsWith(path));
  const schemas = entries.filter((p) => p.includes('/schemas/') && p.endsWith('.json'));
  const code = entries.filter((p) => /\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/.test(p));
  const sizes = code.map((file) => {
    const lines = read(file).trimEnd().split('\n').length;
    if (lines >= 1000) large.push({ file, lines, node, generated: file.endsWith('/generated.ts') });
    return lines;
  });
  modules.push({
    name,
    node,
    path,
    responsibility,
    schemas,
    sources: entries,
    lines: sizes.reduce((a, b) => a + b, 0),
    locks: files.filter((p) => p.startsWith(path) && (p.endsWith('.lock.json') || p.includes('/baselines/'))),
  });
}
assert.deepEqual([...packages], [], 'Package missing from the dependency table');
assert.deepEqual(modules.flatMap((m) => m.sources).sort(), source.sort(), 'Unowned or overlapping source');
large.sort((a, b) => b.lines - a.lines);

// A document without inbound Markdown links is a review candidate only.
// Entry points, code references and historical acceptance evidence still need human review.
const docs = new Map(files.filter((p) => p.endsWith('.md')).map((p) => [p, new Set()]));
for (const file of docs.keys()) {
  const links = /\[[^\]\n]*\]\(([^)\n]+)\)|<a\s+href="([^"\n]+)"/g;
  for (const [, markdown, html] of read(file).matchAll(links)) {
    const relative = (markdown ?? html).split(/[?#]/)[0];
    if (!relative.endsWith('.md') || /^([a-z]+:|\/\/)/i.test(relative)) continue;
    const target = posix.join(posix.dirname(file), decodeURIComponent(relative));
    assert(docs.has(target), 'Missing link ' + file + ' → ' + target);
    if (target !== file) docs.get(target).add(file);
  }
}
const unlinked = [...docs.keys()].filter((p) => !docs.get(p).size);
const counts = {
  layers: modules.length,
  packages: modules.filter((m) => m.name !== 'tests').length,
  sources: source.length,
  lines: modules.reduce((n, m) => n + m.lines, 0),
  schemas: modules.flatMap((m) => m.schemas).length,
  locks: modules.flatMap((m) => m.locks).length,
  markdown: docs.size,
};
if (values.json) {
  const references = [...docs].map(([file, from]) => ({ file, from: [...from] }));
  console.log(JSON.stringify({ counts, modules, large, unlinked, references }, null, 2));
} else {
  console.log(counts);
  for (const row of large) console.log(row.node, row.lines, row.file, row.generated ? '(generated)' : '');
  console.log('No incoming Markdown links:', unlinked);
}
