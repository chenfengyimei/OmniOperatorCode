import { constants, closeSync, openSync, readSync, fstatSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { developmentLimits, must } from '@omnioperator/cp-core';
const hex = /^[a-f0-9]{64}$/;
export function readResult(root: string, id: string, key: string, digest: string) {
  must(hex.test(key) && hex.test(digest));
  const dir = lstatSync(root);
  must(dir.isDirectory() && root === realpathSync(root) && id === dir.dev + '/' + dir.ino);
  const fd = openSync(join(root, key), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const f = fstatSync(fd);
    must(f.isFile() && f.nlink === 1 && f.size > 0 && f.size <= 4000 && f.uid === dir.uid);
    const buf = Buffer.alloc(f.size);
    must(
      readSync(fd, buf) === f.size && createHash('sha256').update(buf).digest('hex') === digest,
      'UNKNOWN',
    );
    const raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf));
    must(raw.key === key && Object.keys(raw).length === 2);
    return raw.result;
  } finally {
    closeSync(fd);
  }
}

/**
 * Read the guest's persisted candidate state through the same bound output
 * directory checks as a normal receipt.  The state is an untrusted transport
 * value.  Callers must compare its entries with their authenticated tree
 * before using it.
 */
export function readCandidateState(root: string, id: string) {
  const dir = lstatSync(root);
  must(dir.isDirectory() && root === realpathSync(root) && id === dir.dev + '/' + dir.ino);
  const fd = openSync(
    join(root, 'candidate-state.json'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const f = fstatSync(fd);
    must(f.isFile() && f.nlink === 1 && f.uid === dir.uid && f.size > 0 && f.size <= developmentLimits.bytes);
    const buf = Buffer.alloc(f.size);
    must(readSync(fd, buf) === f.size);
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    const value: unknown = JSON.parse(raw);
    must(
      value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.keys(value).length === 1 &&
        Array.isArray((value as { files?: unknown }).files),
    );
    return {
      digest: createHash('sha256').update(buf).digest('hex'),
      files: (value as { files: unknown[] }).files,
    };
  } finally {
    closeSync(fd);
  }
}
