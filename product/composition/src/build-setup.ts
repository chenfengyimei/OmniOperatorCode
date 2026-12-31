import { join } from 'node:path';
import type { ProductProject, WorkspaceItem } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import {
  type BuildDefaults,
  type BuildOptions,
  buildDefaults,
  buildOptions,
  type ModelBinding,
  type WebCommand,
} from '@omnioperator/wb-contracts';
import {
  candidateBytes,
  checkable,
  checkSuite,
  fitsCandidate,
  hasComponents,
  maxBuildFileBytes,
  starterProject,
  testEntry,
} from './build-files.js';
import { buildIsBusy } from './build-recovery.js';
import { plainName } from './build-target.js';
import { hasCommandInputs } from './command-inputs.js';
import {
  declaration,
  type DefaultBuild,
  environmentLimit,
  managedDeclaration,
  manualTerminal,
  matchesIndex,
  parseDeclaration,
  validForModel,
  validity,
} from './environment.js';
import { checksum, pins } from './link.js';
import { confirmedTransition, defaultInstallation, privateWrite, registeredEngine } from './profile.js';
import { readSource } from './workspace.js';
import { scriptEngine } from './script-check.js';

const platform =
  process.platform === 'linux'
    ? 'linux'
    : process.platform === 'darwin' && process.arch === 'arm64'
      ? 'vz'
      : process.platform === 'win32' && process.arch === 'x64'
        ? 'windows'
        : 'other';

export function setupView(db: Journal, p: ProductProject, directory: string, includeTerminal = false) {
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
  const selectedPlatform =
    process.platform === 'win32'
      ? registration?.kind === 'windows-powershell-v1'
        ? 'windows'
        : registration
          ? 'wsl2'
          : platform
      : platform;
  let source: BuildOptions['source'] = 'none',
    old: ReturnType<typeof declaration> | undefined;
  try {
    old = declaration(directory, p.id);
    source = managedDeclaration(old.cfg) ? 'managed' : 'external';
  } catch (error) {
    if (!(error instanceof Error && error.message === 'UNAVAILABLE')) source = 'invalid';
  }
  const managed = source === 'managed' ? old : undefined;
  const positions = new Map(items?.map((row, i) => [row.file, i]));
  const locate = (name: unknown) => (typeof name === 'string' ? (positions.get(name) ?? -1) : -1);
  const files = managed?.starter ? [] : (managed?.files.map(locate).filter((i) => i >= 0) ?? []);
  const writable = managed?.starter ? [] : (managed?.writable.map(locate).filter((i) => i >= 0) ?? []);
  const check = locate(managed?.cfg['checkFile']);
  const busy = buildIsBusy(db);
  const model = db.get<ModelBinding>('settings', 'model');
  const stamp = digest([
    p.id,
    p.revision,
    db.generation,
    index,
    registration?.stamp,
    model,
    old && checksum(old.raw),
    db.get<DefaultBuild>('settings', 'manual-terminal') ?? null,
  ]);
  return buildOptions({
    stamp,
    index,
    platform: selectedPlatform,
    ...(includeTerminal && {
      terminal: !!(
        managed &&
        registration &&
        managed.cfg['trust'] === p.revision &&
        managed.cfg['engine'] === registration.stamp &&
        manualTerminal(db, managed.raw, registration.stamp)
      ),
    }),
    engine,
    source,
    duration: managed?.duration ?? 'day',
    files,
    writable,
    check: check < 0 ? null : check,
    busy,
    changed:
      !!managed &&
      (managed.cfg['engine'] !== registration?.stamp ||
        managed.cfg['trust'] !== p.revision ||
        (!managed.starter && (files.length !== managed.files.length || check < 0)) ||
        !matchesIndex(managed, index, db.get('workspace', 'delivered-config'))),
  });
}

