/** Check source imports and package dependencies against the N00/N05 table. Run from the repo root. */
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

const root = realpathSync(process.cwd());
const local = (file: string) => relative(root, file).split(sep).join('/');
const read = (file: string) => readFileSync(file, 'utf8');
const failures = new Set<string>();
const graph = new Map<string, Set<string>>();

type Layer = { name: string; path: string; allowed: Set<string> };
const layers: Layer[] = [];
for (const line of read('docs/architecture/DEPENDENCIES.md').split(/\r?\n/)) {
  const [, name, path, deps] = line.split('|').map((field) => field.trim());
  if (!name || !/^[a-z][a-z-]*$/.test(name) || !path?.endsWith('/') || !deps) continue;
  layers.push({ name, path, allowed: new Set(deps === '—' ? [] : deps.split(/,\s*/)) });
}
if (layers.length === 0) throw new Error('Missing architecture table');
const owner = (file: string) => layers.find((layer) => local(file).startsWith(layer.path));
const pure = new Set(['core', 'services', 'contracts', 'protocols', 'sdk']);
for (const { name } of layers) {
  if (/^(?:owa-|arcs-|ow-|ar-)|-governance$/.test(name) && name !== 'owa-composition') pure.add(name);
  if (/^(md|ex|cp)-(core|contracts)$/.test(name) || /^ex-market-(core|contracts|sdk)$/.test(name))
    pure.add(name);
  if (name.startsWith('rt-') && !['rt-providers', 'rt-persistence', 'rt-composition'].includes(name))
    pure.add(name);
  if (name.startsWith('sb-') && name !== 'sb-providers') pure.add(name);
}
pure.add('cp-intelligence');
pure.add('coding-pack');
pure.add('pd-contracts');
pure.add('wb-contracts');
pure.add('workbench-client');
pure.add('product-core');
pure.add('product-delivery');
const platformGlobals = new Set([
  'process',
  'console',
  'Date',
  'performance',
  'fetch',
  'setTimeout',
  'setInterval',
  'setImmediate',
  'require',
  'global',
  'globalThis',
  'crypto',
  'WebSocket',
]);

function checkEdge(from: Layer, to: Layer, location: string) {
  if (
    from.name === 'web-gateway' &&
    to.name === 'product-store' &&
    location.includes('/src/') &&
    !location.startsWith('services/web/src/launcher.ts:')
  )
    failures.add('[private] ' + location);
  if (
    from.name === 'product-host' &&
    to.name === 'arcs-sdk' &&
    location.includes('/src/') &&
    location.split(':')[0] !== 'product/composition/src/collaboration.ts'
  )
    failures.add(`[private] ${location} arcs-sdk`);
  if (
    from.name === 'product-host' &&
    to.name === 'ex-core' &&
    location.includes('/src/') &&
    !location.startsWith('product/composition/src/mcp.ts:') &&
    location !== 'product/composition/src/mcp.ts'
  )
    failures.add(`[private] ${location} ex-core`);
  if (from !== to && !from.allowed.has(to.name)) {
    failures.add(`[layer] ${location} ${from.name} -> ${to.name}`);
  }
}

function checkLibrary(layer: Layer, spec: string, location: string) {
  if (/^(?:node:sqlite|sqlite3?|better-sqlite3|@libsql\/client)(?:\/|$)/.test(spec)) {
    const isolatedJournal =
      layer.name === 'sb-providers' &&
      spec === 'node:sqlite' &&
      /^sandbox\/providers\/src\/journal\.ts:\d+$/.test(location);
    const runtimeStore =
      layer.name === 'rt-persistence' &&
      spec === 'node:sqlite' &&
      /^runtime\/persistence\/src\/sqlite\.ts:\d+$/.test(location);
    const projectStore =
      layer.name === 'project-store' &&
      spec === 'node:sqlite' &&
      /^infrastructure\/project-store\/src\/sqlite\.ts:\d+$/.test(location);
    const productStore =
      layer.name === 'product-store' &&
      spec === 'node:sqlite' &&
      /^product\/persistence\/src\/sqlite\.ts:\d+$/.test(location);
    if (
      !productStore &&
      !projectStore &&
      !runtimeStore &&
      !isolatedJournal &&
      !['storage', 'tests'].includes(layer.name)
    )
      failures.add(`[storage-only] ${location} ${spec}`);
  } else if (pure.has(layer.name) && isBuiltin(spec)) {
    failures.add(`[platform] ${location} ${spec}`);
  }
}

