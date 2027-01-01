import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { withTempDirectory } from '@omnioperator/testing';
import { expect, test } from 'vitest';

const table = 'docs/architecture/DEPENDENCIES.md';
const config = {
  compilerOptions: {
    module: 'NodeNext',
    resolveJsonModule: true,
    paths: {
      '@omnioperator/ow-contracts/record-v1': ['./owa/contracts/src/record-v1.ts'],
      '@omnioperator/protocols/record-v1': ['./protocols/src/record-v1.ts'],
      '@omnioperator/protocols/app-host-v1': ['./protocols/src/app-host.ts'],
      '@omnioperator/engineering-host/observations-v2': ['./coding/host/src/observations-v2.ts'],
      '@omnioperator/coding-pack/project-v2': ['./coding/pack/src/project-v2.ts'],
      '@omnioperator/owa-composition/module-v1': ['./owa/composition/src/module-v1.ts'],
      '@omnioperator/rt-budget/windows-v1': ['./runtime/budget/src/windows-v1.ts'],
      '@omnioperator/coding-pack/project-v1': ['./coding/pack/src/project-v1.ts'],
      '@omnioperator/engineering-host/observations-v1': ['./coding/host/src/observations-v1.ts'],
      '@omnioperator/cp-core/refs-v1': ['./coding/core/src/refs-v1.ts'],
      '@omnioperator/product-sdk/model-v1': ['./interfaces/sdk/src/model-v1.ts'],
      '@omnioperator/pd-contracts/model-v1': ['./product/contracts/src/model-v1.ts'],
      '@omnioperator/rt-gateway/turn-v1': ['./runtime/gateway/src/turn-v1.ts'],
      '@omnioperator/rt-gateway/observation-v1': ['./runtime/gateway/src/observation-v1.ts'],
      '@omnioperator/rt-providers/http-v1': ['./runtime/providers/src/http-v1.ts'],
      '@omnioperator/rt-providers/catalogue-v1': ['./runtime/providers/src/catalogue-v1.ts'],
      '@omnioperator/owa-composition/control-v1': ['./owa/composition/src/control-v1.ts'],
      '@omnioperator/owa-composition/work-v2': ['./owa/composition/src/work-v2.ts'],
      '@omnioperator/owa-composition/work-v1': ['./owa/composition/src/work-v1.ts'],
      '@omnioperator/owa-adapters/facts-v1': ['./owa/adapters/src/facts-v1.ts'],
      '@omnioperator/ex-core': ['./extensions/core/src/index.ts'],
      '@omnioperator/sb-providers/workload-v1': ['./sandbox/providers/src/workload-v1.ts'],
      '@omnioperator/sb-sdk/workload-v1': ['./sandbox/sdk/src/workload-v1.ts'],
      '@omnioperator/sb-providers/lease-v1': ['./sandbox/providers/src/lease-v1.ts'],
      '@omnioperator/execution/lease-v1': ['./infrastructure/execution/src/lease-v1.ts'],
      '@omnioperator/engineering-host/bridge-v1': ['./coding/host/src/bridge-v1.ts'],
      '@omnioperator/engineering-host/repository-v1': ['./coding/host/src/repository-v1.ts'],
      '@omnioperator/engineering-host/services-v1': ['./coding/host/src/services-v1.ts'],
      '@omnioperator/coding-pack/workbench-v1': ['./coding/pack/src/workbench-v1.ts'],
      '@omnioperator/engineering-host/task-tools-v1': ['./coding/host/src/task-tools-v1.ts'],
      '@omnioperator/engineering-host/mirror-v1': ['./coding/host/src/mirror-v1.ts'],
      '@omnioperator/engineering-host/references-v1': ['./coding/host/src/references-v1.ts'],
      '@omnioperator/coding-pack/governance-v1': ['./coding/pack/src/governance-v1.ts'],
      '@omnioperator/coding-pack/context-v1': ['./coding/pack/src/context-v1.ts'],
      '@omnioperator/git-governance/merge-v1': ['./domains/git-agent/src/merge-v1.ts'],
      '@omnioperator/test-governance/catalog-v1': ['./domains/test-agent/src/catalog-v1.ts'],
      '@omnioperator/engineering-host/inputs-v1': ['./coding/host/src/inputs-v1.ts'],
      '@omnioperator/engineering-host/snapshot-v1': ['./coding/host/src/snapshot-v1.ts'],
      '@omnioperator/engineering-host/workspace-v1': ['./coding/host/src/workspace-v1.ts'],
      '@omnioperator/rt-composition/dispatch-v1': ['./runtime/composition/src/dispatch-v1.ts'],
      '@omnioperator/owa-adapters/dispatch-v1': ['./owa/adapters/src/dispatch-v1.ts'],
      '@omnioperator/rt-contracts/observation-v1': ['./runtime/contracts/src/observation-v1.ts'],
      '@omnioperator/rt-contracts/rejection-v1': ['./runtime/contracts/src/rejection-v1.ts'],
      '@omnioperator/rt-contracts/call-limit-v1': ['./runtime/contracts/src/call-limit-v1.ts'],
      '@omnioperator/rt-contracts/inputs-v1': ['./runtime/contracts/src/inputs-v1.ts'],
      '@omnioperator/rt-contracts/tool-fault-v1': ['./runtime/contracts/src/tool-fault-v1.ts'],
      '@omnioperator/rt-contracts/tool-policy-v1': ['./runtime/contracts/src/tool-policy-v1.ts'],
      '@omnioperator/rt-budget/plan-v1': ['./runtime/budget/src/plan-v1.ts'],
      '@omnioperator/rt-budget/input-v1': ['./runtime/budget/src/input-v1.ts'],
      '@omnioperator/rt-contracts/facts-v1': ['./runtime/contracts/src/facts-v1.ts'],
      '@omnioperator/rt-composition/facts-v1': ['./runtime/composition/src/facts-v1.ts'],
      '@omnioperator/rt-tools/projection-v3': ['./runtime/tools/src/projection-v3.ts'],
      '@omnioperator/rt-tools/projection-v2': ['./runtime/tools/src/projection-v2.ts'],
      '@omnioperator/rt-adapters/coding-v2': ['./runtime/adapters/src/coding-v2.ts'],
      '@omnioperator/pd-contracts/turn-v1': ['./product/contracts/src/turn-v1.ts'],
      '@omnioperator/pd-contracts/collaboration-v1': ['./product/contracts/src/collaboration.ts'],
      '@omnioperator/product-sdk/collaboration-v1': ['./interfaces/sdk/src/collaboration-v1.ts'],
      '@omnioperator/arcs-sdk': ['./arcs/sdk/src/index.ts'],
      '@omnioperator/pd-contracts/operator-v1': ['./product/contracts/src/operator.ts'],
      '@omnioperator/product-sdk/operator-v1': ['./interfaces/sdk/src/operator-v1.ts'],
      '@omnioperator/protocols/isolation-v4': ['./protocols/src/isolation-v4.ts'],
      '@omnioperator/protocols/isolation-v3': ['./protocols/src/isolation-v3.ts'],
      '@omnioperator/composition/qualification-v1': ['./kernel/composition/src/qualification-v1.ts'],
      '@omnioperator/execution/qualification-v1': ['./infrastructure/execution/src/qualification-v1.ts'],
      '@omnioperator/composition/development-v1': ['./kernel/composition/src/development-v1.ts'],
      '@omnioperator/execution/development-v1': ['./infrastructure/execution/src/development-v1.ts'],
      '@omnioperator/protocols/isolation-v2': ['./protocols/src/isolation-v2.ts'],
      '@omnioperator/sb-recovery/settlement': ['./sandbox/recovery/src/settlement.ts'],
      '@omnioperator/composition/isolated': ['./kernel/composition/src/isolated.ts'],
      '@core': ['./kernel/core/src/index.ts'],
      '@services': ['./kernel/services/src/index.ts'],
      '@private/*': ['./kernel/core/src/*.ts'],
    },
  },
};
const manifest = (name: string, dependencies: Record<string, string> = {}) =>
  JSON.stringify({ name, type: 'module', dependencies });

