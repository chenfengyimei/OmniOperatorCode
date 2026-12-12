// N05 validates design evidence. It never starts a provider or a reference project.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { checkIndex, doc, rows, series } from './architecture-docs.mjs';

const {
  values: { references },
} = parseArgs({ options: { references: { type: 'string' } } });
const deliverables = [
  'architecture/EXECUTION',
  'specifications/SANDBOX',
  'architecture/ISOLATION',
  'architecture/DEPENDENCIES',
  'architecture/PROVIDERS',
  'legacy/AGENT_MATRIX',
  'specifications/KERNEL_COMPATIBILITY',
  'roadmap/PHASE2',
];
const links = checkIndex([...deliverables, 'acceptance/N05']);
const receipt = doc('acceptance/N05');
for (const name of deliverables) assert(receipt.includes('](../' + name + '.md)'), 'N05 缺少交付物 ' + name);
const first = series('roadmap/PHASE1', 'N', 5, 5, 0);
assert.equal(first.get('N04')[2], '已通过', '缺少第一阶段确认');
const nodes = series('roadmap/PHASE2', 'N', 13, 5, 5);
assert.deepEqual([...nodes.keys()], [...nodes.keys()].sort(), '节点顺序错误');
let previous = 'N04';
let pending = false;
for (const [id, [dependency, , status, evidence]] of nodes) {
  assert.equal(dependency, previous, id + ' 前置错误');
  assert(['未启动', '进行中', '技术通过'].includes(status), id + ' 状态无效');
  if (pending) assert.equal(status, '未启动', id + ' 前置节点未通过');
  if (status === '技术通过') {
    assert(evidence.includes('](../acceptance/' + id + '.md)'), id + ' 缺少验收记录');
    assert(doc('acceptance/' + id).startsWith('# ' + id + ' '), id + ' 验收记录编号不匹配');
  } else pending = true;
  previous = id;
}

const layers = rows('architecture/DEPENDENCIES', /^sb-[a-z]+$/, 4);
const protocols = series('specifications/SANDBOX', 'SB', 12, 4);
for (const [id, [, owner]] of protocols) assert(layers.has(owner), id + ' 未指定有效组件');
const cases = series('architecture/ISOLATION', 'I', 14, 4);
for (const [id, [, , node]] of cases) assert(nodes.has(node), id + ' 主验节点不存在');
const matrix = rows('architecture/PROVIDERS', /^(macOS|Windows|Linux|VM|Mock)\b/, 7);
for (const platform of [
  'macOS ARM64 原生',
  'Linux x64 原生',
  'Linux x64 本地容器',
  'Windows x64 原生',
  'VM 扩展',
  'Mock',
])
  assert(matrix.has(platform), platform + ' 缺少能力记录');
for (const [name, fields] of matrix)
  for (const field of fields) {
    if (name === 'Mock') assert.equal(field, '不可用', 'Mock 不具备真实隔离能力');
    else assert(/^(未验证|不可用|部分支持|已验证)/.test(field), name + ' 能力状态无效');
    if (/^(已验证|部分支持)/.test(field))
      assert(/\[[^\]\n]+\]\((?:https:\/\/|\.\.\/acceptance\/)\S+\)/.test(field), name + ' 缺少实测证据链接');
  }
console.log(
  'N05 八项资料和 %d 个本地链接，N05–N17、SB01–SB12、I01–I14 与 %d 行平台矩阵通过',
  links,
  matrix.size,
);

const projects = new Map([
  ['deepseek-ai/deepseek-harness', 'dsh'],
  ['openai/codex', 'codex'],
  ['anomalyco/opencode', 'opencode'],
]);
const commits = new Map();
const sources = doc('legacy/AGENT_MATRIX');
const pattern =
  /\[([^\]\n]+)\]\(https:\/\/github\.com\/([^/]+\/[^/]+)\/blob\/([a-f0-9]{40})\/([\w/.-]+)#L(\d+)-L(\d+)\)/g;
const pins = [...sources.matchAll(pattern)];
assert(
  pins.length > 0 && pins.length === sources.split('](https://github.com/').length - 1,
  '参考链接应固定提交和行段',
);
for (const [, label, project, sha, file, start, end] of pins) {
  const folder = projects.get(project);
  assert(folder && Number(start) > 0 && Number(start) <= Number(end), label + ' 引用不完整');
  if (!commits.has(project)) commits.set(project, sha);
  assert.equal(commits.get(project), sha, project + ' 混用参考版本');
  if (!references) continue;
  const code = execFileSync(
    'git',
    ['-C', resolve(references, folder), 'cat-file', 'blob', sha + ':' + file],
    { encoding: 'utf8', env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } },
  );
  const lines = code.split(/\r?\n/);
  assert(Number(end) <= lines.length, label + ' 行号越界');
  const excerpt = lines.slice(Number(start) - 1, Number(end)).join('\n');
  if (/^\w+$/.test(label)) assert(excerpt.includes(label), file + ' 引用符号漂移 ' + label);
}
assert.equal(commits.size, projects.size, '参考工程不完整');
console.log(
  '%d 个固定源码引用，%s',
  pins.length,
  references ? '已只读核对原始 Git 对象' : '仅核对格式及版本一致性',
);
