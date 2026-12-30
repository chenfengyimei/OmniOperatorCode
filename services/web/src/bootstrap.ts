// Trusted local launcher only. The browser cannot start an installer or
// supply a command, download URL, executable, destination or archive.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  cpSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { connect } from '@omnioperator/product-sdk';
import {
  compilerFiles,
  nativeFilesMatch,
  nativeKind,
  nativeOwner,
  nativeRegistration,
} from './native-installation.js';
import { ensure } from './security.js';

const run = promisify(execFile);
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const exists = (file: string) => !!lstatSync(file, { throwIfNoEntry: false });
const windows = process.platform === 'win32';
const linux = process.platform === 'linux';

export function defaultGuest(root: string) {
  // Lima's Unix socket paths must be short and contain no spaces.
  return process.platform === 'darwin'
    ? join(realpathSync(homedir()), '.omni-vz-' + hash(root).slice(0, 12))
    : windows
      ? join(root, '.omni-windows-native-v1')
      : join(root, 'guest');
}

function privateText(file: string) {
  if (!exists(file)) return;
  const st = lstatSync(file);
  ensure(
    st.isFile() &&
      st.nlink === 1 &&
      st.size < 8192 &&
      (windows || (st.uid === process.getuid?.() && !(st.mode & 0o077))),
  );
  return readFileSync(file, 'utf8');
}
function publish(file: string, value: unknown) {
  const tmp = file + '.' + randomUUID();
  try {
    writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

async function outsideProjects(root: string, dest: string, activating = false) {
  const client = await connect({ root, start: false });
  try {
    const known = (await client.call('projects.list', {})) as { id: string; path: string }[];
    for (const item of known) {
      for (const d of [relative(item.path, dest), relative(dest, item.path)])
        ensure(d === '..' || d.startsWith('..' + sep) || isAbsolute(d));
      if (activating) {
        const runs = await client.call('runs.list', { project: item.id });
        ensure(
          !runs.some(
            (r) => r.mode === 'build' && ['queued', 'paused', 'running', 'approval'].includes(r.state),
          ),
        );
      }
    }
  } finally {
    client.close();
  }
}

// Only source checkouts run the fixed package builder. Installed distributions
// contain the corresponding guest kit in their manifest.
function launcher() {
  const source = resolve(import.meta.dirname, '../../..');
  const install = resolve(import.meta.dirname, '../../../../..');
  const packaged =
    import.meta.dirname === join(install, 'lib', 'node_modules', '@omnioperator', 'web-gateway', 'dist');
  ensure(packaged || import.meta.dirname === join(source, 'services', 'web', 'dist'));
  const scripts = packaged ? join(install, 'environment') : join(source, 'scripts');
  const rawManifest = packaged ? readFileSync(join(install, 'manifest.json')) : undefined;
  const manifest = rawManifest && JSON.parse(rawManifest.toString('utf8'));
  if (packaged) {
    ensure(manifest.name === 'omnicode' && manifest.platform === process.platform + '-' + process.arch);
    for (const name of [
      'product-environment.mjs',
      'product-pair.mjs',
      ...(process.platform === 'darwin' ? ['product-guest-runtime.mjs'] : []),
      'omnicode-vz.yaml',
      'build-engineering-fixture.sh',
      'product-guest.sh',
    ]) {
      const file = join(scripts, name);
      ensure(
        realpathSync(file) === file && hash(readFileSync(file)) === manifest.files['environment/' + name],
      );
    }
  }
  const env: NodeJS.ProcessEnv = {};
  for (const k of [
    'HOME',
    'USER',
    'LOGNAME',
    'TMPDIR',
    'USERPROFILE',
    'SystemRoot',
    'LOCALAPPDATA',
    'TEMP',
    'TMP',
    'OMNI_LIMA_ARCHIVE',
    'OMNI_WSL_ARCHIVE',
  ]) {
    const value = process.env[k];
    if (value) env[k] = value;
  }
  env['PATH'] = windows ? join(process.env['SystemRoot'] ?? '', 'System32') : '/usr/bin:/bin:/usr/sbin:/sbin';
  const execute = async (script: string, args: string[], extra: NodeJS.ProcessEnv = {}) => {
    const { stdout } = await run(process.execPath, [join(scripts, script), ...args], {
      env: { ...env, ...extra },
      cwd: packaged ? install : source,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout.trim();
  };
  return {
    nativeKit() {
      ensure(windows && process.arch === 'x64');
      const node = packaged ? join(install, 'bin', 'node.exe') : process.execPath;
      ensure(realpathSync(node) === node && lstatSync(node).isFile());
      const executableDigest = hash(readFileSync(node));
      ensure(!packaged || manifest.files['bin/node.exe'] === executableDigest);
      const image = 'sha256:' + hash('omni-windows-appcontainer-v1');
      const fixture = JSON.stringify({ kind: nativeKind, image, executableDigest });
      const marker = (dest: string) =>
        JSON.stringify({ kind: nativeKind, node: join(dest, 'bin', 'node.exe') });
      const compiler = packaged
        ? join(scripts, 'compiler')
        : realpathSync(join(source, 'node_modules', 'typescript'));
      const runtime = { digest: executableDigest, size: lstatSync(node).size };
      const files = compilerFiles(compiler, manifest);
      const stamp = hash(fixture);
      return {
        stamp,
        matches(dest: string, registered: string) {
          return (
            registered === stamp &&
            nativeFilesMatch(dest, runtime, files) &&
            privateText(join(dest, 'fixture.json')) === fixture &&
            privateText(join(dest, 'native.json')) === marker(dest)
          );
        },
        install(dest: string) {
          // Install only into a new private directory. Never replace a file
          // inside an old runtime or adopt an occupied location.
          ensure(!exists(dest));
          const stage = mkdtempSync(dest + '.install-');
          try {
            const bin = join(stage, 'bin');
            mkdirSync(bin, { mode: 0o700 });
            copyFileSync(node, join(bin, 'node.exe'));
            cpSync(compiler, join(stage, 'compiler'), { recursive: true, force: false, errorOnExist: true });
            ensure(nativeFilesMatch(stage, runtime, files));
            writeFileSync(join(stage, 'fixture.json'), fixture, { flag: 'wx', mode: 0o600, flush: true });
            writeFileSync(join(stage, 'native.json'), marker(dest), { flag: 'wx', mode: 0o600, flush: true });
            ensure(!exists(dest));
            renameSync(stage, dest);
          } finally {
            rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
          }
        },
      };
    },
    async install(dest: string) {
      let archive: string, sha: string;
      if (packaged) {
        archive = join(scripts, 'linux.tar.gz');
        sha = manifest.files['environment/linux.tar.gz'];
      } else {
        const platform = windows ? 'linux-x64' : 'linux-arm64';
        const node = process.env['OMNI_GUEST_NODE'];
        const result = JSON.parse(
          await execute('product-package.mjs', [], {
            OMNI_PRODUCT_PLATFORM: platform,
            ...(node ? { OMNI_PRODUCT_NODE: node } : {}),
          }),
        );
        archive = result.archive;
        sha = result.sha;
      }
      ensure(isAbsolute(archive) && /^[a-f0-9]{64}$/.test(sha));
      await execute('product-environment.mjs', ['install', dest, archive, sha]);
    },
    async resume(dest: string, current: string, next: string) {
      // Only launcher-managed VZ installations reach this path. Installed
      // apps use the sealed Linux kit, with no repository or external Node.
      const sync = process.platform === 'darwin' && process.arch === 'arm64';
      const options = !sync
        ? []
        : packaged
          ? ['--sync-installed', hash(rawManifest ?? '')]
          : ['--sync-runtime'];
      const node = process.env['OMNI_GUEST_NODE'];
      const result = JSON.parse(
        await execute(
          'product-pair.mjs',
          [dest, next, '--resume', current, ...options],
          sync && !packaged && node ? { OMNI_GUEST_NODE: node } : {},
        ),
      );
      return result.changedBoot || result.updated ? next : current;
    },
  };
}

type Registration = { path: string; manifest: string; bridge?: string; kind?: string };
// The only writable Windows target is a launcher-owned, verified kit.
// A stale or occupied directory is preserved and never executed.
export function windowsEngine(root: string, register: (path: string) => Registration) {
  ensure(windows && process.arch === 'x64', 'UNAVAILABLE');
  const base = defaultGuest(root);
  const kit = launcher().nativeKit();
  const prior = privateText(join(root, 'build-engine.json'));
  const saved =
    prior && JSON.parse(prior).kind === nativeKind && JSON.parse(prior).automatic
      ? prior
      : privateText(join(root, 'build-windows.json'));
  const initial = saved ? nativeOwner(base, saved) : undefined;
  const current = saved ? JSON.parse(saved) : undefined;
  const reuse = !!current && kit.matches(current.path, current.manifest);
  const path: string = reuse ? current.path : exists(base) || initial ? base + '.' + randomUUID() : base;
  return {
    path,
    read() {
      if (!reuse) kit.install(path);
      ensure(kit.matches(path, kit.stamp), 'CONFLICT');
      const selected = register(path);
      ensure(selected.path === path && selected.manifest === kit.stamp);
      return JSON.stringify(nativeRegistration(selected, initial));
    },
  };
}

// The caller holds the launcher lock and rechecks the native dialog, open
// projects and gateway grant. A stale dialog must never win over a repair.
export function engineChange(root: string) {
  const file = join(root, 'build-engine.json');
  const previous = privateText(file);
  return (read: () => string, target?: 'windows' | 'wsl2') => {
    ensure(privateText(file) === previous, 'CONFLICT');
    const raw = read();
    ensure(privateText(file) === previous, 'CONFLICT');
    const selected = JSON.parse(raw);
    if (target) {
      ensure(
        windows &&
          process.arch === 'x64' &&
          (target === 'windows'
            ? selected.kind === nativeKind && selected.automatic
            : selected.bridge && !selected.kind),
      );
    }
    if (windows && previous !== raw) {
      const prior = previous ? JSON.parse(previous) : undefined;
      if (prior?.kind === nativeKind && prior.automatic) {
        nativeOwner(defaultGuest(root), previous as string);
        publish(join(root, 'build-windows.json'), prior);
      }
      // Only a user-confirmed switch can move an existing automatic scope.
      // Both ends must match, even if publication is interrupted.
      publish(
        join(root, 'build-transition.json'),
        target && previous
          ? {
              from: hash(previous),
              installation: prior.automatic ?? hash(previous),
              to: hash(raw),
            }
          : {},
      );
    }
    if (target === 'windows') {
      nativeOwner(defaultGuest(root), raw);
      publish(join(root, 'build-default.json'), { path: selected.path, state: 'ready', at: Date.now() });
    }
    if (raw !== previous) publish(file, selected);
  };
}

export async function ensureDefault(
  root: string,
  register: (path: string) => Registration,
  output: (message: string) => void,
) {
  if (process.env['CI']) return;
  const base = defaultGuest(root);
  let dest = base;
  const engine = join(root, 'build-engine.json');
  const record = join(root, 'build-default.json');
  const previous = privateText(engine);
  const existing = previous ? JSON.parse(previous) : undefined;
  // A user selection is authoritative, even when it is offline.
  if (previous !== undefined && !existing?.automatic) return;
  if (
    !linux &&
    !(windows && process.arch === 'x64') &&
    !(process.platform === 'darwin' && process.arch === 'arm64')
  )
    return;
  const state = (state: string) => publish(record, { path: dest, state, at: Date.now() });
  if (process.env['OMNICODE_AUTO_BUILD'] === '0') {
    if (!previous && !exists(dest)) state('disabled');
    return;
  }
  let initial: ReturnType<typeof nativeOwner> | undefined;
  if (windows) {
    // An interrupted installation or unrelated directory has no registration
    // to authenticate it. Never execute its contents or remove it. Only reuse
    // an alternate path issued by this launcher under the same private root.
    if (previous && existing?.kind === nativeKind) {
      try {
        initial = nativeOwner(base, previous);
      } catch {
        state('failed');
        return;
      }
      dest = existing.path;
    } else if (exists(dest)) dest += '.' + randomUUID();
  }
  if (!previous && exists(dest) && !linux && !windows) {
    state('review');
    output('检测到未完成登记的专用环境，已保留原目录，请在设置中核查。');
    return;
  }
  // Never adopt the user's Docker daemon.
  if (linux && !exists(dest)) {
    if (exists(record)) state('failed');
    return;
  }
  state(previous ? 'checking' : 'installing');
  try {
    await outsideProjects(root, dest);
    let path = dest;
    let nativeStamp: string | undefined;
    if (windows) {
      if (!previous) output('首次启动正在准备 Windows 原生隔离环境，可继续使用工作台。');
      else if (!initial) output('正在把旧版 Windows 环境迁移到原生隔离环境，可继续使用工作台。');
      const kit = launcher().nativeKit();
      nativeStamp = kit.stamp;
      if (initial && !kit.matches(dest, existing.manifest)) {
        dest = base + '.' + randomUUID();
        state('checking');
        await outsideProjects(root, dest, true);
        if (privateText(engine) !== previous) return;
        output('正在从随包文件修复 Windows 原生环境，原目录已保留。');
      }
      if (!initial || dest !== existing.path) kit.install(dest);
      path = dest;
    } else if (previous) {
      if (!linux) {
        const base = hash(JSON.stringify(register(dest)));
        ensure(existing.automatic === base);
        ensure(JSON.stringify({ ...register(existing.path), automatic: base }) === previous);
        path = await launcher().resume(dest, existing.path, join(root, 'pair-' + randomUUID()));
      }
    } else if (!linux) {
      output('首次启动正在后台安装专用构建环境，可继续使用工作台。');
      await launcher().install(dest);
    }
    await outsideProjects(root, dest, !!previous && path !== existing.path);
    const selected = register(path);
    if (windows) ensure(selected.path === path && selected.manifest === nativeStamp);
    const registration = windows
      ? nativeRegistration(selected, initial)
      : {
          ...selected,
          automatic: hash(JSON.stringify(path === dest ? selected : register(dest))),
        };
    if (initial && path === existing.path) ensure(JSON.stringify(registration) === previous);
    // A custom registration may have won while the installer was running.
    if (privateText(engine) !== previous) return;
    if (JSON.stringify(registration) !== previous) publish(engine, registration);
    state('ready');
    output('已就绪 · 专用构建环境');
  } catch {
    if (privateText(engine) === previous) state(!previous && exists(dest) ? 'review' : 'failed');
    output('专用构建环境未就绪。请在设置中查看状态，已保留现有配置。');
  }
}
