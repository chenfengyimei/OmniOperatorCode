import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { textDigest } from '@omnioperator/cp-core';
import { type ProductProject, validate, type WorkspaceItem } from '@omnioperator/pd-contracts';
import { caps, cleanText, publicPath, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { checkNtfs } from './ntfs.js';
import { inventoryDepth, inventoryOrder, inventoryVisits, PathClaims } from './workspace-paths.js';

function outside(root: string, path: string) {
  const r = relative(root, path);
  return r === '..' || r.startsWith('..' + sep) || isAbsolute(r);
}
export function disjointRoots(a: string, b: string) {
  return outside(a, b) && outside(b, a);
}
export const physicalIdentity = (st: import('node:fs').BigIntStats) =>
  digest([String(st.dev), String(st.ino), String(st.birthtimeNs)]);
export function identify(input: string, privateRoot: string) {
  requireThat(isAbsolute(input));
  const path = realpathSync(input);
  cleanText(path);
  const st = lstatSync(path, { bigint: true });
  requireThat(st.isDirectory() && st.ino !== 0n && disjointRoots(privateRoot, path), 'DENIED');
  return { path, identity: physicalIdentity(st) };
}
export function verifyRoot(p: ProductProject, root: string) {
  const actual = identify(p.path, root);
  requireThat(actual.path === p.path && actual.identity === p.identity, 'CONFLICT');
}
export const stamp = (v: import('node:fs').BigIntStats) =>
  digest([v.dev, v.ino, v.ctimeNs, v.birthtimeNs, v.mtimeNs, v.size, v.nlink].map(String));
function checkedFile<T>(
  root: string,
  file: string,
  available: number,
  observe: (fd: number, size: number) => T,
) {
  requireThat(publicPath(file), 'DENIED');
  const full = join(root, file);
  requireThat(realpathSync(full) === full && !outside(root, full), 'DENIED');
  const before = lstatSync(full, { bigint: true });
  const identity = stamp(before);
  requireThat(before.isFile() && before.nlink === 1n && before.size <= available, 'DENIED');
  checkNtfs(full, 'file');
  const fd = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const same = () => {
      const f = fstatSync(fd, { bigint: true });
      requireThat(
        f.isFile() &&
          f.ino !== 0n &&
          stamp(f) === identity &&
          stamp(lstatSync(full, { bigint: true })) === identity &&
          f.nlink === 1n &&
          realpathSync(full) === full,
        'CONFLICT',
      );
    };
    same();
    const value = observe(fd, Number(before.size));
    same();
    return { value, identity };
  } finally {
    closeSync(fd);
  }
}

function readBytes(
  fd: number,
  size: number,
  mode: 'source' | 'inventory' | 'digest',
  git?: 'sha1' | 'sha256',
) {
  const blob = git && createHash(git).update('blob ' + size + '\0');
  const chunk = Buffer.alloc(Math.min(size, caps.chunk)),
    hash = createHash('sha256'),
    parts: Buffer[] = [],
    blocks: string[] = [];
  let pos = 0;
  while (pos < size) {
    const n = Math.min(chunk.length, size - pos);
    let read = 0;
    while (read < n) {
      const count = readSync(fd, chunk, read, n - read, pos + read);
      requireThat(count > 0, 'CONFLICT');
      read += count;
    }
    if (mode === 'inventory') blocks.push(createHash('sha256').update(chunk.subarray(0, n)).digest('hex'));
    pos += n;
    hash.update(chunk.subarray(0, n));
    blob?.update(chunk.subarray(0, n));
    if (mode === 'source') parts.push(Buffer.from(chunk.subarray(0, n)));
  }
  return { size, digest: hash.digest('hex'), parts, blocks, blob: blob?.digest('hex') };
}