type Configuration = Extract<WebCommand, { action: 'configureBuild' }>;
type Ownership = 'manual' | 'default' | 'starter';
export function configureBuild(
  db: Journal,
  p: ProductProject,
  directory: string,
  b: Configuration,
  verify: () => void,
  owner: Ownership = 'manual',
) {
  const view = setupView(db, p, directory);
  requireThat(view.stamp === b.stamp && !view.busy && view.index > 0, 'CONFLICT');
  requireThat(
    view.engine === 'registered' && (view.source === 'none' || view.source === 'managed'),
    'DENIED',
  );
  const selected = new Set(b.files);
  requireThat(
    selected.size === b.files.length &&
      new Set(b.writable).size === b.writable.length &&
      b.files.includes(b.check) &&
      b.writable.every((i) => selected.has(i)),
    'DENIED',
  );
  const items = db.need<WorkspaceItem[]>('workspace', 'index');
  const identities = db.need<string[]>('workspace', 'identities');
  const file = (i: number) => {
    const row = items[i];
    requireThat(row && row.size > 0 && row.size <= maxBuildFileBytes, 'CONFLICT');
    return row.file;
  };
  requireThat(!b.writable.some((i) => testEntry.test(file(i))), 'DENIED');
  let remaining: number = candidateBytes;
  const entries = b.files.map((i) => {
    const name = file(i);
    const item = items[i] as WorkspaceItem;
    remaining -= item.size;
    requireThat(remaining >= 0, 'BUDGET');
    return [name, readSource(p.path, item, identities[i]).text];
  });
  requireThat(fitsCandidate(entries), 'BUDGET');
  const checkFile = file(b.check);
  const files = b.files.map(file);
  requireThat(
    [checkFile, ...b.writable.map(file)].every((name) => scriptSupported(name, view.platform)),
    'UNAVAILABLE',
  );
  return saveScope(
    db,
    p,
    directory,
    view,
    verify,
    owner,
    b.duration,
    {
      checkFile,
      files,
      writable: b.writable.map(file),
      suite: checkSuite(checkFile, b.writable.includes(b.check), undefined, hasComponents(files)),
    },
    b.terminal,
  );
}

function saveScope(
  db: Journal,
  p: ProductProject,
  directory: string,
  view: BuildOptions,
  verify: () => void,
  owner: Ownership,
  duration: Configuration['duration'],
  scope:
    | { starter: 'single-v1' }
    | { checkFile: string; files: string[]; writable: string[]; suite: ReturnType<typeof checkSuite> },
  terminal = false,
) {
  const model = db.need<ModelBinding>('settings', 'model');
  const engine = registeredEngine(directory);
  requireThat(engine && view.engine === 'registered' && !view.busy && view.index > 0, 'DENIED');
  const bridge =
    platform === 'linux' || engine.kind === 'windows-powershell-v1'
      ? undefined
      : pins(engine.path).environment.proof;
  const config = {
    project: p.id,
    managed: 'wb-1',
    trust: p.revision,
    index: view.index,
    engine: engine.stamp,
    bridge,
    image: engine.image,
    executableDigest: engine.executableDigest,
    ...scope,
    duration,
    // For hourTask this is the deadline to approve new work. The extra
    // execution window is bound to that original instant, never to a retry.
    expires: db.now() + { hour: 1, hourTask: 1, day: 24, week: 168 }[duration] * 3600000,
    ...(model.provider === 'local'
      ? {}
      : {
          disclose: model.provider === 'go' ? 'go' : 'remote',
          provider: model.provider,
          model: model.model,
        }),
  };
  const raw = JSON.stringify(config);
  requireThat(Buffer.byteLength(raw) <= environmentLimit, 'BUDGET');
  parseDeclaration(Buffer.from(raw), p.id);
  verify();
  requireThat(setupView(db, p, directory).stamp === view.stamp, 'CONFLICT');
  privateWrite(join(directory, 'environment.json'), raw);
  // A manual edit, including a change made outside the workbench, permanently
  // takes precedence over automatic renewal. Missing evidence fails closed.
  db.atomic(() => {
    db.put(
      'settings',
      'manual-terminal',
      owner === 'manual' && terminal ? { hash: checksum(raw), engine: engine.stamp } : null,
    );
    db.put(
      'settings',
      'default-build',
      owner === 'manual'
        ? null
        : {
            hash: checksum(raw),
            engine: engine.installation,
            ...(owner === 'starter' && { fromStarter: true }),
          },
    );
  });
  return { id: p.id, revision: view.index };
}

