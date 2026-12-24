import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => readFileSync(resolve(root, file), 'utf8');
export const doc = (name) => read('docs/' + name + '.md');

export function checkIndex(docs, extra = []) {
  let links = 0;
  const home = read('README.md');
  for (const file of [...extra, ...docs.map((name) => 'docs/' + name + '.md')]) {
    const text = read(file);
    const readme = file === 'README.md' || file === 'README.en.md';
    assert.match(text, readme ? /^<h1 align="center">OmniOperatorCode<\/h1>\r?\n/ : /^# \S/);
    if (file.startsWith('docs/')) assert(home.includes('](' + file + ')'), '首页缺少 ' + file);
    const references = /\[[^\]\n]*\]\(([^)\n]+)\)|<a\s+href="([^"\n]+)"/g;
    for (const [, markdown, html] of text.matchAll(references)) {
      const target = markdown ?? html;
      if (/^(?:https?:|#|mailto:)/.test(target)) continue;
      const path = resolve(root, dirname(file), decodeURIComponent(target.split('#')[0]));
      assert(
        path.startsWith(root) && statSync(path, { throwIfNoEntry: false })?.isFile(),
        file + ' → ' + target,
      );
      links++;
    }
  }
  return links;
}

// The architecture tables use plain cells without escaped pipes.
export function rows(name, pattern, width) {
  const records = new Map();
  for (const line of doc(name).split(/\r?\n/)) {
    if (!line.startsWith('|')) continue;
    const [key, ...fields] = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (!pattern.test(key)) continue;
    assert(fields.length === width - 1 && fields.every(Boolean), name + ' 记录不完整 ' + key);
    assert(!records.has(key), name + ' 重复编号 ' + key);
    records.set(key, fields);
  }
  return records;
}

export function series(name, prefix, count, width, start = 1) {
  const records = rows(name, new RegExp('^' + prefix + '[0-9]+$'), width);
  const expected = Array.from({ length: count }, (_, i) => prefix + String(start + i).padStart(2, '0'));
  assert.deepEqual([...records.keys()].sort(), expected.sort(), name + ' 编号缺失或超出基线');
  return records;
}
