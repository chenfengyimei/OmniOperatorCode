import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import { requireThat } from '@omnioperator/product-core';

// There is one project per child process. Keep a single transport, never a
// cached access decision. The workspace's revision checks stay synchronous.
let helper: Worker | undefined;

// This specific error can only be raised before the calling scan publishes its index.
export class NativeReadUnavailable extends Error {
  constructor() {
    super('UNAVAILABLE');
  }
}

function open() {
  const system = process.env['SystemRoot'];
  if (!system || !/^[a-z]:\\Windows$/i.test(system)) throw new NativeReadUnavailable();

  const temp = process.env['TEMP'] ?? process.env['TMP'] ?? join(system, 'Temp');
  const environment = {
    SystemRoot: system,
    WINDIR: system,
    SystemDrive: system.slice(0, 2),
    PATH: join(system, 'System32'),
    TEMP: temp,
    TMP: process.env['TMP'] ?? temp,
    USERPROFILE: process.env['USERPROFILE'] ?? temp,
  };
  const worker = new Worker(new URL('./ntfs-worker.js', import.meta.url), {
    env: environment,
    execArgv: [],
  });
  worker.on('error', () => {
    if (helper === worker) helper = undefined;
  });
  worker.once('exit', () => {
    if (helper === worker) helper = undefined;
  });
  worker.unref();
  return worker;
}
export function checkNtfs(path: string, kind: 'directory' | 'file', scanRoot = false) {
  if (process.platform !== 'win32') return;
  // Local absolute, canonical paths only. Device names and network shares
  // cannot enter the native probe.
  requireThat(
    /^[A-Za-z]:\\/.test(path) && !/[\p{Cc}:]/u.test(path.slice(2)) && path.length <= 32767,
    'DENIED',
  );
  const result = new Int32Array(new SharedArrayBuffer(4));
  // A cold scan starts a Worker and PowerShell within the 60 s scan RPC.
  // Keep the short deadline for individual reads and warm directory walks.
  const timeout = helper ? 6000 : scanRoot ? 25000 : 10500;
  try {
    helper ??= open();
    helper.postMessage({ path, kind, result, timeout });
  } catch {
    retire();
    throw new NativeReadUnavailable();
  }
  // A late success cannot revive the expired request, even if the worker
  // publishes its answer between the wait returning and the next load.
  if (Atomics.wait(result, 0, 0, timeout) !== 'timed-out') {
    const code = Atomics.load(result, 0);
    if (code === 1) return;
    if (code === 2) throw Error('DENIED');
    if (code === 3) throw Error('CONFLICT');
  }
  retire();
  throw new NativeReadUnavailable();
}

function retire() {
  const w = helper;
  helper = undefined;
  try {
    w?.postMessage(null);
  } catch {
    void w?.terminate();
  }
}

export async function closeNtfs() {
  const w = helper;
  if (!w) return;
  helper = undefined;
  w.ref();
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => void w.terminate(), 1500);
    w.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    w.postMessage(null);
  });
}