function scriptSupported(file: string, platform: BuildOptions['platform']) {
  const engine = scriptEngine(file);
  return (
    !engine ||
    (platform !== 'other' && engine === (platform === 'windows' ? 'windows-powershell' : 'linux-bash'))
  );
}
// Prefer a source entry over a launcher. Only its fixed check may run.
function entry(items: WorkspaceItem[], platform: BuildOptions['platform']) {
  let best = -1,
    score = -1;
  for (const [i, item] of items.entries()) {
    const name = item.file;
    if (
      !item.size ||
      item.size > maxBuildFileBytes ||
      !checkable.test(name) ||
      !scriptSupported(name, platform) ||
      (/\.txt$/i.test(name) && (!plainName(name) || /^(?:readme|licen[cs]e)\./i.test(name))) ||
      testEntry.test(name) ||
      /(?:^|\/)(?:tests?|fixtures?|vendor|build|generated|out)\/|(?:\.d|\.config|_test)\.[^/]+$/i.test(name)
    )
      continue;
    const rank =
      (scriptEngine(name) ? 0 : /\.txt$/i.test(name) ? 8 : 16) +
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

// Preserve the preferred editable source. If only project tools exist,
// bind an empty selection and choose the command inputs at approval time.
function initialSelection(items: WorkspaceItem[], platform: BuildOptions['platform']) {
  if (starterProject(items)) return 'starter';
  const file = entry(items, platform);
  return file >= 0 ? file : hasCommandInputs(items) ? 'starter' : 'empty';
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
  if (view.engine === 'unsupported') return result('unsupported');
  if (view.engine === 'invalid') {
    // While the launcher is replacing a damaged automatic installation the
    // previous binding is intentionally still visible. Keep observing, but
    // never authorize work on that registration, even if setup says ready.
    const setup = defaultInstallation(directory);
    return result(setup === 'checking' || setup === 'installing' ? setup : 'invalid');
  }
  const engine = registeredEngine(directory);
  if (!engine || engine.automatic) {
    const setup = defaultInstallation(directory);
    if (setup && setup !== 'ready') return result(setup);
  }
  if (!engine) return result('missing');
  const model = db.get<ModelBinding>('settings', 'model');
  const items = db.get<WorkspaceItem[]>('workspace', 'index');
  if (view.source === 'managed') {
    const prior = db.get<DefaultBuild>('settings', 'default-build');
    const old = declaration(directory, p.id);
    if (
      !prior ||
      prior.hash !== checksum(old.raw) ||
      (prior.engine !== engine.installation &&
        !confirmedTransition(directory, prior.engine, old.cfg['engine'], engine.stamp)) ||
      old.cfg['trust'] !== p.revision ||
      (!old.starter &&
        !(prior.fromStarter && items && starterProject(items)) &&
        (view.files.length !== old.files.length ||
          view.writable.length !== old.writable.length ||
          view.check === null))
    )
      return result('manual');
    if (!model || !ready()) return result('model');
    if (old.starter && items && initialSelection(items, view.platform) === 'empty') return result('empty');
    return result(
      view.changed || validity(old.expires, db.now()) !== 'declared' || !validForModel(old, model)
        ? 'prepare'
        : 'ready',
    );
  }
  if (!model || !ready()) return result('model');
  if (items && initialSelection(items, view.platform) === 'empty') return result('empty');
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
  const items = db.need<WorkspaceItem[]>('workspace', 'index');
  const starter = view.source === 'managed' && declaration(directory, p.id).starter;
  const initial = view.source === 'none' || starter;
  const fromStarter = starter || !!db.get<DefaultBuild>('settings', 'default-build')?.fromStarter;
  const check = initial
    ? initialSelection(items, view.platform)
    : starterProject(items)
      ? 'starter'
      : view.check;
  if (check === 'starter') {
    requireThat(initial || fromStarter, 'DENIED');
    return saveScope(db, p, directory, view, verify, 'starter', 'day', { starter: 'single-v1' });
  }
  requireThat(typeof check === 'number' && check >= 0, 'DENIED');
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
    fromStarter ? 'starter' : 'default',
  );
}
