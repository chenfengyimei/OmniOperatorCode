// Executed only by the bundled Node runtime. The inherited IPC channel belongs
// to Electron main. Neither the page nor the preload can send these commands.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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
function send(value: object) {
  if (!process.connected || signal.aborted) throw Error('CANCELLED');
  process.send?.(value);
}

function ask(type: 'choose' | 'confirm', path?: string) {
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
    const timeout = setTimeout(cancel, type === 'confirm' ? 90000 : 300000);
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
    for (const item of items.reverse()) {
      const info = await client.call('projects.status', { project: item.id }).catch(() => undefined);
      if (info?.trusted && item.path === info.path) return info.path;
    }
  } finally {
    client.close();
  }
  return ask('choose');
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
  if (process.connected && !signal.aborted)
    send({
      type: 'failure',
      code: ['CANCELLED', 'DENIED', 'VERSION', 'CONFLICT'].includes(code) ? code : 'UNAVAILABLE',
    });
  process.exitCode = 1;
} finally {
  if (process.connected) process.disconnect();
}
