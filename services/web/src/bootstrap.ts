// Trusted local launcher only. The browser cannot start an installer or
// supply a command, download URL, executable, destination or archive.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  cpSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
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
  const manifest = packaged ? JSON.parse(readFileSync(join(install, 'manifest.json'), 'utf8')) : undefined;
  if (packaged) {
    ensure(manifest.name === 'omnicode' && manifest.platform === process.platform + '-' + process.arch);
    for (const name of [
      'product-environment.mjs',
      'product-pair.mjs',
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
    async installNative(dest: string) {
      ensure(windows && process.arch === 'x64');
      const node = packaged ? join(install, 'bin', 'node.exe') : process.execPath;
      ensure(realpathSync(node) === node && lstatSync(node).isFile());
      mkdirSync(dest, { recursive: true, mode: 0o700 });
      const bin = join(dest, 'bin');
      mkdirSync(bin, { recursive: true, mode: 0o700 });
      copyFileSync(node, join(bin, 'node.exe'));
      const sourceCompiler = packaged
        ? join(scripts, 'compiler')
        : join(source, 'node_modules', 'typescript');
      if (lstatSync(sourceCompiler, { throwIfNoEntry: false })?.isDirectory())
        cpSync(sourceCompiler, join(dest, 'compiler'), { recursive: true, force: false });
      const executableDigest = hash(readFileSync(join(bin, 'node.exe')));
      const image = 'sha256:' + hash('omni-windows-appcontainer-v1');
      const fixture = JSON.stringify({ kind: 'windows-powershell-v1', image, executableDigest });
      writeFileSync(join(dest, 'fixture.json'), fixture, { flag: 'wx', mode: 0o600, flush: true });
      // The native provider does not use a bridge secret. Keep a small,
      // non-secret marker so a partially provisioned directory is diagnosable
      // without ever treating an old WSL installation as this engine.
      writeFileSync(
        join(dest, 'native.json'),
        JSON.stringify({ kind: 'windows-powershell-v1', node: join(bin, 'node.exe') }),
        { flag: 'wx', mode: 0o600, flush: true },
      );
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
      // Only automatic VZ installations in a source checkout synchronize
      // the compiled execution code. Manual registrations never enter here.
      const sync = !packaged && process.platform === 'darwin' && process.arch === 'arm64';
      const node = process.env['OMNI_GUEST_NODE'];
      const result = JSON.parse(
        await execute(
          'product-pair.mjs',
          [dest, next, '--resume', current, ...(sync ? ['--sync-runtime'] : [])],
          sync && node ? { OMNI_GUEST_NODE: node } : {},
        ),
      );
      return result.changedBoot || result.updated ? next : current;
    },
  };
}

type Registration = { path: string; manifest: string; bridge?: string; kind?: string };
export async function ensureDefault(
  root: string,
  register: (path: string) => Registration,
  output: (message: string) => void,
) {
  if (process.env['CI']) return;
  const dest = defaultGuest(root);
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
  if (!previous && exists(dest) && !linux && !(windows && exists(join(dest, 'fixture.json')))) {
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
    if (previous) {
      if (windows) {
        if (existing.kind === 'windows-powershell-v1') {
          const base = hash(JSON.stringify(register(dest)));
          ensure(existing.automatic === base);
          ensure(JSON.stringify({ ...register(existing.path), automatic: base }) === previous);
          path = existing.path;
        } else {
          // A profile created by an older Windows build may point at the WSL
          // guest. Keep that installation intact, but provision the native
          // PowerShell engine at the new default path instead of reviving WSL.
          output('正在把旧版 Windows 环境迁移到原生隔离环境，可继续使用工作台。');
          if (!exists(join(dest, 'fixture.json'))) await launcher().installNative(dest);
          path = dest;
        }
      } else if (!linux) {
        const base = hash(JSON.stringify(register(dest)));
        ensure(existing.automatic === base);
        ensure(JSON.stringify({ ...register(existing.path), automatic: base }) === previous);
        path = await launcher().resume(dest, existing.path, join(root, 'pair-' + randomUUID()));
      }
    } else if (windows && exists(join(dest, 'fixture.json'))) {
      path = dest;
    } else if (windows) {
      output('首次启动正在准备 Windows 原生隔离环境，可继续使用工作台。');
      await launcher().installNative(dest);
    } else if (!linux) {
      output('首次启动正在后台安装专用构建环境，可继续使用工作台。');
      await launcher().install(dest);
    }
    await outsideProjects(root, dest, !!previous && path !== existing.path);
    const registration = { ...register(path), automatic: hash(JSON.stringify(register(dest))) };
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
