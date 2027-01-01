import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, type Stats } from 'node:fs';
import { digest, fail } from '@omnioperator/protocols';
import { inputLimits } from './input-limits.js';

// The caller applies the platform-specific path, ownership and size rules.
// Bind the descriptor to that very file, including across the final read.
export function inputDigest(path: string, expected: Stats) {
  function check(file: Stats) {
    if (
      !file.isFile() ||
      file.nlink !== 1 ||
      file.dev !== expected.dev ||
      file.ino !== expected.ino ||
      file.size !== expected.size ||
      file.mode !== expected.mode ||
      file.uid !== expected.uid ||
      file.mtimeMs !== expected.mtimeMs ||
      file.ctimeMs !== expected.ctimeMs
    )
      throw Error('changed input');
  }
  check(expected);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    check(fstatSync(fd));
    const hash = createHash('sha256');
    const buffer = Buffer.alloc(Math.min(expected.size, 512 * 1024));
    let left = expected.size;
    while (left > 0) {
      const count = readSync(fd, buffer, 0, Math.min(left, buffer.length), null);
      if (count <= 0) throw Error('short input');
      hash.update(buffer.subarray(0, count));
      left -= count;
    }
    check(fstatSync(fd));
    check(lstatSync(path));
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}

// Preserve both historical encodings. Beyond 256 leaf pages, bind the count
// and fold groups in order without exceeding the P01 array or frame limit.
export function manifestDigest(manifest: [string, string][]) {
  if (!manifest.length || manifest.length > inputLimits.count) return fail('LIMIT');
  if (manifest.length <= 128) return digest('sb.files.v1', manifest);
  const pages: string[] = [];
  for (let i = 0; i < manifest.length; i += 128) {
    const page = digest('sb.files.page.v1', manifest.slice(i, i + 128));
    if (!page.ok) return page;
    pages.push(page.value);
  }
  if (pages.length <= 256) return digest('sb.files.pages.v1', pages);
  const groups: string[] = [];
  for (let i = 0; i < pages.length; i += 128) {
    const group = digest('sb.files.group.v2', pages.slice(i, i + 128));
    if (!group.ok) return group;
    groups.push(group.value);
  }
  return digest('sb.files.pages.v2', [manifest.length, groups]);
}
