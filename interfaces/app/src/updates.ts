import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { open, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  checkFile,
  installerName,
  manifestLimit,
  newer,
  readCandidate,
  updateFeed,
  type Candidate,
} from './candidate.js';

export type Installation = Pick<Candidate, 'version' | 'platform' | 'web' | 'kit' | 'electron'> & {
  feed: string;
  publicKey: string;
};

type RecordPair = {
  previous: string;
  next: string;
  stage: 'ready' | 'checking' | 'healthy' | 'failed';
};

function privateDirectory(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (
    !stat.isDirectory() ||
    (process.platform !== 'win32' && (stat.uid !== process.getuid?.() || stat.mode & 0o077))
  )
    throw Error('STORAGE');
}

async function transfer(
  url: string,
  limit: number,
  signal: AbortSignal,
  chunk: (data: Uint8Array) => Promise<void>,
) {
  const response = await fetch(url, { redirect: 'error', credentials: 'omit', cache: 'no-store', signal });
  if (
    response.status !== 200 ||
    !response.body ||
    response.redirected ||
    Number(response.headers.get('content-length') ?? 0) > limit
  ) {
    await response.body?.cancel();
    throw Error('DOWNLOAD');
  }
  let bytes = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      signal.throwIfAborted();
      bytes += value.byteLength;
      if (bytes > limit) throw Error('SIZE');
      await chunk(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  signal.throwIfAborted();
  return bytes;
}

// The OS installs a candidate only after a native user decision. This journal
// retains both signed envelopes so recovery needs no network or running daemon.
export function updateStore(root: string, installed: Installation) {
  const { platform, publicKey } = installed;
  installerName(platform, installed.version);
  const base = updateFeed(installed.feed) + platform + '/';
  const dir = join(root, 'updates-v1', platform);
  const record = join(dir, 'transition.json');
  const decode = (body: string) => readCandidate(body, publicKey, platform);
  const same = (m: Candidate) =>
    m.version === installed.version &&
    m.kit === installed.kit &&
    m.web === installed.web &&
    m.electron === installed.electron;
  const file = (m: Candidate) => join(dir, m.sha256 + '-' + m.file);
  const init = () => {
    privateDirectory(join(root, 'updates-v1'));
    privateDirectory(dir);
  };
  let busy = false;

  function load() {
    init();
    const stat = lstatSync(record, { throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > manifestLimit * 5) throw Error('STORAGE');
    const pair: RecordPair = JSON.parse(readFileSync(record, 'utf8'));
    if (
      !['ready', 'checking', 'healthy', 'failed'].includes(pair.stage) ||
      typeof pair.previous !== 'string' ||
      typeof pair.next !== 'string'
    )
      throw Error('STORAGE');
    const previous = decode(pair.previous),
      next = decode(pair.next);
    if (!newer(next.version, previous.version)) throw Error('VERSION');
    return { pair, previous, next };
  }
  function save(pair: RecordPair) {
    const temp = record + '.' + randomUUID() + '.partial';
    try {
      writeFileSync(temp, JSON.stringify(pair), { mode: 0o600, flag: 'wx', flush: true });
      renameSync(temp, record);
    } finally {
      rmSync(temp, { force: true });
    }
  }

  async function manifest(prefix: string, signal: AbortSignal) {
    const chunks: Buffer[] = [];
    await transfer(
      base + prefix + 'candidate.json',
      manifestLimit,
      AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      async (data) => {
        chunks.push(Buffer.from(data));
      },
    );
    const body = Buffer.concat(chunks).toString('utf8');
    return { body, m: decode(body) };
  }

  async function download(m: Candidate, signal: AbortSignal, progress: (amount: number) => void) {
    const dest = file(m);
    if (
      await checkFile(dest, m).then(
        () => true,
        () => false,
      )
    ) {
      progress(m.bytes);
      return;
    }
    const temp = join(dir, randomUUID() + '.partial');
    try {
      const fd = await open(temp, 'wx', 0o600);
      try {
        let total = 0;
        const bytes = await transfer(
          base + m.version + '/' + m.file,
          m.bytes,
          AbortSignal.any([signal, AbortSignal.timeout(1800000)]),
          async (data) => {
            await fd.writeFile(data);
            total += data.length;
            progress(total);
          },
        );
        if (bytes !== m.bytes) throw Error('SIZE');
        if (platform.startsWith('linux-')) await fd.chmod(0o700);
        await fd.sync();
      } finally {
        await fd.close();
      }
      await checkFile(temp, m);
      signal.throwIfAborted();
      await rename(temp, dest);
    } finally {
      await rm(temp, { force: true });
    }
  }

  return {
    // Only completed transitions can replace the rollback point. An interrupted
    // first start is reported on the next launch, never automatically retried.
    begin() {
      const data = load();
      if (!data || !same(data.next) || data.pair.stage === 'healthy') return 'idle';
      save({ ...data.pair, stage: 'checking' });
      return data.pair.stage === 'ready' ? 'checking' : 'failed';
    },
    complete(healthy: boolean) {
      const data = load();
      if (
        data &&
        same(data.next) &&
        (data.pair.stage === 'checking' || (healthy && data.pair.stage === 'failed'))
      ) {
        save({ ...data.pair, stage: healthy ? 'healthy' : 'failed' });
      }
    },
    async prepare(
      signal: AbortSignal,
      accept: (version: string, bytes: number) => Promise<boolean>,
      progress: (fraction: number) => void,
    ) {
      if (busy) throw Error('BUSY');
      busy = true;
      try {
        const old = load();
        if (old && same(old.next) && old.pair.stage !== 'healthy') throw Error('RECOVER');
        const next = await manifest('', signal);
        if (!newer(next.m.version, installed.version)) {
          if (!same(next.m)) throw Error('VERSION');
          return;
        }
        const previous =
          old && same(old.next)
            ? { body: old.pair.next, m: old.next }
            : old && same(old.previous)
              ? { body: old.pair.previous, m: old.previous }
              : await manifest(installed.version + '/', signal);
        if (!same(previous.m)) throw Error('VERSION');
        const total = previous.m.bytes + next.m.bytes;
        if (!(await accept(next.m.version, total))) return 'cancelled';
        signal.throwIfAborted();
        for (const name of await readdir(dir)) {
          if (/^(?:transition\.json\.)?[a-f0-9-]{36}\.partial$/.test(name))
            await rm(join(dir, name), { force: true });
        }
        await download(previous.m, signal, (n) => progress(n / total));
        await download(next.m, signal, (n) => progress((n + previous.m.bytes) / total));
        signal.throwIfAborted();
        save({ previous: previous.body, next: next.body, stage: 'ready' });
        // Retire only older managed packages after both replacements are durable.
        if (old)
          for (const item of [old.previous, old.next]) {
            if (file(item) !== file(previous.m) && file(item) !== file(next.m))
              await rm(file(item), { force: true }).catch(() => {});
          }
        return next.m.version;
      } finally {
        busy = false;
      }
    },
    async installer(direction: 'install' | 'rollback') {
      if (busy) throw Error('BUSY');
      const data = load();
      if (
        !data ||
        !(direction === 'install' ? same(data.previous) && data.pair.stage === 'ready' : same(data.next))
      )
        return;
      if (direction === 'install') await checkFile(file(data.previous), data.previous);
      const m = direction === 'install' ? data.next : data.previous;
      const path = file(m);
      await checkFile(path, m);
      return { path, version: m.version };
    },
  };
}
