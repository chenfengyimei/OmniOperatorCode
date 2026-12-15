import { Worker } from 'node:worker_threads';
import { requireThat } from '@omnioperator/product-core';

// There is one project per child process. Keep a single transport, never a
// cached access decision. The workspace's revision checks stay synchronous.
let helper: Worker | undefined;

function open() {
  const system = process.env['SystemRoot'];
  requireThat(system && /^[a-z]:\\Windows$/i.test(system), 'DENIED');
  const worker = new Worker(new URL('./ntfs-worker.js', import.meta.url), {
    env: { SystemRoot: system },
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
export function checkNtfs(path: string, kind: 'directory' | 'file') {
  if (process.platform !== 'win32') return;
  // Local absolute, canonical paths only. Device names and network shares
  // cannot enter the native probe.
  requireThat(
    /^[A-Za-z]:\\/.test(path) && !/[\p{Cc}:]/u.test(path.slice(2)) && path.length <= 32767,
    'DENIED',
  );
  const result = new Int32Array(new SharedArrayBuffer(4));
  helper ??= open();
  const w = helper;
  w.postMessage({ path, kind, result });
  Atomics.wait(result, 0, 0, 6000);
  const code = Atomics.load(result, 0);
  if (code === 1) return;
  if (code === 2) throw Error('DENIED');
  if (code === 3) throw Error('CONFLICT');
  helper = undefined;
  w.postMessage(null);
  throw Error('DENIED');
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