const sections = ['dependencies', 'peerDependencies', 'optionalDependencies', 'devDependencies'] as const;
type Manifest = { name: string } & Partial<Record<(typeof sections)[number], Record<string, string>>>;
const manifests = new Map<Layer, Manifest>();
const packages = new Map<string, Layer>();
const ignored = new Set(['.git', 'node_modules', 'dist', 'coverage', '.pnpm-store', '.vitest']);
// These are repository-local reference or audit areas. Only the exact root paths
// are excluded. A production component may still contain a directory named
// `temp`, `xuexi`, or `research` and must remain part of the architecture scan.
const ignoredRootDirectories = new Set(['xuexi', 'temp', 'docs/research']);
const isIgnoredRootDirectory = (file: string) => ignoredRootDirectories.has(local(file));
const isReferenceOnlyPath = (file: string) =>
  ['xuexi/', 'temp/', 'docs/research/'].some((prefix) => local(file).startsWith(prefix));
function collect(dir: string) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = resolve(dir, entry.name);
    if (ignored.has(entry.name) || ['scripts', 'vitest.config.ts', 'package.json'].includes(local(file)))
      continue;
    if (entry.isDirectory() && isIgnoredRootDirectory(file)) continue;
    if (entry.isSymbolicLink()) {
      failures.add(`[symlink] ${local(file)}`);
    } else if (entry.isDirectory()) {
      collect(file);
    } else if (entry.name === 'package.json' || /\.[cm]?[jt]sx?$/i.test(entry.name)) {
      const layer = owner(file);
      if (!layer) failures.add(`[unclassified] ${local(file)}`);
      else if (entry.name === 'package.json') {
        const manifest: Manifest = JSON.parse(read(file));
        if (local(file) !== `${layer.path}package.json` || !manifest.name || packages.has(manifest.name)) {
          failures.add(`[package] ${local(file)}`);
        }
        packages.set(manifest.name, layer);
        manifests.set(layer, manifest);
      } else graph.set(file, new Set());
    }
  }
}

collect(root);
for (const [from, manifest] of manifests) {
  const location = `${from.path}package.json`;
  for (const section of sections) {
    for (const [dep, range] of Object.entries(manifest[section] ?? {})) {
      const target = packages.get(dep);
      checkLibrary(from, dep, location);
      if (target) {
        checkEdge(from, target, location);
        if (target === from || range !== 'workspace:*') failures.add(`[workspace] ${location} ${dep}`);
      } else if (dep.startsWith('@omnioperator/') || /^(?:file|link|workspace|npm):/.test(range)) {
        failures.add(`[package-alias] ${location} ${dep} ${range}`);
      }
    }
  }
}

const configs = new Map<string, ts.CompilerOptions>();
function compilerOptions(file: string) {
  const path = ts.findConfigFile(dirname(file), ts.sys.fileExists);
  if (!path) throw new Error(`No tsconfig for ${local(file)}`);
  const cached = configs.get(path);
  if (cached) return cached;
  const config = ts.getParsedCommandLineOfConfigFile(
    path,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new Error(String(diagnostic.messageText));
      },
    },
  );
  if (!config || config.errors.length) throw new Error(`Invalid config: ${path}`);
  configs.set(path, config.options);
  return config.options;
}

