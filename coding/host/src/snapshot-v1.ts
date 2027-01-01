import { createHash } from 'node:crypto';
import { developmentLimits, type FileEntry, must, treeDigest } from '@omnioperator/cp-core';
import { snapshotChunks } from './candidate-state.js';
import { snapshots } from './staging.js';

// Only the trusted assembly can opt a specific set of entries into the
// pinned guest format. The path is fixed and is never a model argument.
export function snapshotInput(entries: FileEntry[], pageBytes = 16 * 1024) {
  must(Number.isSafeInteger(pageBytes) && pageBytes >= 512 && pageBytes <= 16384, 'LIMIT');
  const tree = treeDigest(entries);
  // Account for escaping before allocating the wire buffer. Serializing the
  // entire set as one JS string would hit V8's length limit before our check.
  let size = 0;
  for (const part of snapshotChunks(entries)) {
    size += Buffer.byteLength(part);
    must(size <= developmentLimits.bytes, 'LIMIT');
  }
  const bytes = Buffer.alloc(size);
  let offset = 0;
  for (const part of snapshotChunks(entries)) offset += bytes.write(part, offset);
  must(offset === size, 'CONFLICT');
  snapshots.set(entries, { tree, digest: createHash('sha256').update(bytes).digest('hex'), pageBytes });
  return bytes;
}