function read(root: string, file: string, collect: boolean, available: number, git?: 'sha1' | 'sha256') {
  const { value, identity } = checkedFile(root, file, available, (fd, size) =>
    readBytes(fd, size, collect ? 'source' : 'inventory', git),
  );
  const { size, digest, parts, blocks } = value;
  const item = validate('pd15', { file, size, digest });
  return { item, parts, identity, blocks, blob: value.blob };
}
// Normalize only source I/O that occurs before publishing an index or reading
// a preview. An unrelated write failure keeps its original recovery semantics.
function sourceIO<T>(readSource: () => T) {
  try {
    return readSource();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException | null)?.code;
    if (code === 'EACCES' || code === 'EPERM' || code === 'ELOOP') throw Error('DENIED');
    if (code === 'EBUSY' || code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR' || code === 'ESTALE')
      throw Error('CONFLICT');
    throw e;
  }
}
function walkWorkspace(path: string, visit: (file: string, available: number) => number, scan = false) {
  const occupied = new PathClaims();
  let count = 0;
  let bytes = 0,
    skipped = 0,
    visited = 0;
  function walk(dir: string, depth: number) {
    requireThat(depth <= inventoryDepth, 'BUDGET');
    const full = join(path, dir);
    requireThat(realpathSync(full) === full, 'CONFLICT');
    checkNtfs(full, 'directory', scan && depth === 0);
    for (const d of readdirSync(full, { withFileTypes: true }).sort((a, b) =>
      inventoryOrder(a.name, b.name),
    )) {
      requireThat(++visited <= inventoryVisits, 'BUDGET');
      const file = dir ? dir + '/' + d.name : d.name;
      if (!publicPath(file) || (!d.isFile() && !d.isDirectory())) {
        skipped++;
        continue;
      }
      occupied.claim(file, d.isDirectory());
      if (d.isDirectory()) walk(file, depth + 1);
      else {
        requireThat(++count <= caps.files, 'BUDGET');
        bytes += visit(file, caps.bytes - bytes);
      }
    }
  }
  sourceIO(() => walk('', 0));
  return { occupied, visited, bytes, skipped };
}

// PR checks compare raw Git blob IDs in the same checked read as the
// workspace digest. Ordinary indexing and its stored shape are unchanged.
export function inventory(path: string, mode?: 'scan', expected?: ReadonlyMap<string, string>) {
  const entries: WorkspaceItem[] = [],
    identities: string[] = [],
    chunks: string[][] = [];
  const { occupied, visited, bytes, skipped } = walkWorkspace(
    path,
    (file, available) => {
      const oid = expected?.get(file);
      const { item, identity, blocks, blob } = read(
        path,
        file,
        false,
        available,
        oid ? (oid.length === 40 ? 'sha1' : 'sha256') : undefined,
      );
      if (expected) requireThat(oid && blob === oid, 'CONFLICT');
      entries.push(item);
      identities.push(identity);
      chunks.push(blocks);
      return item.size;
    },
    mode === 'scan',
  );
  if (expected) requireThat(entries.length === expected.size, 'CONFLICT');
  return {
    entries,
    identities,
    chunks,
    occupied,
    visited,
    summary: { files: entries.length, bytes, skipped, digest: digest(entries) },
  };
}

