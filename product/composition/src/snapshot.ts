import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { setImmediate as yieldThread } from 'node:timers/promises';
import { type ProductProject, validate, type WorkspaceItem } from '@omnioperator/pd-contracts';
import { caps, publicPath, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { type channel, checksum, restricted } from './link.js';
import { observeBlock } from './workspace.js';
import { PathClaims } from './workspace-paths.js';

type Wire = Awaited<ReturnType<typeof channel>>;
interface Entry {
  item: WorkspaceItem;
  parts: string[];
}
export type Scope = { inventory: string; layout: string; count: number; bytes: number };
export type Materialized = Scope & { transferred: number; bytesReceived: number; reused: number };
type Live = () => boolean;
const pageSize = 64;
const isHash = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);

export function scope(inventory: unknown, index: WorkspaceItem[], chunks: string[][]): Scope {
  requireThat(
    isHash(inventory) && inventory === digest(index) && index.length > 0 && index.length === chunks.length,
    'CONFLICT',
  );
  const bytes = index.reduce((n, f) => n + f.size, 0);
  requireThat(bytes <= caps.bytes && index.length <= caps.files, 'BUDGET');
  return { inventory, layout: digest(chunks), count: index.length, bytes };
}
function sizes(entries: Entry[]) {
  const map = new Map<string, number>(),
    paths = new PathClaims();
  for (const { item, parts } of entries) {
    validate('pd15', item);
    requireThat(publicPath(item.file) && parts.length === Math.ceil(item.size / caps.chunk), 'CONFLICT');
    paths.claim(item.file);
    for (const [i, hash] of parts.entries()) {
      const size = Math.min(caps.chunk, item.size - i * caps.chunk);
      requireThat(isHash(hash) && (!map.has(hash) || map.get(hash) === size), 'CONFLICT');
      map.set(hash, size);
    }
  }
  return map;
}

