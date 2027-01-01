import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { candidateEntryChunks, developmentLimits, type FileEntry, must } from '@omnioperator/cp-core';

// Initial snapshots and admitted changes use the exact same wire order:
// an edit preserves the position of its entry and a creation appends one.
export function* snapshotChunks(entries: readonly FileEntry[]) {
  must(entries.length <= developmentLimits.files, 'LIMIT');
  yield '{"files":[';
  for (const [index, entry] of entries.entries()) {
    must(Array.isArray(entry) && entry.length === 2, 'INVALID');
    if (index) yield ',';
    yield* candidateEntryChunks(entry[0], entry[1]);
  }
  yield ']}';
}

function approvedDigest(entries: readonly FileEntry[]) {
  const hash = createHash('sha256');
  let size = 0;
  for (const part of snapshotChunks(entries)) {
    size += Buffer.byteLength(part);
    must(size <= developmentLimits.bytes, 'LIMIT');
    hash.update(part);
  }
  return hash.digest('hex');
}

// A read or test must reproduce the authenticated input. For an edit or
// creation, derive the entire expected state from the host's validated
// preview. Never parse untrusted output into a second candidate tree.
export function verifyCandidateState(root: string, id: string, expected: string | readonly FileEntry[]) {
  const digest = typeof expected === 'string' ? expected : approvedDigest(expected);
  const dir = lstatSync(root);
  must(dir.isDirectory() && root === realpathSync(root) && id === dir.dev + '/' + dir.ino);
  const fd = openSync(
    join(root, 'candidate-state.json'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const f = fstatSync(fd);
    must(
      f.isFile() &&
        f.nlink === 1 &&
        (process.platform === 'win32' || f.uid === dir.uid) &&
        f.size > 0 &&
        f.size <= developmentLimits.bytes,
    );
    const hash = createHash('sha256');
    const chunk = Buffer.alloc(Math.min(f.size, 512 * 1024));
    let left = f.size;
    while (left > 0) {
      const count = readSync(fd, chunk, 0, Math.min(left, chunk.length), null);
      must(count > 0, 'CONFLICT');
      hash.update(chunk.subarray(0, count));
      left -= count;
    }
    must(fstatSync(fd).size === f.size && hash.digest('hex') === digest, 'CONFLICT');
    return digest;
  } finally {
    closeSync(fd);
  }
}