// Only the per-create gate consumes this view. It compares stamps for
// original files and exact bytes for each visible creation. Missing digests
// must never enter an index, ticket, full baseline or settlement.
export function creationInventory(path: string, created: ReadonlySet<string>) {
  const entries: { file: string; size: number; digest?: string }[] = [];
  const identities: string[] = [];
  const { occupied } = walkWorkspace(path, (file, available) => {
    const { value, identity } = checkedFile(path, file, available, (fd, size) =>
      created.has(file) ? { file, size, digest: readBytes(fd, size, 'digest').digest } : { file, size },
    );
    entries.push(value);
    identities.push(identity);
    return value.size;
  });
  return { entries, identities, occupied };
}
// Only a checked write to existing files can carry its exact declaration
// forward. A scan or change of file set always requires a fresh binding.
export function publishIndex(
  db: Journal,
  p: ProductProject,
  observed: ReturnType<typeof inventory>,
  delivered?: string,
) {
  if (delivered) db.put('workspace', 'delivered-config', delivered);
  else db.remove('workspace', 'delivered-config');
  db.put('workspace', 'revision', (db.get<number>('workspace', 'revision') ?? 0) + 1);
  db.put('workspace', 'index', observed.entries);
  db.put('workspace', 'identities', observed.identities);
  db.put('workspace', 'chunks', observed.chunks);
  db.event({ kind: 'workspace.indexed', revision: p.revision, subject: p.id });
}
// Candidate digests cover the decoded source. Physical identity, workspace
// checksums and undo records always cover the original bytes.
export function sourceText(bytes: Uint8Array) {
  requireThat(isUtf8(bytes), 'DENIED');
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replaceAll('\r\n', '\n');
}
export function deliveryBytes(original: string, next: string) {
  const crlf = original.includes('\r\n');
  requireThat(!crlf || !original.replaceAll('\r\n', '').includes('\n'), 'DENIED');
  return Buffer.from(
    (original.startsWith('\uFEFF') ? '\uFEFF' : '') + (crlf ? next.replaceAll('\n', '\r\n') : next),
  );
}
function indexedSource(root: string, old: WorkspaceItem, expected: string | undefined) {
  requireThat(old.size <= caps.text, 'BUDGET');
  const { item, parts, identity } = sourceIO(() => read(root, old.file, true, caps.text));
  requireThat(identity === expected && item.digest === old.digest && item.size === old.size, 'CONFLICT');
  const bytes = Buffer.concat(parts);
  // Binary or malformed data is not public text. Keep identity and I/O failures distinct.
  const text = sourceText(bytes);
  requireThat(Buffer.byteLength(text) <= caps.text, 'BUDGET');
  return { ...item, text };
}
export function readSource(root: string, old: WorkspaceItem, expected: string | undefined) {
  const item = indexedSource(root, old, expected);
  // Only zero physical bytes qualify. A BOM or whitespace is still text.
  if (item.size !== 0) cleanText(item.text);
  return item;
}
// Even a placeholder may have been replaced since indexing. Only the
// optional test discovery path may ignore a verified blank source.
export function readCompanion(root: string, old: WorkspaceItem, expected: string | undefined) {
  const { text } = indexedSource(root, old, expected);
  return /^[ \t\n]*$/.test(text) ? undefined : cleanText(text);
}
// Tree checks already authenticate every file. Only compute a standalone
// text digest when the caller actually needs an individual observation.
export function readItem(root: string, old: WorkspaceItem, expected: string | undefined) {
  const item = readSource(root, old, expected);
  return { ...item, content: textDigest(item.text) };
}

// Chunk reads also check physical identity when the receiving end already owns
// every block. A digest match alone cannot renew an obsolete observation.
export function observeBlock(root: string, item: WorkspaceItem, expected: string, part?: number) {
  const full = join(root, item.file);
  const current = () =>
    publicPath(item.file) &&
    !outside(root, full) &&
    realpathSync(full) === full &&
    stamp(lstatSync(full, { bigint: true })) === expected;
  requireThat(current(), 'CONFLICT');
  checkNtfs(full, 'file');
  if (part === undefined) return;
  const offset = part * caps.chunk;
  requireThat(Number.isSafeInteger(part) && part >= 0 && offset < item.size, 'CONFLICT');
  const data = Buffer.alloc(Math.min(caps.chunk, item.size - offset));
  const fd = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    requireThat(stamp(fstatSync(fd, { bigint: true })) === expected, 'CONFLICT');
    let position = 0;
    while (position < data.length) {
      const n = readSync(fd, data, position, data.length - position, offset + position);
      requireThat(n > 0, 'CONFLICT');
      position += n;
    }
    requireThat(stamp(fstatSync(fd, { bigint: true })) === expected && current(), 'CONFLICT');
    return data;
  } finally {
    closeSync(fd);
  }
}