function check(files: Record<string, string>) {
  return withTempDirectory((dir) => {
    const tree = {
      [table]: readFileSync(table, 'utf8'),
      'tsconfig.json': JSON.stringify(config),
      ...files,
    };
    for (const [name, source] of Object.entries(tree)) {
      const file = join(dir, name);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, source);
    }
    const result = spawnSync(process.execPath, [resolve('scripts/check-architecture.ts')], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(result.error).toBeUndefined();
    return result;
  });
}

test('public entry points work with relative imports, aliases and dynamic imports', async () => {
  const result = await check({
    'xuexi/reference/package.json': manifest('reference'),
    'xuexi/reference/index.ts': 'export const sample = 1;',
    'protocols/src/index.ts':
      "import schema from './data.json' with {type: 'json'}; export type Id = string;",
    'protocols/src/data.json': '{}',
    'kernel/core/package.json': manifest('@core'),
    'kernel/core/src/index.ts': "export { value } from './private.js';",
    'kernel/core/src/private.ts': 'export const value=1;',
    'kernel/services/package.json': manifest('@services', { '@core': 'workspace:*' }),
    'kernel/services/src/index.ts': "import { value } from '@core';",
    'infrastructure/storage/src/index.ts':
      "import 'node:sqlite'; import type { Id } from '../../../protocols/src/index.js';",
    'kernel/composition/src/index.ts': 'export const boot = () => {};',
    'testing/src/index.ts': "export const load = () => import('../../kernel/composition/src/index.js');",
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain('Architecture OK');
});

test('root audit and research directories are ignored without hiding production directories', async () => {
  const result = await check({
    'temp/local-audit.mjs': 'export const sample = 1;',
    'docs/research/old-note.ts': 'export const note = 1;',
    'xuexi/reference/index.ts': 'export const sample = 1;',
    'misc/temp/production.ts': 'export const production = 1;',
    'misc/xuexi/production.ts': 'export const production = 1;',
    'misc/research/production.ts': 'export const production = 1;',
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('[unclassified] misc/temp/production.ts');
  expect(result.stderr).toContain('[unclassified] misc/xuexi/production.ts');
  expect(result.stderr).toContain('[unclassified] misc/research/production.ts');
  expect(result.stderr).not.toContain('[unclassified] temp/local-audit.mjs');
  expect(result.stderr).not.toContain('[unclassified] docs/research/old-note.ts');
  expect(result.stderr).not.toContain('[unclassified] xuexi/reference/index.ts');
});

test('imports into root audit and research directories remain reference-only', async () => {
  const result = await check({
    'kernel/core/src/index.ts': [
      "import '../../../temp/local-audit.js';",
      "import '../../../docs/research/old-note.js';",
      "import '../../../xuexi/reference/index.js';",
    ].join('\n'),
    'kernel/core/src/private.ts': 'export const value = 1;',
    'temp/local-audit.ts': 'export const sample = 1;',
    'docs/research/old-note.ts': 'export const note = 1;',
    'xuexi/reference/index.ts': 'export const reference = 1;',
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('[reference-only] kernel/core/src/index.ts:1 -> temp/local-audit.ts');
  expect(result.stderr).toContain('[reference-only] kernel/core/src/index.ts:2 -> docs/research/old-note.ts');
  expect(result.stderr).toContain('[reference-only] kernel/core/src/index.ts:3 -> xuexi/reference/index.ts');
});

test('source violations are found even through type references, aliases and re-exports', async () => {
  const result = await check({
    'kernel/core/src/index.ts': [
      "import type { Service } from '@services';",
      "export * from '../../../infrastructure/storage/src/index.js';",
      "import 'node:sqlite';",
      "import 'node:fs';",
      'const loaded = import(name);',
      'const wall = Date.now();',
      "const other = import('./missing.js');",
      "import raw from '../../../protocols/src/data.json' with {type: 'json'};",
    ].join('\n'),
    'kernel/core/src/private.ts': 'export type Secret = number;',
    'kernel/services/src/index.ts': "export type Service = import('@private/private').Secret;",
    'protocols/src/index.ts': "export type Data = typeof import('@core');",
    'protocols/src/data.json': '{}',
    'kernel/sdk/src/index.ts': "export * from '../../composition/src/index.js';",
    'kernel/composition/src/index.ts': "void import('../../../testing/src/index.js');",
    'testing/src/index.ts': 'export {};',
    'infrastructure/storage/src/index.ts': 'export {};',
    'kernel/core/src/a.ts': "import './b.js';",
    'kernel/core/src/b.ts': "import './a.js';",
    'misc/unknown.ts': 'export {};',
    'misc/xuexi/unknown.ts': 'export {};',
    'xuexi/reference/index.ts': 'export type Example = string;',
    'kernel/core/src/reference.ts': "import type { Example } from '../../../xuexi/reference/index.js';",
  });
  expect(result.status).toBe(1);
  for (const diagnostic of [
    'core -> services',
    'core -> storage',
    'protocols -> core',
    'sdk -> composition',
    'composition -> testing',
    '[private] kernel/services/src/index.ts:1 -> kernel/core/src/private.ts',
    '[storage-only] kernel/core/src/index.ts:3 node:sqlite',
    '[platform] kernel/core/src/index.ts:4 node:fs',
    '[dynamic] kernel/core/src/index.ts:5',
    '[platform-global] kernel/core/src/index.ts:6 Date',
    '[unresolved] kernel/core/src/index.ts:7 ./missing.js',
    '[unclassified] kernel/core/src/index.ts:8 -> protocols/src/data.json',
    '[unclassified] misc/unknown.ts',
    '[unclassified] misc/xuexi/unknown.ts',
    '[reference-only] kernel/core/src/reference.ts:1 -> xuexi/reference/index.ts',
    '[cycle] kernel/core/src/',
  ])
    expect(result.stderr).toContain(diagnostic);
});

test('manifest-only dependencies and undeclared workspace imports cannot bypass the table', async () => {
  const result = await check({
    'kernel/core/package.json': manifest('@core', { '@services': 'workspace:*', 'better-sqlite3': '1.0.0' }),
    'kernel/core/src/index.ts': 'export {};',
    'kernel/services/package.json': manifest('@services', { hidden: 'link:../core' }),
    'kernel/services/src/index.ts': "import '@core';",
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('[layer] kernel/core/package.json core -> services');
  expect(result.stderr).toContain('[storage-only] kernel/core/package.json better-sqlite3');
  expect(result.stderr).toContain('[package-alias] kernel/services/package.json');
  expect(result.stderr).toContain('[undeclared] kernel/services/src/index.ts:1 @core');
});

test('sandbox assembly accepts contract ports without linking a kernel or a platform provider', async () => {
  const result = await check({
    'protocols/src/index.ts': 'export type Id = string;',
    'sandbox/contracts/src/index.ts': "export type { Id } from '../../../protocols/src/index.js';",
    'sandbox/core/src/index.ts': "import type { Id } from '../../contracts/src/index.js';",
    'sandbox/sdk/src/index.ts': "import '../../core/src/index.js';",
    'sandbox/providers/src/index.ts': "import 'node:fs'; import '../../contracts/src/index.js';",
    'sandbox/providers/src/journal.ts': "import 'node:sqlite';",
    'testing/src/index.ts':
      "import '../../sandbox/providers/src/index.js'; import '../../sandbox/sdk/src/index.js';",
  });
  expect(result.status, result.stderr).toBe(0);
});

test('sandbox boundaries also apply to type imports, providers, pure services and mock dependencies', async () => {
  const result = await check({
    'kernel/core/src/index.ts': "export * from '../../../sandbox/sdk/src/index.js';",
    'kernel/composition/src/index.ts': "import '../../../sandbox/providers/src/index.js';",
    'infrastructure/execution/src/index.ts': "import '../../../sandbox/core/src/index.js';",
    'sandbox/sdk/src/index.ts': "import '../../providers/src/index.js';",
    'sandbox/contracts/src/index.ts': "import type { Service } from '../../../kernel/core/src/index.js';",
    'sandbox/policy/src/index.ts': "import 'node:fs'; import '../../providers/src/index.js';",
    'sandbox/network/src/index.ts': "import '../../credentials/src/index.js'; void fetch('');",
    'sandbox/providers/src/other.ts': "import 'node:sqlite';",
    'sandbox/providers/src/journal.ts': "import 'sqlite3';",
    'sandbox/recovery/src/index.ts': "import 'node:sqlite';",
    'sandbox/credentials/src/index.ts': 'export {};',
    'sandbox/core/src/index.ts': "import '../../../testing/src/index.js';",
    'sandbox/providers/src/index.ts':
      "import type { Privileged } from '../../../kernel/composition/src/index.js';",
    'testing/src/index.ts': 'export {};',
  });
  expect(result.status).toBe(1);
  for (const diagnostic of [
    'core -> sb-sdk',
    'composition -> sb-providers',
    'execution -> sb-core',
    'sb-sdk -> sb-providers',
    'sb-contracts -> core',
    'sb-policy -> sb-providers',
    'sb-network -> sb-credentials',
    'sb-core -> testing',
    'sb-providers -> composition',
    '[platform] sandbox/policy/src/index.ts:1 node:fs',
    '[platform-global] sandbox/network/src/index.ts:1 fetch',
    '[storage-only] sandbox/providers/src/other.ts:1 node:sqlite',
    '[storage-only] sandbox/providers/src/journal.ts:1 sqlite3',
    '[storage-only] sandbox/recovery/src/index.ts:1 node:sqlite',
  ])
    expect(result.stderr).toContain(diagnostic);
});

test('N16 only trusted consumers can use the exact public isolation entry points', async () => {
  const tree = {
    'protocols/src/isolation-v2.ts': 'export {};',
    'sandbox/recovery/src/settlement.ts': 'export {};',
    'kernel/composition/src/isolated.ts': 'export {};',
    'sandbox/sdk/src/index.ts': 'export {};',
    'infrastructure/execution/src/index.ts':
      "import '@omnioperator/protocols/isolation-v2';import '@omnioperator/sb-recovery/settlement';import '../../../sandbox/sdk/src/index.js';",
    'tests/integration/real.ts': "import '@omnioperator/composition/isolated';",
  };
  const valid = await check(tree);
  expect(valid.status, valid.stderr).toBe(0);
  const invalid = await check({
    ...tree,
    'kernel/core/src/index.ts': "import '@omnioperator/protocols/isolation-v2';",
    'testing/src/index.ts': "import '@omnioperator/composition/isolated';",
    'sandbox/sdk/src/index.ts': "import '@omnioperator/sb-recovery/settlement';",
    'infrastructure/execution/src/raw.ts': "import '../../../protocols/src/isolation-v2.js';",
  });
  expect(invalid.status).toBe(1);
  for (const path of [
    'sandbox/sdk/src/index.ts',
    'kernel/core/src/index.ts',
    'testing/src/index.ts',
    'infrastructure/execution/src/raw.ts',
  ])
    expect(invalid.stderr).toContain('[private] ' + path);
});

test('N18 runtime isolates the model, storage and bound client adapters', async () => {
  const good = {
    'runtime/contracts/src/index.ts': 'export {};',
    'runtime/loop/src/index.ts': "import '../../contracts/src/index.js';",
    'runtime/persistence/src/sqlite.ts': "import 'node:sqlite';",
    'kernel/sdk/src/index.ts': 'export {};',
    'runtime/adapters/src/index.ts': "import '../../../kernel/sdk/src/index.js';",
  };
  const allow = await check(good);
  expect(allow.status, allow.stderr).toBe(0);
  const deny = await check({
    ...good,
    'runtime/loop/src/raw.ts': "import '../../../kernel/sdk/src/index.js';import 'node:net';fetch('');",
    'runtime/persistence/src/other.ts': "import 'node:sqlite';",
    'kernel/core/src/index.ts': "import '../../../runtime/contracts/src/index.js';",
    'sandbox/sdk/src/index.ts': "import '../../../runtime/loop/src/index.js';",
    'runtime/sdk/src/index.ts': "import '../../persistence/src/sqlite.js';",
  });
  expect(deny.status).toBe(1);
  for (const pattern of [
    'rt-loop -> sdk',
    '[platform]',
    '[platform-global]',
    '[storage-only]',
    'core -> rt-contracts',
    'sb-sdk -> rt-loop',
    '[private] runtime/sdk/',
  ])
    expect(deny.stderr).toContain(pattern);
});

test('N35 separates protocols, pure decision logic, domains, and trusted control ports', async () => {
  const base = {
    'owa/contracts/src/index.ts': 'export {};',
    'owa/core/src/index.ts': "import '../../contracts/src/index.js'",
    'arcs/contracts/src/index.ts': 'export {};',
    'arcs/core/src/index.ts': "import '../../contracts/src/index.js'",
    'infrastructure/project-store/src/sqlite.ts': "import 'node:sqlite'",
  };
  expect((await check(base)).status).toBe(0);
  const bad = await check({
    ...base,
    'runtime/core/src/index.ts': "import '../../../owa/contracts/src/index.js'",
    'owa/core/src/index.ts': "import 'node:fs';Date.now()",
    'arcs/core/src/index.ts': "import '../../../owa/core/src/index.js'",
    'domains/contract-governance/src/index.ts': "import 'node:sqlite'",
    'owa/sdk/src/index.ts':
      "export * from '../../composition/src/index.js';export * from '../../composition/src/control-v1.js'",
    'owa/composition/src/control-v1.ts': 'export {};',
    'owa/composition/src/index.ts': 'export {};',
  });
  for (const failure of [
    'rt-core -> ow-contracts',
    'arcs-core -> owa-core',
    'owa-sdk -> owa-composition',
    'owa/composition/src/control-v1.ts',
    '[platform-global]',
    '[storage-only]',
  ])
    expect(bad.stderr).toContain(failure);
});

test('engineering protocol boundaries allow contracts but exclude host and reverse dependencies', async () => {
  const sources = {
    'models/contracts/src/index.ts': 'export const contract = 1;',
    'models/core/src/index.ts': "export {contract} from '../../contracts/src/index.js';",
  };
  const ok = await check({
    ...sources,
    'coding/contracts/src/index.ts': 'export {};',
    'coding/core/src/index.ts': "import '../../contracts/src/index.js'",
  });
  expect(ok.status, ok.stderr).toBe(0);
  const failed = await check({
    ...sources,
    'coding/intelligence/src/index.ts': "import 'node:fs'",
    'domains/git-agent/src/index.ts': "import '../../../infrastructure/project-store/src/index.js'",
    'infrastructure/project-store/src/index.ts': 'export {};',
    'coding/core/src/index.ts': "import 'node:fs'; fetch('/');",
    'runtime/model/src/index.ts': "import '../../../models/core/src/index.js';",
  });
  expect(failed.status).toBe(1);
  expect(failed.stderr).toContain('rt-model -> md-core');
  expect(failed.stderr).toContain('[platform] coding/core');
  expect(failed.stderr).toContain('[platform-global] coding/core');
  expect(failed.stderr).toContain('[platform] coding/intelligence');
  expect(failed.stderr).toContain('git-governance -> project-store');
});
test('P15 V3 sealing, execution and K16 entries stay restricted', async () => {
  const tree = {
    'protocols/src/isolation-v3.ts': 'export {};',
    'sandbox/providers/src/lease-v1.ts': 'export {};',
    'infrastructure/execution/src/lease-v1.ts': "import '@omnioperator/sb-providers/lease-v1';",
    'infrastructure/execution/src/development-v1.ts': "import '@omnioperator/protocols/isolation-v3';",
    'kernel/composition/src/development-v1.ts':
      "import '@omnioperator/execution/development-v1';import '@omnioperator/execution/lease-v1';",
    'tests/real.ts': "import '@omnioperator/composition/development-v1';",
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...tree,
    'kernel/core/src/index.ts':
      "import '@omnioperator/protocols/isolation-v3';import '@omnioperator/execution/lease-v1';import '@omnioperator/sb-providers/lease-v1';",
  });
  expect(bad.stderr).toContain('[private] kernel/core');
});
test('only the trusted engineering assembly can prepare a container qualification', async () => {
  const adapter = "import '@omnioperator/execution/qualification-v1';";
  const host = "import '@omnioperator/composition/qualification-v1';";
  const workspace = "import '@omnioperator/engineering-host/workspace-v1';";
  const tree = {
    'coding/host/src/workspace-v1.ts': 'export {};',
    'infrastructure/execution/src/qualification-v1.ts': 'export {};',
    'kernel/composition/src/qualification-v1.ts': adapter,
    'product/composition/src/engineering-runtime.ts': host + workspace,
    'tests/real.ts': host + adapter,
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...tree,
    'kernel/composition/src/index.ts': adapter,
    'product/composition/src/main.ts': host,
    'product/composition/src/engineering.ts': host + workspace,
    'product/composition/src/engineering-isolation.ts': workspace,
    'coding/host/src/index.ts': host,
  });
  expect(bad.stderr.match(/\[private\] product\/composition\/src\/engineering\.ts:/g)).toHaveLength(2);
  for (const file of [
    'kernel/composition/src/index',
    'product/composition/src/main',
    'product/composition/src/engineering.ts',
    'product/composition/src/engineering-isolation.ts',
    'coding/host/src/index',
  ])
    expect(bad.stderr).toContain('[private] ' + file);
});

test('only runtime configuration and execution consume the host tool policy', async () => {
  const use = "import '@omnioperator/rt-contracts/tool-policy-v1';";
  const tree = {
    'runtime/contracts/src/tool-policy-v1.ts': 'export {};',
    'runtime/core/src/index.ts': use,
    'runtime/loop/src/index.ts': use,
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({ ...tree, 'runtime/providers/src/index.ts': use });
  expect(bad.stderr).toContain('[private] runtime/providers');
});

test('only trusted project and adapter assembly can bind worker limits or open Main', async () => {
  const project = "import '@omnioperator/owa-adapters/dispatch-v1';";
  const adapter = "import '@omnioperator/rt-composition/dispatch-v1';";
  const tree = {
    'runtime/composition/src/dispatch-v1.ts': 'export {};',
    'owa/adapters/src/dispatch-v1.ts': 'export {};',
    'owa/adapters/src/index.ts': adapter,
    'owa/composition/src/index.ts': project,
    'owa/composition/src/reporting.ts': project,
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...tree,
    'owa/adapters/src/facts-v1.ts': adapter,
    'owa/composition/src/intervention.ts': project,
    'product/composition/src/main.ts': project,
  });
  for (const dir of ['owa/adapters', 'owa/composition', 'product/composition'])
    expect(bad.stderr).toContain('[private] ' + dir);
});

test('only the provider and run loop share the pre-stream rejection category', async () => {
  const use = "import '@omnioperator/rt-contracts/rejection-v1';";
  const tree = {
    'runtime/contracts/src/rejection-v1.ts': 'export {};',
    'runtime/providers/src/failures.ts': use,
    'runtime/loop/src/attempt.ts': use,
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...tree,
    'runtime/sdk/src/index.ts': use,
    'runtime/gateway/src/index.ts': use,
    'product/composition/src/team-tasks.ts': use,
  });
  for (const dir of ['runtime/sdk', 'runtime/gateway', 'product/composition'])
    expect(bad.stderr).toContain('[private] ' + dir);
});

test('only assembly, the run loop and the trusted turn projection handle metered argument rejection', async () => {
  const use = "import '@omnioperator/rt-contracts/call-limit-v1';";
  const tree = {
    'runtime/contracts/src/call-limit-v1.ts': 'export {};',
    'runtime/model/src/index.ts': use,
    'runtime/loop/src/attempt.ts': use,
    'runtime/gateway/src/turn-v1.ts': use,
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...tree,
    'runtime/providers/src/index.ts': use,
    'runtime/sdk/src/index.ts': use,
    'runtime/gateway/src/index.ts': use,
    'product/composition/src/team-tasks.ts': use,
  });
  expect(bad.stderr).toContain('[private] runtime/providers');
  expect(bad.stderr).toContain('[private] runtime/sdk');
  expect(bad.stderr).toContain('[private] runtime/gateway');
  expect(bad.stderr).toContain('[private] product/composition');
});
test('only RT09 and the gateway observation entry share argument projections', async () => {
  const use = "import '@omnioperator/rt-contracts/observation-v1';";
  const tree = {
    'runtime/contracts/src/observation-v1.ts': 'export {};',
    'runtime/context/src/index.ts': use,
    'runtime/gateway/src/observation-v1.ts': use,
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...tree,
    'runtime/providers/src/index.ts': use,
    'runtime/gateway/src/index.ts': use,
  });
  expect(bad.stderr).toContain('[private] runtime/providers');
  expect(bad.stderr).toContain('[private] runtime/gateway');
});

test('only Worker details, prompt assembly and private provider replay handle compact model arguments', async () => {
  const use = "import '@omnioperator/rt-gateway/observation-v1';";
  const tree = {
    'runtime/gateway/src/observation-v1.ts': 'export {};',
    'product/composition/src/worker-steps.ts': use,
    'product/composition/src/model-context.ts': use,
    'runtime/providers/src/replay.ts': use,
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...tree,
    'product/composition/src/main.ts': use,
    'runtime/providers/src/index.ts': use,
  });
  expect(bad.stderr).toContain('[private] product/composition');
  expect(bad.stderr).toContain('[private] runtime/providers');
});
test('only the product engineering assembly binds isolated candidate snapshots', async () => {
  const use = "import '@omnioperator/engineering-host/snapshot-v1';";
  const tree = {
    'coding/host/src/snapshot-v1.ts': 'export {};',
    'product/composition/src/engineering.ts': use,
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({ ...tree, 'product/composition/src/main.ts': use });
  expect(bad.stderr).toContain('[private] product/composition');
});
test('only execution, adapters and tools propagate tool diagnostic codes', async () => {
  const use = "import '@omnioperator/rt-contracts/tool-fault-v1';";
  const tree = {
    'runtime/contracts/src/tool-fault-v1.ts': 'export {};',
    'runtime/tools/src/index.ts': use,
    'runtime/adapters/src/index.ts': use,
    'runtime/loop/src/index.ts': use,
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({ ...tree, 'runtime/providers/src/index.ts': use });
  expect(bad.stderr).toContain('[private] runtime/providers');
});

test('coding V2 materialization is limited to trusted consumers', async () => {
  const tree = {
    'runtime/tools/src/projection-v2.ts': 'export {};',
    'runtime/tools/src/projection-v3.ts': 'export {};',
    'runtime/loop/src/index.ts': "import '@omnioperator/rt-tools/projection-v3';",
    'runtime/adapters/src/coding-v2.ts': "import '@omnioperator/rt-tools/projection-v2';",
    'coding/host/src/index.ts': "import '@omnioperator/rt-adapters/coding-v2';",
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...tree,
    'runtime/recovery/src/index.ts': "import '@omnioperator/rt-tools/projection-v2';",
    'runtime/adapters/src/index.ts': "import '@omnioperator/rt-tools/projection-v3';",
  });
  expect(bad.stderr).toContain('[private] runtime/recovery');
  expect(bad.stderr).toContain('[private] runtime/adapters');
});

test('exclusive Workbench ports remain unavailable to models and domain agents', async () => {
  const refs = ['bridge', 'task-tools', 'services', 'repository'];
  const use = refs.map((k) => "import '@omnioperator/engineering-host/" + k + "-v1';").join('');
  const tree = {
    ...Object.fromEntries(refs.map((k) => ['coding/host/src/' + k + '-v1.ts', 'export {};'])),
    'coding/pack/src/workbench-v1.ts': use,
    'tests/assembly.ts': "import '@omnioperator/coding-pack/workbench-v1';",
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...tree,
    'domains/git-agent/src/index.ts': use,
    'runtime/model/src/index.ts': "import '@omnioperator/coding-pack/workbench-v1';",
  });
  expect(bad.stderr).toContain('[private] domains/git-agent');
  expect(bad.stderr).toContain('[private] runtime/model');
});
test('private candidate reopening is scoped to the pack assembly', async () => {
  const tree = {
    'coding/host/src/inputs-v1.ts': 'export {};',
    'coding/host/src/mirror-v1.ts': 'export {};',
    'coding/host/src/workspace-v1.ts': 'export {};',
    'coding/pack/src/index.ts':
      "import '@omnioperator/engineering-host/workspace-v1';import '@omnioperator/engineering-host/inputs-v1';import '@omnioperator/engineering-host/mirror-v1';",
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...tree,
    'domains/git-agent/src/index.ts':
      "import '@omnioperator/engineering-host/workspace-v1';import '@omnioperator/engineering-host/inputs-v1';import '@omnioperator/engineering-host/mirror-v1';",
  });
  expect(bad.stderr).toContain('[private] domains/git-agent');
});

test('reference facts and pure proposal ports are scoped to the trusted assembly', async () => {
  const snippets = {
    'coding/host/src/references-v1.ts': 'export {};',
    'domains/git-agent/src/merge-v1.ts': 'export {};',
    'domains/test-agent/src/catalog-v1.ts': 'export {};',
    'coding/pack/src/governance-v1.ts':
      "import '@omnioperator/engineering-host/references-v1';import '@omnioperator/git-governance/merge-v1';import '@omnioperator/test-governance/catalog-v1';",
    'coding/pack/src/context-v1.ts': 'export {};',
  };
  const good = await check(snippets);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...snippets,
    'domains/git-agent/src/index.ts':
      "import '@omnioperator/engineering-host/references-v1';import '@omnioperator/coding-pack/context-v1';",
  });
  expect(bad.stderr).toContain('[private] domains/git-agent');
});

