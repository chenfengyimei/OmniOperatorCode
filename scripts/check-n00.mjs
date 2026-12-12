// N00 checks review documents, not future TypeScript imports or kernel behavior.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const {
  values: { legacy },
} = parseArgs({ options: { legacy: { type: 'string' } } });
const docs = [
  'architecture/FOUNDATION',
  'specifications/MICROKERNEL',
  'architecture/DEPENDENCIES',
  'architecture/SECURITY',
  'protocols/GOVERNANCE',
  'decisions/README',
  'legacy/CORE_MATRIX',
  'roadmap/PHASE1',
  'risks/REGISTER',
  'acceptance/N00',
];
const read = (file) => readFileSync(resolve(root, file), 'utf8');
const doc = (name) => read('docs/' + name + '.md');

let links = 0;
const home = read('README.md');
for (const file of ['README.md', 'AGENTS.md', ...docs.map((name) => 'docs/' + name + '.md')]) {
  const text = read(file);
  assert.match(text, /^# \S/);
  if (file.startsWith('docs/')) assert(home.includes('](' + file + ')'), '首页缺少 ' + file);
  for (const [, target] of text.matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
    if (/^(?:https?:|#|mailto:)/.test(target)) continue;
    const path = resolve(root, dirname(file), decodeURIComponent(target.split('#')[0]));
    assert(path.startsWith(root) && statSync(path).isFile(), file + ' → ' + target);
    links++;
  }
}
console.log('首页和本地链接通过，共 %d 个链接', links);

// Only read the simple, unescaped rows of the N00 reference tables.
function rows(name, pattern, width) {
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

function series(name, prefix, count, width, start = 1) {
  const records = rows(name, new RegExp('^' + prefix + '[0-9]+$'), width);
  const expected = Array.from({ length: count }, (_, i) => prefix + String(start + i).padStart(2, '0'));
  assert.deepEqual([...records.keys()].sort(), expected, name + ' 编号缺失或超出基线');
  return records;
}

const components = rows('architecture/DEPENDENCIES', /^[a-z]+$/, 4);
const names = [
  'protocols',
  'contracts',
  'core',
  'services',
  'sdk',
  'storage',
  'diagnostics',
  'platform',
  'execution',
  'composition',
  'testing',
  'tests',
];
assert.deepEqual([...components.keys()].sort(), names.sort(), '组件清单与 N00 不符');
const split = (value) => (value === '—' ? [] : value.split(/,\s*/));
const graph = new Map();
const dirs = new Set();
for (const [name, [dir, deps]] of components) {
  assert(!dirs.has(dir), '目录归属重复 ' + dir);
  dirs.add(dir);
  const edges = split(deps);
  assert.equal(new Set(edges).size, edges.length, '重复边 ' + name);
  for (const target of edges) assert(components.has(target), '未知依赖 ' + target);
  graph.set(name, edges);
}

// Check cycles plus the transitive boundary, including indirect test-only dependencies.
const reachable = new Map();
function visit(name, path = []) {
  assert(!path.includes(name), '循环依赖 ' + [...path, name].join(' → '));
  if (reachable.has(name)) return reachable.get(name);
  const targets = new Set(graph.get(name));
  for (const dep of graph.get(name)) {
    for (const other of visit(dep, [...path, name])) targets.add(other);
  }
  reachable.set(name, targets);
  return targets;
}
for (const name of components.keys()) visit(name);
for (const [name, targets] of reachable) {
  if (name === 'protocols') assert.equal(targets.size, 0, '协议包必须独立');
  else assert(targets.has('protocols'), name + ' 未关联公共协议');
  if (['testing', 'tests'].includes(name)) continue;
  for (const target of targets) {
    assert(!['testing', 'tests'].includes(target), name + ' 依赖测试组件 ' + target);
    if (name === 'composition') continue;
    const allowed = ['protocols'];
    if (['sdk', 'core', 'services'].includes(name)) allowed.push('contracts');
    if (name === 'services') allowed.push('core');
    assert(allowed.includes(target), '越层依赖 ' + name + ' → ' + target);
  }
}
console.log('声明依赖图通过，共 %d 个组件，%d 条直接边', graph.size, [...graph.values()].flat().length);

const modules = series('specifications/MICROKERNEL', 'K', 16, 5);
const protocols = series('protocols/GOVERNANCE', 'P', 20, 5);
const security = series('architecture/SECURITY', 'S', 12, 3);
const nodes = series('roadmap/PHASE1', 'N', 5, 5, 0);
let previous = '—';
for (const [id, [predecessor]] of nodes) {
  assert.equal(predecessor, previous, id + ' 前置节点有误');
  previous = id;
}
for (const [id, [, component]] of modules) {
  assert(['core', 'services', 'sdk', 'composition'].includes(component), id + ' 内核组件归属错误');
}
const covered = new Set();
for (const [id, [, owner, , scenarios]] of protocols) {
  assert(modules.has(owner), id + ' 牵头模块不存在 ' + owner);
  for (const scenario of split(scenarios)) {
    assert(security.has(scenario), id + ' 安全场景不存在 ' + scenario);
    covered.add(scenario);
  }
}
assert.deepEqual(covered, new Set(security.keys()), '存在未关联到协议的安全场景');
console.log('N00–N04、K01–K16、P01–P20 及 S01–S12 的编号与关联通过');

const matrix = series('legacy/CORE_MATRIX', 'L', 15, 5);
const revision = doc('legacy/CORE_MATRIX').match(/固定提交为 \x60([a-f0-9]{40})\x60/)?.[1];
assert(revision?.startsWith('0bd67365'), '旧仓证据应指向指定快照 0bd67365');
const cache = new Map();
for (const [id, [source, test]] of matrix) {
  for (const [base, ref] of [
    ['agent/src/omni/', source],
    ['agent/tests/v2/', test],
  ]) {
    const match = /^\x60([\w/]+\.py)#(\w+)\x60$/.exec(ref);
    assert(match, id + ' 引用格式错误 ' + ref);
    if (!legacy) continue;
    const [, file, symbol] = match;
    const key = revision + ':' + base + file;
    if (!cache.has(key)) {
      cache.set(key, execFileSync('git', ['-C', legacy, 'show', key], { encoding: 'utf8' }));
    }
    const definition = new RegExp('^[ \\t]*(?:async )?def ' + symbol + '\\(', 'm');
    assert(definition.test(cache.get(key)), id + ' 找不到定义 ' + ref);
  }
}
console.log(
  '旧版证据矩阵 %d 组，%s',
  matrix.size,
  legacy ? '已核对 ' + revision.slice(0, 8) + ' 的源码与测试定义' : '仅核对格式，未读取旧仓',
);
