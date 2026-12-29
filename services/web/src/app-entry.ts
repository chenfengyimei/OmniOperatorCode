// Executed only by the bundled Node runtime. The inherited IPC channel belongs
// to Electron main. Neither the page nor the preload can send these commands.
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from '@omnioperator/product-sdk';
import { webProfile } from '@omnioperator/product-sdk/workbench-v1';
import { launchWeb } from './launcher.js';

const lifetime = new AbortController();
const { signal } = lifetime;
const root = webProfile();
const packaged = fileURLToPath(new URL('../../omnicode/dist/web/', import.meta.url));
const assets = existsSync(packaged)
  ? packaged
  : fileURLToPath(new URL('../../../interfaces/cli/dist/web/', import.meta.url));

const defaultMarker = '.omnioperator-default-workspace-v1';

// The product profile contains credentials, the daemon database and launch
// grants. A project must stay physically outside that private directory. In
// tests, keeping the workspace beside the temporary profile avoids touching a
// developer's real home. Installed users get a stable, visible folder in
// their home directory and can add other projects later from the workbench.
function defaultWorkspaceCandidate() {
  if (process.env['OMNICODE_HOME']) return join(dirname(resolve(root)), 'workspace');
  return join(homedir(), 'OmniOperatorCode Workspace');
}

function outsidePrivateRoot(path: string) {
  const outside = (base: string, target: string) => {
    const value = relative(base, target);
    return value === '..' || value.startsWith('..' + sep) || isAbsolute(value);
  };
  return outside(root, path) && outside(path, root);
}