test('product clients cannot acquire a host or private kernel, lower layers cannot load a client', async () => {
  const files = {
    'product/contracts/src/index.ts': 'export {}',
    'product/core/src/index.ts': "import '../../contracts/src/index.js'",
    'interfaces/sdk/src/index.ts': "import '../../../product/core/src/index.js'",
    'product/composition/src/index.ts': 'export {}',
    'extensions/core/src/index.ts': 'export {}',
    'owa/composition/src/control-v1.ts': 'export {}',
    'product/composition/src/mcp.ts': "import '@omnioperator/ex-core';",
    'protocols/src/isolation-v4.ts': 'export {}',
    'product/composition/src/verification.ts':
      "import {type ExecutionRef, bindingOf} from '@omnioperator/protocols/isolation-v4';",
    'coding/pack/src/workbench-v1.ts': 'export {}',
    'coding/pack/src/governance-v1.ts': 'export {}',
    'product/composition/src/engineering.ts':
      "import '@omnioperator/owa-composition/control-v1';import '@omnioperator/protocols/isolation-v4';import '@omnioperator/coding-pack/workbench-v1';import '@omnioperator/coding-pack/governance-v1';",
    'product/composition/src/engineering-plan.ts':
      "import {type ExecutionRef,bindingOf,describeContent,manifestDigest} from '@omnioperator/protocols/isolation-v4';import {discoverSuites} from '@omnioperator/coding-pack/governance-v1';",
    'arcs/sdk/src/index.ts': 'export {}',
    'product/composition/src/collaboration.ts': "import '@omnioperator/arcs-sdk';",
    'product/contracts/src/collaboration.ts': 'export {}',
    'interfaces/sdk/src/collaboration-v1.ts': "import '@omnioperator/pd-contracts/collaboration-v1';",
    'interfaces/cli/src/arcs.ts': "import '@omnioperator/product-sdk/collaboration-v1';",
    'product/contracts/src/operator.ts': 'export {}',
    'interfaces/sdk/src/operator-v1.ts': "import '@omnioperator/pd-contracts/operator-v1';",
    'interfaces/cli/src/owner.ts': "import '@omnioperator/product-sdk/operator-v1';",
  };
  const good = await check(files);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...files,
    'product/composition/src/control-leak.ts': "import '@omnioperator/owa-composition/control-v1';",
    'product/composition/src/leak.ts': "import '@omnioperator/ex-core';",
    'interfaces/cli/src/leak.ts': "import '@omnioperator/ex-core';",
    'product/composition/src/untrusted.ts': "import '@omnioperator/protocols/isolation-v4';",
    'product/composition/src/verification.ts':
      "import {openContent as bindingOf} from '@omnioperator/protocols/isolation-v4';",
    'product/core/src/clock.ts': "import 'node:fs'; Date.now()",
    'interfaces/sdk/src/escape.ts': "import '../../../product/composition/src/index.js';import 'node:sqlite'",
    'interfaces/api/src/unsafe-contract.ts': "import '@omnioperator/pd-contracts/operator-v1';",
    'interfaces/api/src/collaboration.ts': "import '@omnioperator/product-sdk/collaboration-v1';",
    'product/composition/src/raw-arcs.ts': "import '@omnioperator/arcs-sdk';",
    'interfaces/api/src/operator.ts': "import '@omnioperator/product-sdk/operator-v1';",
    'product/composition/src/extension.ts': "import '@omnioperator/coding-pack/workbench-v1';",
    'product/composition/src/engineering-plan-leak.ts':
      "import {openContent} from '@omnioperator/protocols/isolation-v4';import {proposeIntegration} from '@omnioperator/coding-pack/governance-v1';",
    'owa/core/src/back.ts': "import '../../../interfaces/sdk/src/index.js'",
  });
  expect(bad.status).toBe(1);
  for (const marker of [
    'interfaces/api/src/collaboration.ts',
    'product/composition/src/raw-arcs.ts',
    'product-sdk -> product-host',
    'owa-core -> product-sdk',
    '[storage-only] interfaces/sdk',
    '[platform] product/core',
    '[platform-global] product/core',
    '[private] product/composition/src/untrusted',
    '[private] product/composition/src/verification',
    '[private] product/composition/src/control-leak',
    '[private] product/composition/src/leak',
    'omnicode -> ex-core',
    '[private] interfaces/api/src/operator',
    '[private] interfaces/api/src/unsafe-contract',
    '[private] product/composition/src/extension',
  ])
    expect(bad.stderr).toContain(marker);

  const planNamespace = await check({
    ...files,
    'product/composition/src/engineering-plan.ts':
      "import * as isolation from '@omnioperator/protocols/isolation-v4'; import {discoverSuites} from '@omnioperator/coding-pack/governance-v1'; export {isolation};",
  });
  expect(planNamespace.status).toBe(1);
  expect(planNamespace.stderr).toContain('product/composition/src/engineering-plan.ts');

  const planDefault = await check({
    ...files,
    'product/composition/src/engineering-plan.ts':
      "import isolation from '@omnioperator/protocols/isolation-v4'; export {isolation};",
  });
  expect(planDefault.status).toBe(1);
  expect(planDefault.stderr).toContain('product/composition/src/engineering-plan.ts');

  const validatorWorkspace = await check({
    ...files,
    'coding/host/src/workspace-v1.ts': 'export {}',
    'product/composition/src/engineering-validator.ts':
      "import '@omnioperator/engineering-host/workspace-v1';",
  });
  expect(validatorWorkspace.status).toBe(1);
  expect(validatorWorkspace.stderr).toContain('product/composition/src/engineering-validator.ts');
});