function inspect(file: string, layer: Layer, edges: Set<string>) {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
  const options = compilerOptions(file);
  const at = (offset: number) => `${local(file)}:${source.getLineAndCharacterOfPosition(offset).line + 1}`;
  function onlyBinding(node: ts.Node) {
    if (!ts.isImportDeclaration(node) || node.importClause?.name) return false;
    const bindings = node.importClause?.namedBindings;
    return (
      bindings &&
      ts.isNamedImports(bindings) &&
      bindings.elements.length > 0 &&
      bindings.elements.every((entry) => {
        const name = (entry.propertyName ?? entry.name).text;
        return (
          name === 'bindingOf' ||
          (name === 'ExecutionRef' && (entry.isTypeOnly || node.importClause?.isTypeOnly))
        );
      })
    );
  }
  function onlyPlanIsolation(node: ts.Node) {
    if (!ts.isImportDeclaration(node) || node.importClause?.name) return false;
    const bindings = node.importClause?.namedBindings;
    return (
      bindings &&
      ts.isNamedImports(bindings) &&
      bindings.elements.length > 0 &&
      bindings.elements.every((entry) => {
        const name = (entry.propertyName ?? entry.name).text;
        return (
          name === 'bindingOf' ||
          name === 'describeContent' ||
          name === 'manifestDigest' ||
          (name === 'ExecutionRef' && (entry.isTypeOnly || node.importClause?.isTypeOnly))
        );
      })
    );
  }
  function onlyPlanGovernance(node: ts.Node) {
    if (!ts.isImportDeclaration(node) || node.importClause?.name) return false;
    const bindings = node.importClause?.namedBindings;
    const named = bindings && ts.isNamedImports(bindings) ? bindings : undefined;
    const entry = named?.elements[0];
    return (
      named &&
      named.elements.length === 1 &&
      entry &&
      (entry.propertyName ?? entry.name).text === 'discoverSuites'
    );
  }
  function portalImport(node: ts.Node) {
    if (!ts.isImportDeclaration(node) || node.importClause?.name) return false;
    const bindings = node.importClause?.namedBindings;
    return (
      !!bindings &&
      ts.isNamedImports(bindings) &&
      bindings.elements.length === 1 &&
      bindings.elements.every((entry) => (entry.propertyName ?? entry.name).text === 'createPortal')
    );
  }
  function connect(spec: string, offset: number, node: ts.Node) {
    const location = at(offset);
    checkLibrary(layer, spec, location);
    if (
      layer.name === 'app-shell' &&
      ((/^(node:)?child_process$/.test(spec) && local(file) !== 'interfaces/app/src/sidecar.ts') ||
        (spec.startsWith('@omnioperator/') && spec !== '@omnioperator/protocols/app-host-v1'))
    )
      failures.add('[desktop] ' + location + ' ' + spec);
    if (
      ['web-ui', 'workbench-ui'].includes(layer.name) &&
      !(layer.name === 'web-ui' && spec === '@omnioperator/workbench-ui') &&
      !spec.startsWith('.') &&
      !(spec === 'react-dom' && portalImport(node)) &&
      !['react', 'react-dom/client', '@omnioperator/wb-contracts', '@omnioperator/workbench-client'].includes(
        spec,
      )
    )
      failures.add('[browser] ' + location + ' ' + spec);
    if (
      layer.name === 'web-gateway' &&
      /^(?:node:)?child_process$/.test(spec) &&
      ![
        'services/web/src/bootstrap.ts',
        'services/web/src/directory.ts',
        'services/web/src/desktop.ts',
      ].includes(local(file))
    )
      failures.add('[picker] ' + location + ' ' + spec);
    if (layer.name === 'product-host') {
      const api = spec.replace(/^node:/, '');
      const allowed =
        api === 'child_process'
          ? ['bridge', 'repository', 'ntfs-worker']
          : api === 'worker_threads'
            ? ['ntfs', 'ntfs-worker']
            : undefined;
      if (allowed && !allowed.some((name) => local(file) === 'product/composition/src/' + name + '.ts'))
        failures.add('[product-native] ' + location + ' ' + spec);
    }
    if (isBuiltin(spec)) return;
    const result = ts.resolveModuleName(
      spec,
      file,
      options,
      ts.sys,
      undefined,
      undefined,
      ts.ModuleKind.ESNext,
    );
    const resolved = result.resolvedModule;
    if (!resolved) {
      failures.add(`[unresolved] ${location} ${spec}`);
      return;
    }
    const target = realpathSync(resolved.resolvedFileName);
    if (isReferenceOnlyPath(target)) {
      failures.add(`[reference-only] ${location} -> ${local(target)}`);
      return;
    }
    if (resolved.isExternalLibraryImport && target.includes(`${sep}node_modules${sep}`)) return;
    const to = owner(target);
    // JSON data belongs to its source layer. Never follow a private JSON import across layers.
    if (to === layer && target.endsWith('.json') && local(target).startsWith(`${layer.path}src/`)) return;
    if (!to || !graph.has(target)) {
      failures.add(`[unclassified] ${location} -> ${local(target)}`);
      return;
    }
    if (
      [
        'services/web/src/bootstrap.ts',
        'services/web/src/directory.ts',
        'services/web/src/desktop.ts',
        'services/web/src/reopen.ts',
      ].includes(local(target)) &&
      local(file) !== 'services/web/src/launcher.ts'
    )
      failures.add('[picker] ' + location + ' ' + spec);
    edges.add(target);
    checkEdge(layer, to, location);
    if (layer === to) return;
    const isolatedPort =
      (spec === '@omnioperator/product-sdk/model-v1' &&
        local(target) === 'interfaces/sdk/src/model-v1.ts' &&
        ['omnicode', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/product-sdk/workbench-v1' &&
        local(target) === 'interfaces/sdk/src/workbench-v1.ts' &&
        ['web-gateway', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/cp-core/refs-v1' &&
        local(target) === 'coding/core/src/refs-v1.ts' &&
        (['git-governance', 'engineering-host', 'tests'].includes(layer.name) ||
          local(file) === 'product/composition/src/repository.ts')) ||
      (spec === '@omnioperator/engineering-host/observations-v2' &&
        local(target) === 'coding/host/src/observations-v2.ts' &&
        (layer.name === 'tests' || local(file) === 'coding/pack/src/project-v2.ts')) ||
      (spec === '@omnioperator/engineering-host/observations-v1' &&
        local(target) === 'coding/host/src/observations-v1.ts' &&
        ['coding-pack', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/coding-pack/project-v2' &&
        local(target) === 'coding/pack/src/project-v2.ts' &&
        (layer.name === 'tests' || local(file) === 'product/composition/src/engineering.ts')) ||
      (spec === '@omnioperator/coding-pack/project-v1' &&
        local(target) === 'coding/pack/src/project-v1.ts' &&
        (layer.name === 'tests' || local(file) === 'product/composition/src/engineering.ts')) ||
      (spec === '@omnioperator/engineering-host/task-tools-v1' &&
        local(target) === 'coding/host/src/task-tools-v1.ts' &&
        ['coding-pack', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/engineering-host/bridge-v1' &&
        local(target) === 'coding/host/src/bridge-v1.ts' &&
        ['coding-pack', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/engineering-host/repository-v1' &&
        local(target) === 'coding/host/src/repository-v1.ts' &&
        ['coding-pack', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/engineering-host/services-v1' &&
        local(target) === 'coding/host/src/services-v1.ts' &&
        ['coding-pack', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/coding-pack/workbench-v1' &&
        local(target) === 'coding/pack/src/workbench-v1.ts' &&
        (layer.name === 'tests' || local(file) === 'product/composition/src/engineering.ts')) ||
      ((spec === '@omnioperator/sb-sdk/workload-v1' || spec === '@omnioperator/sb-providers/workload-v1') &&
        local(target) ===
          (spec === '@omnioperator/sb-sdk/workload-v1'
            ? 'sandbox/sdk/src/workload-v1.ts'
            : 'sandbox/providers/src/workload-v1.ts') &&
        layer.name === 'tests') ||
      (spec === '@omnioperator/sb-providers/lease-v1' &&
        local(target) === 'sandbox/providers/src/lease-v1.ts' &&
        ['execution', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/execution/lease-v1' &&
        local(target) === 'infrastructure/execution/src/lease-v1.ts' &&
        ['composition', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/engineering-host/mirror-v1' &&
        local(target) === 'coding/host/src/mirror-v1.ts' &&
        ['coding-pack', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/engineering-host/references-v1' &&
        local(target) === 'coding/host/src/references-v1.ts' &&
        ['coding-pack', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/coding-pack/governance-v1' &&
        local(target) === 'coding/pack/src/governance-v1.ts' &&
        (layer.name === 'tests' ||
          local(file) === 'product/composition/src/engineering.ts' ||
          (local(file) === 'product/composition/src/engineering-plan.ts' && onlyPlanGovernance(node)))) ||
      (spec === '@omnioperator/coding-pack/context-v1' &&
        local(target) === 'coding/pack/src/context-v1.ts' &&
        layer.name === 'tests') ||
      (spec === '@omnioperator/git-governance/merge-v1' &&
        local(target) === 'domains/git-agent/src/merge-v1.ts' &&
        ['coding-pack', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/test-governance/catalog-v1' &&
        local(target) === 'domains/test-agent/src/catalog-v1.ts' &&
        ['coding-pack', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/engineering-host/inputs-v1' &&
        local(target) === 'coding/host/src/inputs-v1.ts' &&
        ['coding-pack', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/engineering-host/snapshot-v1' &&
        local(target) === 'coding/host/src/snapshot-v1.ts' &&
        (layer.name === 'tests' || local(file) === 'product/composition/src/engineering.ts')) ||
      (spec === '@omnioperator/engineering-host/workspace-v1' &&
        local(target) === 'coding/host/src/workspace-v1.ts' &&
        (['coding-pack', 'tests'].includes(layer.name) ||
          local(file) === 'product/composition/src/engineering-runtime.ts')) ||
      (spec === '@omnioperator/owa-adapters/facts-v1' &&
        local(target) === 'owa/adapters/src/facts-v1.ts' &&
        ['owa-composition', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/owa-adapters/channel-binding' &&
        local(target) === 'owa/adapters/src/channel-binding.ts' &&
        ['owa-composition', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/owa-composition/module-v1' &&
        local(target) === 'owa/composition/src/module-v1.ts' &&
        (layer.name === 'tests' ||
          [
            'product/composition/src/engineering.ts',
            'product/composition/src/engineering-capacity.ts',
          ].includes(local(file)))) ||
      (spec === '@omnioperator/owa-composition/work-v2' &&
        local(target) === 'owa/composition/src/work-v2.ts' &&
        (layer.name === 'tests' || local(file) === 'product/composition/src/development-team.ts')) ||
      (spec === '@omnioperator/owa-composition/work-v1' &&
        local(target) === 'owa/composition/src/work-v1.ts' &&
        (layer.name === 'tests' || local(file) === 'product/composition/src/engineering.ts')) ||
      (spec === '@omnioperator/owa-composition/control-v1' &&
        local(target) === 'owa/composition/src/control-v1.ts' &&
        (layer.name === 'tests' || local(file) === 'product/composition/src/engineering.ts')) ||
      (spec === '@omnioperator/rt-composition/dispatch-v1' &&
        local(target) === 'runtime/composition/src/dispatch-v1.ts' &&
        (layer.name === 'tests' || local(file) === 'owa/adapters/src/index.ts')) ||
      (spec === '@omnioperator/owa-adapters/dispatch-v1' &&
        local(target) === 'owa/adapters/src/dispatch-v1.ts' &&
        (layer.name === 'tests' ||
          ['owa/composition/src/index.ts', 'owa/composition/src/reporting.ts'].includes(local(file)))) ||
      (spec === '@omnioperator/rt-composition/managed-v1' &&
        local(target) === 'runtime/composition/src/managed-v1.ts' &&
        ['owa-adapters', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/rt-gateway/turn-v1' &&
        local(target) === 'runtime/gateway/src/turn-v1.ts' &&
        (layer.name === 'tests' ||
          [
            'runtime/composition/src/managed-v1.ts',
            'runtime/composition/src/dispatch-v1.ts',
            'product/composition/src/main.ts',
            'product/composition/src/engineering.ts',
            'product/composition/src/team-tasks.ts',
          ].includes(local(file)))) ||
      (spec === '@omnioperator/rt-gateway/observation-v1' &&
        local(target) === 'runtime/gateway/src/observation-v1.ts' &&
        (layer.name === 'tests' ||
          [
            'product/composition/src/worker-steps.ts',
            'product/composition/src/model-context.ts',
            'runtime/providers/src/replay.ts',
          ].includes(local(file)))) ||
      (spec === '@omnioperator/rt-providers/catalogue-v1' &&
        local(target) === 'runtime/providers/src/catalogue-v1.ts' &&
        ['product-host', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/rt-providers/http-v1' &&
        local(target) === 'runtime/providers/src/http-v1.ts' &&
        (local(file) === 'models/providers/src/index.ts' || layer.name === 'tests')) ||
      (spec === '@omnioperator/rt-providers/go-v1' &&
        local(target) === 'runtime/providers/src/go-v1.ts' &&
        ['md-providers', 'product-host', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/rt-contracts/observation-v1' &&
        local(target) === 'runtime/contracts/src/observation-v1.ts' &&
        (['rt-context', 'tests'].includes(layer.name) ||
          local(file) === 'runtime/gateway/src/observation-v1.ts')) ||
      (spec === '@omnioperator/rt-contracts/rejection-v1' &&
        local(target) === 'runtime/contracts/src/rejection-v1.ts' &&
        ['rt-providers', 'rt-loop', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/rt-contracts/call-limit-v1' &&
        local(target) === 'runtime/contracts/src/call-limit-v1.ts' &&
        (['rt-model', 'rt-loop', 'tests'].includes(layer.name) ||
          local(file) === 'runtime/gateway/src/turn-v1.ts')) ||
      (spec === '@omnioperator/rt-contracts/inputs-v1' &&
        local(target) === 'runtime/contracts/src/inputs-v1.ts' &&
        ['rt-session', 'rt-loop', 'rt-persistence', 'rt-recovery', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/rt-contracts/tool-fault-v1' &&
        local(target) === 'runtime/contracts/src/tool-fault-v1.ts' &&
        ['rt-adapters', 'rt-tools', 'rt-loop', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/rt-contracts/tool-policy-v1' &&
        local(target) === 'runtime/contracts/src/tool-policy-v1.ts' &&
        ['rt-core', 'rt-loop', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/rt-budget/windows-v1' &&
        local(target) === 'runtime/budget/src/windows-v1.ts' &&
        (layer.name === 'tests' || layer.name === 'rt-loop')) ||
      (spec === '@omnioperator/rt-budget/continuation-v1' &&
        local(target) === 'runtime/budget/src/continuation-v1.ts' &&
        (layer.name === 'tests' || layer.name === 'rt-loop')) ||
      (spec === '@omnioperator/rt-budget/plan-v1' &&
        local(target) === 'runtime/budget/src/plan-v1.ts' &&
        ['rt-loop', 'rt-composition', 'product-host', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/rt-budget/input-v1' &&
        local(target) === 'runtime/budget/src/input-v1.ts' &&
        (['rt-loop', 'tests'].includes(layer.name) ||
          local(file) === 'runtime/composition/src/dispatch-v1.ts')) ||
      (spec === '@omnioperator/rt-contracts/facts-v1' &&
        local(target) === 'runtime/contracts/src/facts-v1.ts' &&
        ['rt-loop', 'rt-tools', 'rt-adapters', 'rt-persistence', 'rt-composition', 'tests'].includes(
          layer.name,
        )) ||
      (spec === '@omnioperator/rt-composition/facts-v1' &&
        local(target) === 'runtime/composition/src/facts-v1.ts' &&
        ['owa-adapters', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/rt-tools/projection-v3' &&
        local(target) === 'runtime/tools/src/projection-v3.ts' &&
        ['rt-loop', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/rt-tools/projection-v2' &&
        local(target) === 'runtime/tools/src/projection-v2.ts' &&
        ['rt-adapters', 'rt-loop', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/rt-adapters/coding-v2' &&
        local(target) === 'runtime/adapters/src/coding-v2.ts' &&
        ['engineering-host', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/pd-contracts/model-v1' &&
        local(target) === 'product/contracts/src/model-v1.ts' &&
        (['product-core', 'tests'].includes(layer.name) ||
          local(file) === 'interfaces/sdk/src/model-v1.ts')) ||
      (spec === '@omnioperator/pd-contracts/turn-v1' &&
        local(target) === 'product/contracts/src/turn-v1.ts' &&
        ['product-core', 'product-host', 'product-store', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/pd-contracts/collaboration-v1' &&
        local(target) === 'product/contracts/src/collaboration.ts' &&
        (['product-core', 'product-host', 'product-daemon', 'product-transport', 'tests'].includes(
          layer.name,
        ) ||
          local(file) === 'interfaces/sdk/src/collaboration-v1.ts')) ||
      (spec === '@omnioperator/product-sdk/collaboration-v1' &&
        local(target) === 'interfaces/sdk/src/collaboration-v1.ts' &&
        ['omnicode', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/pd-contracts/operator-v1' &&
        local(target) === 'product/contracts/src/operator.ts' &&
        (['product-core', 'product-host', 'product-daemon', 'product-transport', 'tests'].includes(
          layer.name,
        ) ||
          local(file) === 'interfaces/sdk/src/operator-v1.ts')) ||
      (spec === '@omnioperator/pd-contracts/webhook-v1' &&
        local(target) === 'product/contracts/src/webhook.ts' &&
        (['product-core', 'product-host', 'product-daemon', 'product-transport', 'tests'].includes(
          layer.name,
        ) ||
          local(file) === 'interfaces/sdk/src/webhook-v1.ts')) ||
      (spec === '@omnioperator/product-core/webhook-v1' &&
        local(target) === 'product/core/src/webhook-v1.ts' &&
        ['product-host', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/product-daemon/webhook-v1' &&
        local(target) === 'services/daemon/src/webhook.ts' &&
        layer.name === 'tests') ||
      (spec === '@omnioperator/product-sdk/operator-v1' &&
        local(target) === 'interfaces/sdk/src/operator-v1.ts' &&
        ['tests', 'omnicode'].includes(layer.name)) ||
      (spec === '@omnioperator/ow-contracts/record-v1' &&
        local(target) === 'owa/contracts/src/record-v1.ts' &&
        ['owa-core', 'owa-composition', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/protocols/record-v1' &&
        local(target) === 'protocols/src/record-v1.ts' &&
        (layer.name === 'tests' ||
          [
            'infrastructure/project-store/src/sqlite.ts',
            'owa/contracts/src/record-v1.ts',
            'owa/core/src/scheduler.ts',
          ].includes(local(file)))) ||
      (spec === '@omnioperator/protocols/isolation-v4' &&
        local(target) === 'protocols/src/isolation-v4.ts' &&
        (layer.name === 'tests' ||
          local(file) === 'product/composition/src/engineering.ts' ||
          (local(file) === 'product/composition/src/engineering-plan.ts' && onlyPlanIsolation(node)) ||
          (local(file) === 'product/composition/src/verification.ts' && onlyBinding(node)))) ||
      (spec === '@omnioperator/protocols/app-host-v1' &&
        local(target) === 'protocols/src/app-host.ts' &&
        ['workbench-client', 'app-shell', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/protocols/isolation-v3' &&
        local(target) === 'protocols/src/isolation-v3.ts' &&
        ['execution', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/execution/qualification-v1' &&
        local(target) === 'infrastructure/execution/src/qualification-v1.ts' &&
        (layer.name === 'tests' || local(file) === 'kernel/composition/src/qualification-v1.ts')) ||
      (spec === '@omnioperator/composition/qualification-v1' &&
        local(target) === 'kernel/composition/src/qualification-v1.ts' &&
        (layer.name === 'tests' || local(file) === 'product/composition/src/engineering-runtime.ts')) ||
      (spec === '@omnioperator/execution/development-v1' &&
        local(target) === 'infrastructure/execution/src/development-v1.ts' &&
        layer.name === 'composition') ||
      (spec === '@omnioperator/composition/development-v1' &&
        local(target) === 'kernel/composition/src/development-v1.ts' &&
        (['engineering-host', 'tests'].includes(layer.name) ||
          local(file) === 'product/composition/src/engineering.ts')) ||
      (spec === '@omnioperator/protocols/isolation-v2' &&
        local(target) === 'protocols/src/isolation-v2.ts' &&
        ['execution', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/sb-recovery/settlement' &&
        local(target) === 'sandbox/recovery/src/settlement.ts' &&
        ['execution', 'tests'].includes(layer.name)) ||
      (spec === '@omnioperator/composition/isolated' &&
        local(target) === 'kernel/composition/src/isolated.ts' &&
        layer.name === 'tests') ||
      (spec === '@omnioperator/composition/coordinated-v1' &&
        local(target) === 'kernel/composition/src/coordinated-v1.ts' &&
        layer.name === 'tests');
    if (!isolatedPort && local(target) !== `${to.path}src/index.ts`) {
      failures.add(`[private] ${location} -> ${local(target)}`);
    }
    const manifest = manifests.get(layer);
    const name = manifests.get(to)?.name;
    if (manifest && name && !sections.some((key) => manifest[key]?.[name] === 'workspace:*')) {
      failures.add(`[undeclared] ${location} ${name}`);
    }
  }

  function visit(node: ts.Node) {
    let spec: ts.Node | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) spec = node.moduleSpecifier;
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) spec = node.argument.literal;
    if (ts.isExternalModuleReference(node)) spec = node.expression;
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      spec = node.arguments[0];
      if (!spec) failures.add(`[dynamic] ${at(node.getStart())}`);
    }
    if (spec) {
      if (ts.isStringLiteralLike(spec)) connect(spec.text, spec.getStart(), node);
      else failures.add(`[dynamic] ${at(spec.getStart())}`);
    }
    if (
      pure.has(layer.name) &&
      ts.isIdentifier(node) &&
      platformGlobals.has(node.text) &&
      !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) &&
      !ts.isPropertySignature(node.parent) &&
      !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)
    ) {
      failures.add(`[platform-global] ${at(node.getStart())} ${node.text}`);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  for (const ref of source.referencedFiles) connect(ref.fileName, ref.pos, source);
  if (pure.has(layer.name) && source.typeReferenceDirectives.length) failures.add(`[ambient] ${local(file)}`);
}
for (const [file, edges] of graph) {
  const layer = owner(file);
  if (layer) inspect(file, layer, edges);
}

const done = new Set<string>();
const stack: string[] = [];
function visitGraph(file: string) {
  if (done.has(file)) return;
  const index = stack.indexOf(file);
  if (index !== -1) {
    failures.add(`[cycle] ${stack.slice(index).concat(file).map(local).join(' -> ')}`);
    return;
  }
  stack.push(file);
  for (const target of graph.get(file) ?? []) visitGraph(target);
  stack.pop();
  done.add(file);
}
for (const file of graph.keys()) visitGraph(file);
if (failures.size) {
  console.error([...failures].sort().join('\n'));
  process.exitCode = 1;
} else
  console.log(`Architecture OK: ${layers.length} layers, ${manifests.size} packages, ${graph.size} files`);
