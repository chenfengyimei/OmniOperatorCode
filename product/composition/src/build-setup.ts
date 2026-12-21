import { join } from 'node:path';
import type { ProductProject, ProductRun, WorkspaceItem } from '@omnioperator/pd-contracts';
import { pending, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import {
  type BuildDefaults,
  buildDefaults,
  type BuildOptions,
  buildOptions,
  type ModelBinding,
  type WebCommand,
} from '@omnioperator/wb-contracts';
import { declaration, fixedSuite, parseDeclaration, validForModel, validity } from './environment.js';
import { checksum, pins } from './link.js';
import { defaultInstallation, privateWrite, registeredEngine } from './profile.js';
import { readItem } from './workspace.js';

const platform =
  process.platform === 'linux'
    ? 'linux'
    : process.platform === 'darwin' && process.arch === 'arm64'
      ? 'vz'
      : process.platform === 'win32' && process.arch === 'x64'
        ? 'wsl2'
        : 'other';

// Only a host-defined check can be derived from an observed file name.
// Explicit test entries are read-only and cannot be replaced by the Worker.
const testEntry = /(?:^|[/.])(?:check|test|spec)\.[cm]?[jt]s$/i;
const checkable = /\.(?:[cm]?[jt]s|py|c|cc|cpp|cxx|go|rs)$/i;
function checkSuite(file: string, writable: boolean) {
  const target = './' + file;
  function suite(program: string, ...args: string[]) {
    return fixedSuite({ program, args, cwd: '.', shell: false, environmentRefs: [], timeoutMs: 3200 });
  }
  if (/\.[cm]?[jt]s$/i.test(file)) {
    if (testEntry.test(file)) {
      requireThat(!writable, 'DENIED');
      return suite('node', target);
    }
    return suite('node', '--check', target);
  }
  if (/\.py$/i.test(file))
    return suite('python', '-X', 'pycache_prefix=/tmp/cache', '-m', 'py_compile', target);
  if (/\.(?:c|cc|cpp|cxx)$/i.test(file)) return suite('gcc', '-fsyntax-only', target);
  if (/\.rs$/i.test(file)) return suite('rustc', '--emit=metadata', '--out-dir', '/tmp', target);
  if (/\.go$/i.test(file)) return suite('go', 'test', target);
  throw Error('INVALID');
}

export function setupView(db: Journal, p: ProductProject, directory: string) {
  const items = db.get<WorkspaceItem[]>('workspace', 'index');
  const index = items ? db.need<number>('workspace', 'revision') : 0;
  let engine: BuildOptions['engine'] = 'missing';
  let registration: ReturnType<typeof registeredEngine>;
  try {
    registration = registeredEngine(directory);
    if (registration) engine = 'registered';
  } catch {
    engine = 'invalid';
  }
  if (platform === 'other') engine = 'unsupported';
  let source: BuildOptions['source'] = 'none',
    old: ReturnType<typeof declaration> | undefined;
  try {
    old = declaration(directory, p.id);
    // A declaration extended outside the workbench is no longer safe to
    // replace from the simple form, even if the original marker remains.
    const fields = new Set([
      'project',
      'managed',
      'trust',
      'index',
      'engine',
      'bridge',
      'checkFile',
      'image',
      'executableDigest',
      'files',
      'writable',
      'suite',
      'expires',
      'disclose',
      'provider',
      'model',
    ]);
    source =
      old.cfg['managed'] === 'wb-1' && Object.keys(old.cfg).every((field) => fields.has(field))
        ? 'managed'
        : 'external';
  } catch (error) {
    if (!(error instanceof Error && error.message === 'UNAVAILABLE')) source = 'invalid';
  }
  const managed = source === 'managed' ? old : undefined;
  const locate = (name: unknown) => items?.findIndex((row) => row.file === name) ?? -1;
  const files = managed?.files.map(locate).filter((i) => i >= 0) ?? [];
  const writable = managed?.writable.map(locate).filter((i) => i >= 0) ?? [];
  const check = locate(managed?.cfg['checkFile']);
  const busy = db
    .list<ProductRun>('run')
    .some((run) => run.mode === 'build' && (pending(run) || run.state === 'review'));
  const model = db.get<ModelBinding>('settings', 'model');
  const stamp = digest([
    p.id,
    p.revision,
    db.generation,
    index,
    registration?.stamp,
    model,
    old && checksum(old.raw),
  ]);
  return buildOptions({
    stamp,
    index,
    platform,
    engine,
    source,
    files,
    writable,
    check: check < 0 ? null : check,
    busy,
    changed:
      !!managed &&
      (managed.cfg['engine'] !== registration?.stamp ||
        managed.cfg['trust'] !== p.revision ||
        files.length !== managed.files.length ||
        check < 0 ||
        managed.cfg['index'] !== index),
  });
}

export function configureBuild(
  db: Journal,
  p: ProductProject,
  directory: string,
  b: Extract<WebCommand, { action: 'configureBuild' }>,
  verify: () => void,
  automatic = false,
) {
  const view = setupView(db, p, directory);
  requireThat(view.stamp === b.stamp && !view.busy && view.index > 0, 'CONFLICT');
  requireThat(
    view.engine === 'registered' && (view.source === 'none' || view.source === 'managed'),
    'DENIED',
  );
  const model = db.need<ModelBinding>('settings', 'model');
  const engine = registeredEngine(directory);
  requireThat(
    engine &&
      new Set(b.files).size === b.files.length &&
      new Set(b.writable).size === b.writable.length &&
      b.files.includes(b.check) &&
      b.writable.every((i) => b.files.includes(i)),
    'DENIED',
  );
  const bridge = platform === 'linux' ? undefined : pins(engine.path).environment.proof;
  const items = db.need<WorkspaceItem[]>('workspace', 'index');
  const identities = db.need<string[]>('workspace', 'identities');
  const file = (i: number) => {
    const row = items[i];
    requireThat(row && row.size > 0 && row.size < 3600, 'CONFLICT');
    return row.file;
  };
  requireThat(!b.writable.some((i) => testEntry.test(file(i))), 'DENIED');
  const entries = b.files.map((i) => [
    file(i),
    readItem(p.path, items[i] as WorkspaceItem, identities[i]).text,
  ]);
  requireThat(Buffer.byteLength(JSON.stringify(entries)) < 20000, 'BUDGET');
  const checkFile = file(b.check);
  const config = {
    project: p.id,
    managed: 'wb-1',
    trust: p.revision,
    index: view.index,
    engine: engine.stamp,
    bridge,
    checkFile,
    image: engine.image,
    executableDigest: engine.executableDigest,
    files: b.files.map(file),
    writable: b.writable.map(file),
    suite: checkSuite(checkFile, b.writable.includes(b.check)),
    expires: db.now() + { hour: 1, day: 24, week: 168 }[b.duration] * 3600000,
    ...(model.provider === 'local'
      ? {}
      : {
          disclose: model.provider === 'go' ? 'go' : 'remote',
          provider: model.provider,
          model: model.model,
        }),
  };
  const raw = JSON.stringify(config);
  requireThat(Buffer.byteLength(raw) <= 8192, 'BUDGET');
  parseDeclaration(Buffer.from(raw), p.id);
  verify();
  requireThat(setupView(db, p, directory).stamp === b.stamp, 'CONFLICT');
  privateWrite(join(directory, 'environment.json'), raw);
  // A manual edit, including a change made outside the workbench, permanently
  // takes precedence over automatic renewal. Missing evidence fails closed.
  db.atomic(() =>
    db.put(
      'settings',
      'default-build',
      automatic ? { hash: checksum(raw), engine: engine.installation } : null,
    ),
  );
  return { id: p.id, revision: view.index };
}

// Choose one bounded source file, never a test runner, dependency, or project
// command. Prefer an entry point and use only its fixed per-language check.
function entry(items: WorkspaceItem[]) {
  let best = -1,
    score = -1;
  for (const [i, item] of items.entries()) {
    const name = item.file;
    if (
      !item.size ||
      item.size >= 3600 ||
      !checkable.test(name) ||
      testEntry.test(name) ||
      /(?:^|\/)(?:tests?|fixtures?|vendor|build|generated|out)\/|(?:\.d|\.config|_test)\.[^/]+$/i.test(name)
    )
      continue;
    const rank =
      Number(/(?:^|\/)src\//.test(name)) * 4 +
      Number(/(?:^|\/)(?:index|main|app|server|lib)\.[^/]+$/i.test(name)) * 2 +
      Number(!name.includes('/'));
    if (rank > score) {
      score = rank;
      best = i;
    }
  }
  return best;
}

export function defaultsView(
  db: Journal,
  p: ProductProject,
  directory: string,
  ready: () => boolean,
  pendingWrite: boolean,
) {
  const view = setupView(db, p, directory);
  const result = (state: BuildDefaults['state']) => buildDefaults({ stamp: view.stamp, state });
  if (pendingWrite) return result('review');
  if (view.source === 'invalid') return result('invalid');
  if (view.source === 'external') return result('manual');
  if (view.busy) return result('busy');
  if (view.engine === 'invalid' || view.engine === 'unsupported') return result(view.engine);
  const engine = registeredEngine(directory);
  if (!engine || engine.automatic) {
    const setup = defaultInstallation(directory);
    if (setup && setup !== 'ready') return result(setup);
  }
  if (!engine) return result('missing');
  const model = db.get<ModelBinding>('settings', 'model');
  if (view.source === 'managed') {
    const prior = db.get<{ hash: string; engine: string }>('settings', 'default-build');
    const old = declaration(directory, p.id);
    if (
      !prior ||
      prior.hash !== checksum(old.raw) ||
      prior.engine !== engine.installation ||
      old.cfg['trust'] !== p.revision ||
      view.files.length !== old.files.length ||
      view.writable.length !== old.writable.length ||
      view.check === null
    )
      return result('manual');
    if (!model || !ready()) return result('model');
    return result(
      view.changed || validity(old.expires, db.now()) !== 'declared' || !validForModel(old, model)
        ? 'prepare'
        : 'ready',
    );
  }
  if (!model || !ready()) return result('model');
  if (view.index && entry(db.need<WorkspaceItem[]>('workspace', 'index')) < 0) return result('empty');
  return result('prepare');
}

export function prepareDefaults(
  db: Journal,
  p: ProductProject,
  directory: string,
  b: Extract<WebCommand, { action: 'prepareBuild' }>,
  verify: () => void,
  observe: () => BuildDefaults,
  scan: () => void,
) {
  const before = observe();
  requireThat(before.stamp === b.stamp && before.state === 'prepare', 'CONFLICT');
  let view = setupView(db, p, directory);
  requireThat(view.stamp === b.stamp, 'CONFLICT');
  if (!view.index) {
    const engine = registeredEngine(directory)?.stamp;
    const model = digest(db.need<ModelBinding>('settings', 'model'));
    verify();
    scan();
    verify();
    view = setupView(db, p, directory);
    // The first scan must never turn into a renewal of another writer's scope.
    requireThat(view.source === 'none' && view.index > 0, 'CONFLICT');
    const fresh = observe();
    requireThat(
      registeredEngine(directory)?.stamp === engine &&
        digest(db.need<ModelBinding>('settings', 'model')) === model,
      'CONFLICT',
    );
    if (fresh.state === 'empty') return { id: p.id, revision: view.index };
    requireThat(fresh.state === 'prepare' && fresh.stamp === view.stamp, 'CONFLICT');
  }
  const initial = view.source === 'none';
  const check = initial ? entry(db.need<WorkspaceItem[]>('workspace', 'index')) : view.check;
  requireThat(check !== null && check >= 0, 'DENIED');
  return configureBuild(
    db,
    p,
    directory,
    {
      action: 'configureBuild',
      key: b.key,
      stamp: view.stamp,
      files: initial ? [check] : view.files,
      writable: initial ? [check] : view.writable,
      check,
      duration: 'day',
    },
    verify,
    true,
  );
}