test('the browser accepts UI imports and rejects platform and privileged SDK entry points', async () => {
  const allowed = await check({
    'node_modules/react-dom/package.json': JSON.stringify({
      name: 'react-dom',
      types: './index.d.ts',
      exports: './index.d.ts',
    }),
    'node_modules/react-dom/index.d.ts': 'export declare function createPortal(): void;',
    'interfaces/web/src/demo.ts':
      "import {createPortal as portal} from 'react-dom'; export { icon } from './icons.js'",
    'interfaces/web/src/icons.ts': 'export const icon=1;',
    'interfaces/workbench-ui/src/demo.ts': "import {createPortal} from 'react-dom';",
  });
  expect(allowed.status, allowed.stderr).toBe(0);
  const denied = await check({
    'node_modules/react-dom/package.json': JSON.stringify({
      name: 'react-dom',
      types: './index.d.ts',
      exports: './index.d.ts',
    }),
    'node_modules/react-dom/index.d.ts': 'export declare function createPortal(): void;',
    'interfaces/workbench-ui/src/demo.ts': "import 'electron'; import 'node:fs';",
    'interfaces/web/src/demo.ts':
      "import 'node:fs'; import '@omnioperator/product-sdk/workbench-v1';import {createPortal,flushSync} from 'react-dom';",
  });
  expect(denied.status).not.toBe(0);
  expect(denied.stderr).toContain('[browser]');
  expect(denied.stderr).toContain('workbench-v1');
  expect(denied.stderr).toContain('[browser] interfaces/workbench-ui/src/demo.ts');
  expect(denied.stderr).toContain('react-dom');
});

