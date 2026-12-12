// Static review of N01 Markdown. No runtime schemas or kernel behavior are implemented here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

const base = new URL('../docs/protocols/', import.meta.url);
const read = (name) => readFileSync(new URL(name + '.md', base), 'utf8').replaceAll('\r\n', '\n');
const index = read('README');
const scenarios = read('SCENARIOS');
const files = new Map([
  ['README', index],
  ['SCENARIOS', scenarios],
]);
const cells = (line) =>
  line
    .split('|')
    .slice(1, -1)
    .map((value) => value.trim());
const rows = (text, regex) =>
  text
    .split('\n')
    .filter((line) => line.startsWith('| '))
    .map(cells)
    .filter(([first]) => regex.test(first));
const catalogue = rows(read('GOVERNANCE'), /^P\d\d$/);
const origins = new Set(rows(read('../legacy/CORE_MATRIX'), /^L\d\d$/).map((row) => row[0]));
const controls = new Set(rows(read('../architecture/SECURITY'), /^S\d\d$/).map((row) => row[0]));
const edges = new Map();
const edgeKey = (a, b) => [a, b].join(' → ');

assert.equal(catalogue.length, 20);
for (const [id, name, owner, , security] of catalogue) {
  const spec = read(id);
  files.set(id, spec);
  assert(index.includes('](' + id + '.md)'), '索引缺少 ' + id);
  assert(spec.startsWith('# ' + id + ' · ' + name + ' · '), id + ' 名称与目录不一致');
  assert(spec.includes('1.0.0 候选 · 牵头 ' + owner + ' · 使用方 '), id + ' 版本或归属错误');
  const references = spec.split('\n').find((line) => line.startsWith('[安全场景]'));
  assert(references?.includes('SECURITY.md) ' + security + ' · [旧版依据]'), id + ' 安全映射不一致');
  const legacy = references.match(/L\d\d/g) ?? [];
  assert(legacy.length || references.includes('新设计'), id + ' 缺少来源');
  for (const item of legacy) assert(origins.has(item), id + ' 未知旧版依据 ' + item);
  for (const heading of ['数据与接口', '行为边界', '契约用例']) {
    assert(spec.includes('## ' + heading + '\n'), id + ' 缺少 ' + heading);
  }
  const cases = rows(spec.split('## 契约用例\n')[1], /^(正常|拒绝|边界)$/);
  assert.deepEqual(
    cases.map((r) => r[0]),
    ['正常', '拒绝', '边界'],
    id + ' 用例类别不完整',
  );
  assert(
    cases.every((r) => r.length === 3 && r.every(Boolean)),
    id + ' 用例未填写',
  );

  const table = spec.match(/^\| 起点 \|[^\n]+\n(?:\|[^\n]+\n)+/m);
  if (!table) continue;
  const allowed = new Set();
  const triggers = new Set();
  for (const row of table[0].trimEnd().split('\n').slice(2)) {
    const [from, event, to, condition] = cells(row);
    assert(from && event && to && condition, id + ' 状态行不完整');
    for (const state of from.split('、')) {
      // Opening can drain on either a startup error or an explicit close.
      const trigger = state + ':' + event;
      assert(!triggers.has(trigger), id + ' 重复的状态触发条件 ' + trigger);
      triggers.add(trigger);
      allowed.add(edgeKey(state, to));
    }
  }
  edges.set(id, allowed);
}

for (const [name, text] of files) {
  let width;
  let fenced = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('```')) fenced = !fenced;
    if (fenced) continue;
    if (line.startsWith('|')) {
      width ??= cells(line).length;
      assert(line.endsWith('|') && cells(line).length === width, name + ' 表格列数有误 ' + line);
    } else width = undefined;
    for (const [, link] of line.matchAll(/\[[^\]\n]*\]\(([^)]+)\)/g)) {
      const path = new URL(link, base);
      assert(
        path.href.startsWith(new URL('../../', base).href) && statSync(path).isFile(),
        name + ' 断链 ' + link,
      );
    }
  }
  assert(!fenced, name + ' 代码围栏未闭合');
}
console.log('20 份协议与 60 个用例条目的格式、来源、牵头模块及安全映射通过');