// Only an approved, exact scan may populate the private snapshot. Keep the
// large tree outside the tool workspace and never send its bytes to a model.
export function openSource(db: Journal, approved: Scope, live: Live) {
  const root = db.need<ProductProject>('project', db.project).path;
  const items = db.need<WorkspaceItem[]>('workspace', 'index');
  const chunks = db.need<string[][]>('workspace', 'chunks');
  const ids = db.need<string[]>('workspace', 'identities');
  requireThat(
    digest(scope(approved.inventory, items, chunks)) === digest(approved) && items.length === ids.length,
    'CONFLICT',
  );
  const entries = items.map((item, i) => ({ item, parts: chunks[i] ?? [] }));
  const lengths = sizes(entries);
  const sources = new Map<string, () => Buffer>();
  const verify = () => {
    requireThat(live(), 'DENIED');
    for (const [i, item] of items.entries()) {
      const identity = ids[i];
      requireThat(identity, 'CONFLICT');
      observeBlock(root, item, identity);
    }
    requireThat(live(), 'DENIED');
  };
  verify();
  for (const [i, e] of entries.entries()) {
    const identity = ids[i];
    requireThat(identity);
    for (const [index, hash] of e.parts.entries())
      sources.set(hash, () => {
        const data = observeBlock(root, e.item, identity, index);
        requireThat(data && checksum(data) === hash, 'CONFLICT');
        return data;
      });
  }
  let bytes = 0,
    count = 0;
  function read(keys: string[]) {
    requireThat(live() && keys.length > 0 && keys.length <= 128, 'DENIED');
    let limit = 0;
    return keys.map((k) => {
      const get = sources.get(k),
        size = lengths.get(k);
      requireThat(get && size, 'DENIED');
      limit += size;
      requireThat(limit <= caps.chunk, 'BUDGET');
      sources.delete(k);
      count++;
      bytes += size;
      return get();
    });
  }
  return {
    entries,
    read,
    verify,
    stats: () => ({ transferred: count, bytesReceived: bytes, reused: lengths.size - count }),
  };
}
function folder(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const st = lstatSync(path);
  requireThat(
    realpathSync(path) === path &&
      st.isDirectory() &&
      (process.platform === 'win32' || (st.uid === process.getuid?.() && !(st.mode & 0o077))),
    'DENIED',
  );
  return path;
}
export async function materialize(
  base: string,
  id: string,
  approved: Scope,
  entries: Entry[],
  live: Live,
  fetch: (keys: string[]) => Promise<Buffer[]>,
): Promise<Materialized> {
  requireThat(live() && /^[a-f0-9-]{36}$/.test(id), 'DENIED');
  const expected = scope(
    approved.inventory,
    entries.map((e) => e.item),
    entries.map((e) => e.parts),
  );
  requireThat(digest(approved) === digest(expected), 'CONFLICT');
  const lengths = sizes(entries);
  const cache = folder(join(base, 'blocks'));
  const target = join(base, id);
  requireThat(!existsSync(target), 'CONFLICT');
  const stage = join(base, '.pending-' + randomUUID());
  mkdirSync(stage, { mode: 0o700 });
  let transferred = 0,
    bytesReceived = 0;
  try {
    let pending: string[] = [],
      size = 0;
    async function fill() {
      if (!pending.length) return;
      await yieldThread();
      requireThat(live(), 'DENIED');
      const batch = await fetch(pending);
      requireThat(batch.length === pending.length && live(), 'DENIED');
      for (const [i, key] of pending.entries()) {
        const block = batch[i];
        requireThat(block && block.length === lengths.get(key) && checksum(block) === key, 'CONFLICT');
        const temp = join(cache, '.block-' + randomUUID());
        try {
          writeFileSync(temp, block, { flag: 'wx', mode: 0o600, flush: true });
          renameSync(temp, join(cache, key));
        } finally {
          rmSync(temp, { force: true });
        }
        bytesReceived += block.length;
        transferred++;
      }
      pending = [];
      size = 0;
    }
    for (const [hash, n] of lengths) {
      if (existsSync(join(cache, hash))) continue;
      if (size + n > caps.chunk || pending.length >= 128) await fill();
      pending.push(hash);
      size += n;
    }
    await fill();
    for (const [i, { item, parts }] of entries.entries()) {
      if (i % pageSize === 0) await yieldThread();
      requireThat(live(), 'DENIED');
      const file = join(stage, item.file);
      folder(dirname(file));
      const fd = openSync(file, 'wx', 0o400);
      const hash = createHash('sha256');
      try {
        for (const part of parts) {
          const data = restricted(join(cache, part), caps.chunk);
          requireThat(data.length === lengths.get(part) && checksum(data) === part, 'CONFLICT');
          hash.update(data);
          writeFileSync(fd, data);
        }
        requireThat(hash.digest('hex') === item.digest, 'CONFLICT');
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }
    requireThat(live() && !existsSync(target), 'DENIED');
    renameSync(stage, target);
    return { ...expected, transferred, bytesReceived, reused: lengths.size - transferred };
  } catch (e) {
    rmSync(stage, { recursive: true, force: true });
    throw e;
  }
}

export async function sendSnapshot(wire: Wire, db: Journal, approved: Scope, live: Live) {
  const src = openSource(db, approved, live);
  for (let i = 0; i < src.entries.length; i += pageSize) {
    const ask = await wire.read();
    requireThat(live() && ask['type'] === 'page' && ask['offset'] === i, 'DENIED');
    wire.send({ entries: src.entries.slice(i, i + pageSize) });
  }
  for (;;) {
    const m = await wire.read();
    requireThat(live(), 'DENIED');
    if (m['type'] === 'staged') {
      src.verify();
      const result = { ...approved, ...src.stats() };
      requireThat(digest(result) === digest(m['summary']), 'REVIEW');
      wire.send({ type: 'accept-snapshot', inventory: approved.inventory });
      return result;
    }
    requireThat(m['type'] === 'missing' && Array.isArray(m['keys']), 'DENIED');
    wire.send({ blocks: src.read(m['keys']).map((b) => b.toString('base64')) });
  }
}

export async function receiveSnapshot(wire: Wire, base: string, id: string, approved: Scope, live: Live) {
  requireThat(
    Number.isSafeInteger(approved.count) && approved.count > 0 && approved.count <= caps.files,
    'BUDGET',
  );
  const entries: Entry[] = [];
  while (entries.length < approved.count) {
    requireThat(live(), 'DENIED');
    wire.send({ type: 'page', offset: entries.length });
    const page = (await wire.read())['entries'];
    requireThat(
      Array.isArray(page) && page.length === Math.min(pageSize, approved.count - entries.length),
      'CONFLICT',
    );
    entries.push(...page);
  }
  const summary = await materialize(base, id, approved, entries, live, async (keys) => {
    wire.send({ type: 'missing', keys });
    const blocks = (await wire.read())['blocks'];
    requireThat(Array.isArray(blocks) && blocks.length === keys.length, 'REVIEW');
    return blocks.map((x) => {
      requireThat(typeof x === 'string');
      return Buffer.from(x, 'base64');
    });
  });
  wire.send({ type: 'staged', summary });
  const ack = await wire.read();
  requireThat(
    live() && ack['type'] === 'accept-snapshot' && ack['inventory'] === approved.inventory,
    'DENIED',
  );
  return summary;
}