test('only the local launcher can use the native directory picker, guest bootstrap or desktop opener', async () => {
  const directory = {
    'services/web/src/directory.ts': "import 'node:child_process'; export function choose(){}",
    'services/web/src/bootstrap.ts': "import 'node:child_process'; export function ensureDefault(){}",
    'services/web/src/desktop.ts': "import 'node:child_process'; export function openWindow(){}",
    'services/web/src/reopen.ts': 'export function requestWindow(){}',
  };
  const allowed = await check({
    ...directory,
    'services/web/src/launcher.ts':
      "import {ensureDefault} from './bootstrap.js';import {choose} from './directory.js';import {openWindow} from './desktop.js';import {requestWindow} from './reopen.js';choose();openWindow();requestWindow()",
  });
  expect(allowed.status, allowed.stderr).toBe(0);
  const refused = await check({
    ...directory,
    'services/web/src/gateway.ts':
      "import './bootstrap.js'; import './directory.js'; import './desktop.js'; import './reopen.js'; import 'child_process'",
  });
  expect(refused.status).not.toBe(0);
  expect(refused.stderr).toContain('[picker]');
  expect(refused.stderr).toContain('directory.js');
  expect(refused.stderr).toContain('desktop.js');
  expect(refused.stderr).toContain('bootstrap.js');
  expect(refused.stderr).toContain('reopen.js');
  expect(refused.stderr).toContain('child_process');
});