function numbered(prefix, count) {
  const set = rows(scenarios, new RegExp('^' + prefix + '[0-9]+$'));
  assert.deepEqual(
    set.map((row) => row[0]),
    Array.from({ length: count }, (_, i) => prefix + String(i + 1).padStart(2, '0')),
    prefix + ' 走查编号不完整',
  );
  return set;
}

const covered = new Map([...edges.keys()].map((id) => [id, new Set()]));
const seen = new Set();
for (const [test, id, path, assertion, refs] of numbered('T', 31)) {
  const steps = path.split(' → ');
  assert(assertion && steps.length >= 2 && edges.has(id), test + ' 走查路径不完整');
  for (const ref of refs.split(', ')) {
    assert(controls.has(ref), test + ' 未知安全编号 ' + ref);
    seen.add(ref);
  }
  for (let i = 1; i < steps.length; i++) {
    const edge = edgeKey(steps[i - 1], steps[i]);
    assert(edges.get(id).has(edge), [test, id, '状态表缺少', edge].join(' '));
    covered.get(id).add(edge);
  }
}
assert.deepEqual(seen, controls, '存在未走查的安全场景');
const blocked = new Set();
for (const [test, id, edge, reason] of numbered('X', 10)) {
  const states = new Set([...(edges.get(id) ?? [])].flatMap((e) => e.split(' → ')));
  const pair = edge.split(' → ');
  assert(reason && pair.length === 2 && pair.every((state) => states.has(state)), test + ' 无效反例');
  assert(!edges.get(id).has(edge), test + ' 允许了禁止转移 ' + edge);
  blocked.add(id);
}
assert.deepEqual(blocked, new Set(edges.keys()), '存在缺少反例的状态表');
let edgeCount = 0;
for (const [id, allowed] of edges) {
  assert.deepEqual(covered.get(id), allowed, id + ' 存在未走查的状态转移');
  edgeCount += allowed.size;
}
console.log('%d 张状态表、%d 条允许边、31 条路径、10 条禁止转移及 S01–S12 关联通过', edges.size, edgeCount);

// Recompute the three fixed, integer-only example preimages, not a general wire decoder.
const sample = JSON.parse(scenarios.match(/```json\n([\s\S]+?)\n```/)[1]);
assert.deepEqual(
  [sample.frame.protocol, sample.frame.version, sample.frame.kind],
  ['p07', '1.0.0', 'request'],
);
const { principalId, spaceId } = sample.subject;
const { capability, args, targetId, isolation, timeoutMs, taskId, retryOf } = sample.frame.body;
const { generation, name, version } = capability;
for (const [test, , hash] of numbered('F', 3)) {
  const input = test === 'F02' ? Object.entries(args).reverse() : Object.entries(args);
  const obj = Object.fromEntries(input);
  if (test === 'F03') obj.delta = 2;
  const canonicalArgs = Object.fromEntries(
    Object.keys(obj)
      .sort()
      .map((k) => [k, obj[k]]),
  );
  const preimage = [
    'invoke.v1',
    [
      { principalId, spaceId },
      { generation, name, version },
      targetId,
      canonicalArgs,
      isolation,
      timeoutMs,
      taskId ?? null,
      retryOf ?? null,
    ],
  ];
  const actual = createHash('sha256').update(JSON.stringify(preimage)).digest('hex');
  assert.equal(hash, '`' + actual + '`', test + ' 摘要不一致');
}
const counts = numbered('C', 8).map(([, , outcome, dispatches, effects]) => {
  assert(outcome, '缺少崩溃窗口处置要求');
  return dispatches + '/' + effects;
});
assert.deepEqual(counts, ['0/0', '1/1', '0/0', '1/1', '1/1', '0/0', '1/1', '0/0']);
console.log('3 组指纹复算通过，8 个故障窗口的预期计数与基线一致（未执行故障注入）');
