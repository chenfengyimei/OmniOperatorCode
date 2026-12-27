import { createHash } from 'node:crypto';
import { developmentLimits, must, treeDigest, type FileEntry } from '@omnioperator/cp-core';
import { snapshots } from './staging.js';

// Only the trusted assembly can opt a specific set of entries into the
// pinned guest format. The path is fixed and is never a model argument.
export function snapshotInput(entries: FileEntry[], pageBytes = 16 * 1024) {
  must(Number.isSafeInteger(pageBytes) && pageBytes >= 512 && pageBytes <= 16384, 'LIMIT');
  const tree = treeDigest(entries);
  const bytes = Buffer.from(JSON.stringify({ files: entries }));
  must(bytes.length <= developmentLimits.bytes, 'LIMIT');
  snapshots.set(entries, { tree, digest: createHash('sha256').update(bytes).digest('hex'), pageBytes });
  return bytes;
}
