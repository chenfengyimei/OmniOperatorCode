import { join } from 'node:path';
import type { ProductProject, ProductRun, WorkspaceItem } from '@omnioperator/pd-contracts';
import { pending, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import {
  type BuildOptions,
  buildOptions,
  type ModelBinding,
  type WebCommand,
} from '@omnioperator/wb-contracts';
import { declaration, fixedSuite, parseDeclaration } from './environment.js';
import { checksum, pins } from './link.js';
import { privateWrite, registeredEngine } from './profile.js';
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
  return { id: p.id, revision: view.index };
}