test('only the designated product adapters can open native workers and processes', async () => {
  const allowed = await check({
    'product/composition/src/ntfs.ts': "import 'node:worker_threads'",
    'product/composition/src/ntfs-worker.ts': "import 'node:child_process';import 'worker_threads'",
    'product/composition/src/bridge.ts': "import 'child_process'",
    'product/composition/src/repository.ts': "import 'node:child_process'",
  });
  expect(allowed.status, allowed.stderr).toBe(0);
  const bad = await check({
    'product/composition/src/workbench.ts': "import 'worker_threads';import 'node:child_process'",
    'product/composition/src/ntfs.ts': "import 'child_process'",
    'product/composition/src/bridge.ts': "import 'node:worker_threads'",
  });
  expect(bad.status).not.toBe(0);
  for (const file of ['workbench.ts', 'ntfs.ts', 'bridge.ts'])
    expect(bad.stderr).toContain('[product-native] product/composition/src/' + file);
});

test('only the MD transport can classify provider HTTP errors outside RT', async () => {
  const use = "import '@omnioperator/rt-providers/http-v1';";
  const files = {
    'runtime/providers/src/http-v1.ts': 'export {};',
    'models/providers/src/index.ts': use,
  };
  expect((await check(files)).status).toBe(0);
  const bad = await check({
    ...files,
    'models/providers/src/events.ts': use,
    'product/composition/src/main.ts': use,
    'runtime/sdk/src/index.ts': use,
  });
  for (const file of [
    'models/providers/src/events.ts',
    'product/composition/src/main.ts',
    'runtime/sdk/src/index.ts',
  ])
    expect(bad.stderr).toContain('[private] ' + file);
});