function createDefaultWorkspace() {
  let path = defaultWorkspaceCandidate();
  for (let attempt = 0; attempt < 8; attempt++) {
    const existing = lstatSync(path, { throwIfNoEntry: false });
    if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) {
      path = defaultWorkspaceCandidate() + ' (' + (attempt + 2) + ')';
      continue;
    }
    try {
      mkdirSync(path, { recursive: true, mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        path = defaultWorkspaceCandidate() + ' (' + (attempt + 2) + ')';
        continue;
      }
      throw error;
    }
    const entry = lstatSync(path);
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      path = defaultWorkspaceCandidate() + ' (' + (attempt + 2) + ')';
      continue;
    }
    const actual = realpathSync(path);
    if (!outsidePrivateRoot(actual)) throw Error('DENIED');
    const stat = lstatSync(actual);
    if (!stat.isDirectory()) throw Error('DENIED');
    const marker = join(actual, defaultMarker);
    if (existsSync(marker)) {
      if (readFileSync(marker, 'utf8') !== 'OmniOperatorCode default workspace\n') throw Error('DENIED');
      return actual;
    }
    const entries = readdirSync(actual).filter((name) => name !== defaultMarker);
    // An empty directory is safe to adopt. A non-empty directory may belong to
    // the user, so choose a dedicated sibling instead of silently trusting it.
    if (!entries.length) {
      try {
        writeFileSync(marker, 'OmniOperatorCode default workspace\n', { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if (
          (error as NodeJS.ErrnoException).code !== 'EEXIST' ||
          readFileSync(marker, 'utf8') !== 'OmniOperatorCode default workspace\n'
        )
          throw error;
      }
      return actual;
    }
    path = defaultWorkspaceCandidate() + ' (' + (attempt + 2) + ')';
  }
  throw Error('BUDGET');
}
function send(value: object) {
  if (!process.connected || signal.aborted) throw Error('CANCELLED');
  process.send?.(value);
}

function ask(
  type: 'choose' | 'chooseEngine' | 'confirm' | 'trust' | 'engine' | 'browser' | 'show',
  path?: string,
  request?: AbortSignal,
) {
  const signal = request ? AbortSignal.any([lifetime.signal, request]) : lifetime.signal;
  const id = randomUUID();
  return new Promise<unknown>((resolve) => {
    signal.throwIfAborted();
    const finish = (value: unknown) => {
      clearTimeout(timeout);
      process.off('message', receive);
      signal.removeEventListener('abort', cancel);
      resolve(value);
    };
    const cancel = () => finish(null);
    function receive(message: unknown) {
      if (
        message &&
        typeof message === 'object' &&
        'id' in message &&
        message.id === id &&
        'answer' in message
      )
        finish(message.answer);
    }
    const timeout = setTimeout(cancel, type === 'choose' || type === 'chooseEngine' ? 300000 : 90000);
    signal.addEventListener('abort', cancel, { once: true });
    process.on('message', receive);
    try {
      send({ type, id, path });
    } catch {
      cancel();
    }
  });
}

async function recent() {
  const client = await connect({ root });
  try {
    const items = (await client.call('projects.list', {})) as { id: string; path: string }[];
    const directory = createDefaultWorkspace();
    const defaultProject = await client.projects.open({ path: directory });
    const defaultInfo = defaultProject.info.trusted ? defaultProject.info : await defaultProject.trust(true);
    if (!defaultInfo.trusted || defaultInfo.path !== directory) throw Error('DENIED');
    // Preserve the previous startup behaviour for an existing trusted project.
    // On a fresh profile there is no candidate, so the default workspace below
    // becomes the first project without opening a folder picker or trust dialog.
    for (const item of items.reverse()) {
      // The default workspace is a guaranteed fallback, not a more recent
      // selection that should steal focus from a user's last custom project.
      if (item.id === defaultInfo.id) continue;
      const info = await client.call('projects.status', { project: item.id }).catch(() => undefined);
      if (info?.trusted && item.path === info.path) return info.path;
    }
    return directory;
  } finally {
    client.close();
  }
}

async function run() {
  if (process.versions.node !== '24.16.0') throw Error('VERSION');
  const directory = process.argv[2] || (await recent());
  if (!directory || typeof directory !== 'string') throw Error('CANCELLED');
  let presented = false;
  let monitor: NodeJS.Timeout | undefined;
  try {
    await launchWeb({
      action: 'start',
      directory,
      trust: false,
      assets,
      output: () => {},
      native: {
        signal,
        async panel(request, info, engine) {
          if (!info) {
            const path = await ask(engine ? 'chooseEngine' : 'choose', undefined, request);
            return typeof path === 'string' && isAbsolute(path) ? path : '';
          }
          const type = info.show ? 'show' : info.engine ? 'engine' : info.browser ? 'browser' : 'trust';
          return (await ask(type, info.message, request)) === true ? 'ok' : '';
        },
        confirm: async (path) => (await ask('confirm', path)) === true,
        // Notify the shell before close revokes page grants. A local shutdown
        // can otherwise be confused with an explicit project revocation.
        stopping: () => {
          if (presented && process.connected && !signal.aborted) send({ type: 'stopping' });
        },
        invalidate: () => {
          if (process.connected && !signal.aborted) send({ type: 'invalidated' });
        },
        present(grant) {
          send({ type: 'ready', ...grant });
          presented = true;
          if (grant.owned) return;
          // Do not probe a recycled loopback port, or stop another owner's gateway.
          monitor = setInterval(() => {
            try {
              const current = JSON.parse(readFileSync(join(root, 'web.json'), 'utf8'));
              if (
                current.instance === grant.instance &&
                current.origin === grant.origin &&
                current.build === grant.build
              )
                return;
            } catch {
              /* The writer has exited. */
            }
            lifetime.abort();
          }, 500);
        },
      },
    });
    if (monitor && !signal.aborted)
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
  } finally {
    clearInterval(monitor);
  }
}

if (!process.send) throw Error('DENIED');
process.once('disconnect', () => lifetime.abort());
process.once('SIGTERM', () => lifetime.abort());
try {
  await run();
} catch (error) {
  const code = error instanceof Error ? error.message : 'UNKNOWN';
  // The desktop sidecar intentionally discards stdio. Keep the diagnostic for
  // the host log so a packaged launch failure is actionable without opening a
  // terminal window for the user.
  if (code !== 'CANCELLED') console.error('Desktop gateway startup failed', error);
  if (process.connected && !signal.aborted)
    send({
      type: 'failure',
      code: ['CANCELLED', 'DENIED', 'VERSION', 'CONFLICT'].includes(code) ? code : 'UNAVAILABLE',
    });
  process.exitCode = 1;
} finally {
  if (process.connected) process.disconnect();
}
