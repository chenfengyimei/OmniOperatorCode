// N00 checks review documents, not future TypeScript imports or kernel behavior.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';

import { checkIndex, doc, rows, series } from './architecture-docs.mjs';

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
console.log('首页和本地链接通过，共 %d 个链接', checkIndex(docs, ['README.md', 'README.en.md', 'AGENTS.md']));

const components = rows('architecture/DEPENDENCIES', /^[a-z][a-z-]*$/, 4);
const sandbox = [
  'contracts',
  'policy',
  'core',
  'workspace',
  'process',
  'resources',
  'network',
  'credentials',
  'recovery',
  'providers',
  'sdk',
].map((part) => 'sb-' + part);
const runtime = [
  'rt-contracts',
  'rt-core',
  'rt-session',
  'rt-events',
  'rt-persistence',
  'rt-model',
  'rt-gateway',
  'rt-providers',
  'rt-context',
  'rt-budget',
  'rt-tools',
  'rt-adapters',
  'rt-loop',
  'rt-recovery',
  'rt-worker',
  'rt-sdk',
  'rt-composition',
];
const phaseFour = [
  'ow-contracts',
  'ar-contracts',
  'project-store',
  'owa-core',
  'arcs-core',
  'arcs-sdk',
  'contract-governance',
  'acceptance-governance',
  'owa-adapters',
  'owa-sdk',
  'owa-composition',
];
const phaseFive = [
  'coding-pack',
  'git-governance',
  'test-governance',
  'cp-intelligence',
  'engineering-host',
  'md-contracts',
  'ex-contracts',
  'cp-contracts',
  'ex-core',
  'ex-market-contracts',
  'ex-market-core',
  'ex-market-sdk',
  'cp-core',
  'md-core',
  'md-providers',
];
const phaseSix = [
  'product-delivery',
  'pd-contracts',
  'product-core',
  'product-store',
  'product-host',
  'product-transport',
  'product-api',
  'product-daemon',
  'product-sdk',
  'omnicode',
];
const phaseSeven = ['wb-contracts', 'web-gateway', 'web-ui'];
const phaseEight = ['workbench-client', 'workbench-ui', 'app-shell'];
const names = [
  ...phaseEight,
  ...phaseSeven,
  ...phaseSix,
  ...phaseFive,
  ...phaseFour,
  ...runtime,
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
  ...sandbox,
  'testing',
  'tests',
];
assert.deepEqual([...components.keys()].sort(), names.sort(), '组件清单与当前节点范围不符');
const split = (value) => (value === '—' ? [] : value.split(/,\s*/));
const graph = new Map();
const dirs = new Set();
for (const [name, [dir, deps]] of components) {
  assert(
    dir.endsWith('/') && ![...dirs].some((d) => d.startsWith(dir) || dir.startsWith(d)),
    '目录归属冲突 ' + dir,
  );
  if (sandbox.includes(name)) assert.equal(dir, 'sandbox/' + name.slice(3) + '/', 'Sandbox 目录错误 ' + name);
  if (runtime.includes(name)) assert.equal(dir, 'runtime/' + name.slice(3) + '/');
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
  if (name === 'app-shell') {
    assert.deepEqual([...targets], ['protocols']);
    continue;
  }
  if (name === 'workbench-client') {
    assert.deepEqual([...targets].sort(), ['protocols', 'wb-contracts']);
    continue;
  }
  if (['wb-contracts', 'workbench-ui', 'web-ui'].includes(name)) {
    const allowed = ['protocols', 'wb-contracts', 'workbench-client'];
    if (name === 'web-ui') allowed.push('workbench-ui');
    assert.deepEqual(
      [...targets].sort(),
      name === 'wb-contracts' ? [] : allowed,
      '浏览器只允许共享工作台与纯协议',
    );
    continue;
  }
  if (name === 'protocols') assert.equal(targets.size, 0, '协议包必须独立');
  else assert(targets.has('protocols'), name + ' 未关联公共协议');
  if (['testing', 'tests'].includes(name)) continue;
  if (sandbox.includes(name) && name !== 'sb-contracts')
    assert(targets.has('sb-contracts'), name + ' 未关联独立契约');
  for (const target of targets) {
    assert(!['testing', 'tests'].includes(target), name + ' 依赖测试组件 ' + target);
    if (name === 'web-gateway') {
      assert(
        [
          'wb-contracts',
          'protocols',
          'pd-contracts',
          'product-store',
          'product-core',
          'product-sdk',
          'product-transport',
        ].includes(target),
        '网关越层 ' + target,
      );
      if (graph.get(name).includes(target))
        assert(['wb-contracts', 'product-sdk', 'product-store'].includes(target));
      continue;
    }
    assert(!phaseEight.includes(target), '下层不能引用桌面组件 ' + name);
    if (phaseSeven.includes(target)) {
      assert(phaseSix.includes(name) && target !== 'web-ui', '下层不能引用 Web ' + name);
      if (target === 'web-gateway') assert.equal(name, 'omnicode');
      if (target === 'wb-contracts' && graph.get(name).includes(target))
        assert(['product-host', 'product-sdk', 'product-core'].includes(name));
      continue;
    }
    if (phaseSix.includes(name)) {
      if (name === 'omnicode' && target === 'product-store' && !graph.get(name).includes(target)) continue;
      if (name === 'pd-contracts') assert.equal(target, 'protocols');
      if (
        [
          'product-core',
          'product-store',
          'product-api',
          'product-transport',
          'product-sdk',
          'omnicode',
        ].includes(name)
      )
        assert(
          ['protocols', 'pd-contracts', 'product-core', 'product-sdk', 'product-transport'].includes(target),
          '产品客户端或纯逻辑不得跨层 ' + name + ' → ' + target,
        );
      if (graph.get(name).includes(target) && !phaseSix.includes(target))
        assert(
          target === 'protocols' ||
            (name === 'product-delivery' && target === 'git-governance') ||
            (name === 'product-host' &&
              [
                'arcs-sdk',
                'owa-composition',
                'owa-adapters',
                'rt-budget',
                'rt-gateway',
                'rt-providers',
                'cp-core',
                'protocols',
                'sb-contracts',
                'sb-providers',
                'sb-workspace',
                'composition',
                'engineering-host',
                'coding-pack',
                'cp-contracts',
                'ex-core', // ADR-145. Source restriction and negative cases enforce mcp.ts only.
              ].includes(target)),
          '未经评审的产品装配 ' + target,
        );
      continue;
    }
    assert(!phaseSix.includes(target), '底层不能引用产品');
    if (phaseFive.includes(name)) {
      if (name.endsWith('-governance'))
        assert(
          ['cp-core', 'cp-contracts', 'ow-contracts', 'protocols'].includes(target),
          '工程领域只允许依赖纯契约和算法',
        );
      if (name === 'coding-pack' && graph.get(name).includes(target))
        assert(
          phaseFive.includes(target) || ['ow-contracts', 'owa-adapters'].includes(target),
          '组装端不能直接触达底层',
        );
      if (name === 'cp-intelligence') assert(['cp-core', 'cp-contracts', 'protocols'].includes(target));
      if (name.endsWith('-contracts')) {
        if (name === 'ex-market-contracts') assert(['protocols', 'ex-contracts'].includes(target));
        else assert.equal(target, 'protocols');
      }
      if (name.endsWith('-core'))
        assert(
          target === 'protocols' || (phaseFive.includes(target) && target.endsWith('-contracts')),
          name + ' crosses core boundary',
        );
      continue;
    }
    assert(!phaseFive.includes(target), '基础层不得依赖第五阶段');
    if (phaseFour.includes(name)) {
      const base = ['protocols', 'project-store', 'ow-contracts', 'ar-contracts'];
      const permitted = name.startsWith('ar')
        ? [...base, 'arcs-core']
        : name.endsWith('governance')
          ? ['ow-contracts', 'ar-contracts', 'protocols']
          : name === 'owa-adapters' || name === 'owa-composition'
            ? [...phaseFour, ...runtime, 'sdk', 'contracts', 'protocols']
            : base;
      assert(permitted.includes(target), '第四阶段越层 ' + name + ' → ' + target);
      continue;
    }
    assert(!phaseFour.includes(target), '基础层不得依赖第四阶段');
    if (runtime.includes(name)) {
      const sdk = name === 'rt-adapters' && ['sdk', 'contracts'].includes(target);
      assert(
        target === 'protocols' || runtime.includes(target) || sdk,
        'Runtime 越层 ' + name + ' → ' + target,
      );
      if (graph.get(name).includes(target)) assert(target !== 'contracts', '禁止直接引用内核契约');
      continue;
    }
    assert(!runtime.includes(target), '底层不能依赖运行时');
    if (sandbox.includes(name)) {
      const service = name === 'sb-sdk' && sandbox.includes(target) && target !== 'sb-providers';
      assert(
        target === 'protocols' || target === 'sb-contracts' || service,
        'Sandbox 越层 ' + name + ' → ' + target,
      );
      continue;
    }
    if (sandbox.includes(target)) {
      // K16 reaches Sandbox only transitively through the reviewed adapter.
      const direct = graph.get(name).includes(target);
      const port = ['sb-contracts', 'sb-policy', 'sb-sdk', 'sb-providers', 'sb-recovery'].includes(target);
      const allowed = name === 'execution' ? !direct || port : name === 'composition' && !direct;
      assert(allowed, '微内核侧越界 ' + name + ' → ' + target);
      continue;
    }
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