test('only the product host can bind providers from the fixed directory', async () => {
  const entry = "import '@omnioperator/rt-providers/catalogue-v1';";
  const files = {
    'runtime/providers/src/catalogue-v1.ts': 'export {};',
    'product/composition/src/main.ts': entry,
  };
  expect((await check(files)).status).toBe(0);
  const blocked = await check({ ...files, 'models/providers/src/index.ts': entry });
  expect(blocked.status).not.toBe(0);
  expect(blocked.stderr + blocked.stdout).toContain('catalogue-v1');
});

test('terminal reads and configures models via the dedicated SDK, HTTP has no model access', async () => {
  const entry = "import '@omnioperator/product-sdk/model-v1';";
  const contract = "import '@omnioperator/pd-contracts/model-v1';";
  const files = {
    'product/contracts/src/model-v1.ts': 'export {};',
    'product/core/src/index.ts': contract,
    'interfaces/sdk/src/model-v1.ts': contract,
    'interfaces/cli/src/index.ts': entry,
  };
  expect((await check(files)).status).toBe(0);
  const denied = await check({ ...files, 'interfaces/api/src/index.ts': entry });
  expect(denied.status).not.toBe(0);
  expect(denied.stderr + denied.stdout).toContain('model-v1');
  for (const path of [
    'interfaces/cli/src/index.ts',
    'interfaces/api/src/index.ts',
    'interfaces/sdk/src/index.ts',
  ]) {
    const bypass = await check({ ...files, [path]: contract });
    expect(bypass.status).not.toBe(0);
    expect(bypass.stderr + bypass.stdout).toContain('product/contracts/src/model-v1.ts');
  }
});

test('workload hosts use the named isolated entry points without exposing them to existing production consumers', async () => {
  const entries = {
    'sandbox/providers/src/workload-v1.ts': 'export {};',
    'sandbox/sdk/src/workload-v1.ts': 'export {};',
  };
  const source = "import '@omnioperator/sb-providers/workload-v1';import '@omnioperator/sb-sdk/workload-v1';";
  const valid = await check({ ...entries, 'tests/sandbox/workload.ts': source });
  expect(valid.status, valid.stderr).toBe(0);
  const rejected = await check({
    ...entries,
    'infrastructure/execution/src/index.ts': source,
    'tests/sandbox/workload.ts': "import '../../sandbox/sdk/src/workload-v1.js';",
  });
  expect(rejected.status).toBe(1);
  for (const path of ['sandbox/providers/src/workload-v1.ts', 'sandbox/sdk/src/workload-v1.ts'])
    expect(rejected.stderr).toContain('[private] infrastructure/execution/src/index.ts:1 -> ' + path);
  expect(rejected.stderr).toContain('[private] tests/sandbox/workload.ts:1');
});

test('only the runtime loop sizes the next decision against the live ledger', async () => {
  const use = "import '@omnioperator/rt-budget/input-v1';";
  const tree = {
    'runtime/budget/src/input-v1.ts': 'export {};',
    'runtime/composition/src/dispatch-v1.ts': use,
    'runtime/loop/src/index.ts': use,
    'tests/runtime/budget.test.ts': use,
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...tree,
    'product/composition/src/runs.ts': use,
    'runtime/composition/src/index.ts': use,
  });
  expect(bad.stderr).toContain('[private] runtime/composition');
  expect(bad.stderr).toContain('[private] product/composition');
});

test('only bound Runtime consumers have access to the diagnostic view', async () => {
  const source = {
    'runtime/contracts/src/facts-v1.ts': 'export {};',
    'runtime/budget/src/plan-v1.ts': 'export {};',
    'product/composition/src/runs.ts': "import '@omnioperator/rt-budget/plan-v1';",
    'runtime/composition/src/facts-v1.ts': "import '@omnioperator/rt-contracts/facts-v1';",
    'owa/adapters/src/index.ts': "import '@omnioperator/rt-composition/facts-v1';",
    'runtime/loop/src/index.ts': "import '@omnioperator/rt-contracts/facts-v1';",
  };
  const good = await check(source);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...source,
    'runtime/providers/src/index.ts': "import '@omnioperator/rt-contracts/facts-v1';",
    'runtime/sdk/src/index.ts': "import '@omnioperator/rt-composition/facts-v1';",
    'runtime/worker/src/index.ts': "import '@omnioperator/rt-budget/plan-v1';",
  });
  expect(bad.stderr).toContain('[private] runtime/providers');
  expect(bad.stderr).toContain('[private] runtime/sdk');
  expect(bad.stderr).toContain('[private] runtime/worker');
});

test('OWA work requirements and bound worker observations stay with their trusted consumers', async () => {
  const source = {
    'owa/adapters/src/facts-v1.ts': 'export {};',
    'owa/composition/src/work-v2.ts': 'export {};',
    'product/composition/src/development-team.ts': "import '@omnioperator/owa-composition/work-v2';",
    'owa/composition/src/work-v1.ts': "import '@omnioperator/owa-adapters/facts-v1';",
    'product/composition/src/engineering.ts': "import '@omnioperator/owa-composition/work-v1';",
  };
  const good = await check(source);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...source,
    'product/composition/src/review.ts': "import '@omnioperator/owa-composition/work-v2';",
    'product/composition/src/board.ts': "import '@omnioperator/owa-composition/work-v1';",
    'product/composition/src/main.ts': "import '@omnioperator/owa-adapters/facts-v1';",
    'owa/sdk/src/leak.ts': "import '@omnioperator/owa-composition/work-v1';",
  });
  for (const file of [
    'product/composition/src/review.ts',
    'product/composition/src/board.ts',
    'product/composition/src/main.ts',
    'owa/sdk/src/leak.ts',
  ])
    expect(bad.stderr).toContain('[private] ' + file);
});

