import { constants, closeSync, openSync, readSync, fstatSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { developmentLimits, must } from '@omnioperator/cp-core';
const hex = /^[a-f0-9]{64}$/;

export function readResult(root: string, id: string, key: string, digest: string, diagnostic = false) {
  must(hex.test(key) && hex.test(digest));
  const dir = lstatSync(root);
  must(dir.isDirectory() && root === realpathSync(root) && id === dir.dev + '/' + dir.ino);
  const fd = openSync(join(root, key), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const f = fstatSync(fd);
    must(
      f.isFile() &&
        f.nlink === 1 &&
        f.size > 0 &&
        f.size <= (diagnostic ? developmentLimits.diagnosticEnvelopeBytes : 4000) &&
        (process.platform === 'win32' || f.uid === dir.uid),
    );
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
