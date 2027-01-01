import { createHash } from 'node:crypto';
import {
  candidateEntryChunks,
  developmentLimits,
  type FileEntry,
  must,
  treeDigest,
} from '@omnioperator/cp-core';
import { snapshots } from './staging.js';

// Only the trusted assembly can opt a specific set of entries into the
// pinned guest format. The path is fixed and is never a model argument.
export function snapshotInput(entries: FileEntry[], pageBytes = 16 * 1024) {
  must(Number.isSafeInteger(pageBytes) && pageBytes >= 512 && pageBytes <= 16384, 'LIMIT');
  const tree = treeDigest(entries);
  // Account for escaping before allocating the wire buffer. Serializing the
  // entire set as one JS string would hit V8's length limit before our check.
  const start = '{"files":[';
  let size = start.length + 2 + Math.max(0, entries.length - 1);
  for (const entry of entries) {
    must(Array.isArray(entry) && entry.length === 2, 'INVALID');
    for (const part of candidateEntryChunks(entry[0], entry[1])) {
      size += Buffer.byteLength(part);
      must(size <= developmentLimits.bytes, 'LIMIT');
    }
  }
  const bytes = Buffer.alloc(size);
  let offset = bytes.write(start);
  for (const [index, entry] of entries.entries()) {
    if (index) bytes[offset++] = 44;
    for (const part of candidateEntryChunks(entry[0], entry[1])) offset += bytes.write(part, offset);
  }
  must(offset + 2 === size && bytes.write(']}', offset) === 2, 'CONFLICT');
  snapshots.set(entries, { tree, digest: createHash('sha256').update(bytes).digest('hex'), pageBytes });
  return bytes;
}