test('engineering projections and snapshot policy are restricted to trusted adapters', async () => {
  const tree = {
    'coding/core/src/refs-v1.ts': 'export {};',
    'coding/host/src/observations-v1.ts': 'export {};',
    'coding/pack/src/project-v1.ts': "import '@omnioperator/engineering-host/observations-v1';",
    'domains/git-agent/src/index.ts': "import '@omnioperator/cp-core/refs-v1';",
    'product/composition/src/engineering.ts': "import '@omnioperator/coding-pack/project-v1';",
    'product/composition/src/repository.ts': "import '@omnioperator/cp-core/refs-v1';",
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...tree,
    'product/composition/src/main.ts': "import '@omnioperator/coding-pack/project-v1';",
    'product/composition/src/board.ts': "import '@omnioperator/cp-core/refs-v1';",
    'domains/test-agent/src/index.ts': "import '@omnioperator/engineering-host/observations-v1';",
  });
  for (const file of [
    'product/composition/src/main.ts',
    'product/composition/src/board.ts',
    'domains/test-agent/src/index.ts',
  ])
    expect(bad.stderr).toContain('[private] ' + file);
});

test('only the run lifecycle can access queued long inputs', async () => {
  const use = "import '@omnioperator/rt-contracts/inputs-v1';";
  const tree = {
    'runtime/contracts/src/inputs-v1.ts': 'export {};',
    'runtime/session/src/index.ts': use,
    'runtime/persistence/src/index.ts': use,
    'runtime/recovery/src/index.ts': use,
    'runtime/loop/src/index.ts': use,
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({ ...tree, 'runtime/providers/src/index.ts': use });
  expect(bad.stderr).toContain('[private] runtime/providers');
});

test('only trusted project and managed runtime assemblies can bind a full turn', async () => {
  const use = "import '@omnioperator/rt-gateway/turn-v1';";
  const tree = {
    'runtime/gateway/src/turn-v1.ts': 'export {};',
    'runtime/composition/src/managed-v1.ts': use,
    'runtime/composition/src/dispatch-v1.ts': use,
    'product/composition/src/engineering.ts': use,
    'product/composition/src/main.ts': use,
    'product/composition/src/team-tasks.ts': use,
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...tree,
    'runtime/providers/src/index.ts': use,
    'product/composition/src/subagent.ts': use,
  });
  expect(bad.stderr).toContain('[private] runtime/providers');
  expect(bad.stderr).toContain('[private] product/composition/src/subagent');
});

test('only product turn admission, execution and storage can use the long scalar decoder', async () => {
  const use = "import '@omnioperator/pd-contracts/turn-v1';";
  const tree = {
    'product/contracts/src/turn-v1.ts': 'export {};',
    'product/core/src/index.ts': use,
    'product/persistence/src/sqlite.ts': use,
    'product/composition/src/runs.ts': use,
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({ ...tree, 'interfaces/sdk/src/index.ts': use });
  expect(bad.stderr).toContain('[private] interfaces/sdk');
});

test('only the runtime loop and bound engineering adapters can use execution windows and dynamic receipts', async () => {
  const windows = "import '@omnioperator/rt-budget/windows-v1';";
  const observation = "import '@omnioperator/engineering-host/observations-v2';";
  const project = "import '@omnioperator/coding-pack/project-v2';";
  const scope = "import '@omnioperator/owa-composition/module-v1';";
  const tree = {
    'runtime/budget/src/windows-v1.ts': 'export {};',
    'runtime/loop/src/index.ts': windows,
    'coding/host/src/observations-v2.ts': 'export {};',
    'coding/pack/src/project-v2.ts': observation,
    'owa/composition/src/module-v1.ts': 'export {};',
    'product/composition/src/engineering.ts': project + scope,
    'tests/architecture/modules.test.ts': windows + observation + project + scope,
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const leaks = {
    'product/composition/src/runs.ts': windows,
    'runtime/composition/src/index.ts': windows,
    'coding/pack/src/index.ts': observation,
    'product/composition/src/development-team.ts': scope,
    'product/composition/src/review.ts': project,
    'owa/sdk/src/index.ts': scope,
  };
  const bad = await check({ ...tree, ...leaks });
  expect(bad.status).toBe(1);
  for (const name of Object.keys(leaks)) expect(bad.stderr).toContain('[private] ' + name);
});

test('only the shared host adapter imports the dedicated protocol and stays platform neutral', async () => {
  const shared = { 'protocols/src/app-host.ts': 'export const version = 1;' };
  const entry = "import {version} from '@omnioperator/protocols/app-host-v1';";
  const good = await check({ ...shared, 'interfaces/workbench-client/src/index.ts': entry });
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...shared,
    'interfaces/web/src/index.ts': entry,
    'interfaces/workbench-client/src/index.ts': "import 'node:fs';",
  });
  expect(bad.stderr).toContain('[platform]');
  expect(bad.stderr).toContain('[browser]');
});

test('desktop processes use the versioned host entry and only the launcher can fork', async () => {
  const base = { 'protocols/src/app-host.ts': 'export const version=1;' };
  const allowed = await check({
    ...base,
    'interfaces/app/src/sidecar.ts':
      "import 'node:child_process'; import '@omnioperator/protocols/app-host-v1';",
  });
  expect(allowed.status, allowed.stderr).toBe(0);
  const denied = await check({
    ...base,
    'interfaces/app/src/preload.cts':
      "import 'node:child_process'; import '@omnioperator/product-sdk/workbench-v1';",
  });
  expect(denied.stderr).toContain('[desktop] interfaces/app/src/preload.cts');
  expect(denied.stderr).toContain('workbench-v1');
});

test('project record bounds are private to OW validation, scheduling and storage', async () => {
  const use = "import '@omnioperator/protocols/record-v1';";
  const tree = {
    'protocols/src/record-v1.ts': 'export {};',
    'infrastructure/project-store/src/sqlite.ts': use,
    'owa/contracts/src/record-v1.ts': use,
    'owa/core/src/graph.ts': "import '@omnioperator/ow-contracts/record-v1';",
    'owa/composition/src/index.ts': "import '@omnioperator/ow-contracts/record-v1';",
    'owa/core/src/scheduler.ts': use,
  };
  const good = await check(tree);
  expect(good.status, good.stderr).toBe(0);
  const bad = await check({
    ...tree,
    'kernel/core/src/index.ts': use,
    'owa/adapters/src/index.ts': use,
    'owa/core/src/main.ts': use,
    'owa/sdk/src/index.ts': "import '@omnioperator/ow-contracts/record-v1';",
    'product/composition/src/main.ts': "import '@omnioperator/ow-contracts/record-v1';",
  });
  for (const file of [
    'kernel/core',
    'owa/adapters',
    'owa/core/src/main.ts',
    'owa/sdk',
    'product/composition',
  ])
    expect(bad.stderr).toContain('[private] ' + file);
});
