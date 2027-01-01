import { constants, closeSync, openSync, readSync, fstatSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { developmentLimits, must, type FileEntry } from '@omnioperator/cp-core';
const hex = /^[a-f0-9]{64}$/;

// candidate-state.json is written as one JSON envelope for compatibility with
// the guest protocol. Parse its files array incrementally so a large recovery
// does not allocate a second copy of the complete candidate before validation.
// Each array item is still decoded as one authenticated [path, text] pair and
// the file digest covers the exact bytes on disk.
function readStateEntries(fd: number, size: number) {
  const digest = createHash('sha256');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const files: unknown[] = [];
  const chunk = Buffer.alloc(64 * 1024);
  const prefix = Buffer.from('{"files":[');
  let offset = 0,
    prefixOffset = 0,
    mode: 'prefix' | 'entries' | 'tail' = 'prefix',
    tailClosed = false,
    started = false,
    depth = 0,
    quoted = false,
    escaped = false,
    parts: Buffer[] = [],
    partBytes = 0;
  const whitespace = (byte: number) => byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
  const append = (view: Buffer, start: number, end: number) => {
    if (end <= start) return;
    const part = view.subarray(start, end);
    partBytes += part.length;
    must(partBytes <= developmentLimits.bytes, 'LIMIT');
    // The read buffer is reused on the next iteration. Copy only the current
    // entry fragment so earlier fragments cannot be overwritten in place.
    parts.push(Buffer.from(part));
  };
  while (offset < size) {
    const count = readSync(fd, chunk, 0, Math.min(chunk.length, size - offset), offset);
    must(count > 0, 'CONFLICT');
    const view = chunk.subarray(0, count);
    digest.update(view);
    let segment = started ? 0 : -1;
    for (let i = 0; i < view.length; i++) {
      const byte = view[i] ?? 0;
      if (mode === 'prefix') {
        must(byte === prefix[prefixOffset], 'CORRUPT');
        prefixOffset++;
        if (prefixOffset === prefix.length) mode = 'entries';
        continue;
      }
      if (mode === 'tail') {
        if (tailClosed) must(whitespace(byte), 'CORRUPT');
        else if (whitespace(byte)) continue;
        else {
          must(byte === 0x7d, 'CORRUPT');
          tailClosed = true;
        }
        continue;
      }
      if (!started) {
        if (whitespace(byte) || byte === 0x2c) continue;
        if (byte === 0x5d) {
          mode = 'tail';
          continue;
        }
        must(byte === 0x5b, 'CORRUPT');
        started = true;
        depth = 1;
        quoted = false;
        escaped = false;
        parts = [];
        partBytes = 0;
        segment = i;
        continue;
      }
      if (quoted) {
        if (escaped) escaped = false;
        else if (byte === 0x5c) escaped = true;
        else if (byte === 0x22) quoted = false;
      } else if (byte === 0x22) quoted = true;
      else if (byte === 0x5b) depth++;
      else if (byte === 0x5d) {
        depth--;
        if (depth === 0) {
          append(view, segment, i + 1);
          const raw = Buffer.concat(parts);
          const value = JSON.parse(decoder.decode(raw)) as unknown;
          must(Array.isArray(value) && value.length === 2, 'CORRUPT');
          files.push(value);
          started = false;
          segment = -1;
          parts = [];
          partBytes = 0;
        }
      }
    }
    if (started && segment >= 0) append(view, segment, view.length);
    offset += count;
  }
  must(prefixOffset === prefix.length && !started && mode === 'tail' && tailClosed, 'CORRUPT');
  must(files.length <= developmentLimits.files, 'LIMIT');
  return { files, digest: digest.digest('hex') };
}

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

/**
 * Read the guest's persisted candidate state through the same bound output
 * directory checks as a normal receipt.  The state is an untrusted transport
 * value.  Callers must compare its entries with their authenticated tree
 * before using it.
 */
export function readCandidateState(root: string, id: string, unchanged?: string) {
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
    // Read-only operations have an exact, already authenticated input. Hash
    // all file bytes again in bounded chunks without trusting the guest's
    // description, retaining a second tree or accepting a reordered manifest.
    if (unchanged !== undefined) {
      const hash = createHash('sha256');
      const chunk = Buffer.alloc(Math.min(f.size, 512 * 1024));
      let left = f.size;
      while (left > 0) {
        const count = readSync(fd, chunk, 0, Math.min(left, chunk.length), null);
        must(count > 0, 'CONFLICT');
        hash.update(chunk.subarray(0, count));
        left -= count;
      }
      must(fstatSync(fd).size === f.size && hash.digest('hex') === unchanged, 'CONFLICT');
      return { digest: unchanged, files: undefined };
    }
    const parsed = readStateEntries(fd, f.size);
    must(
      parsed.files.every(
        (entry) =>
          Array.isArray(entry) &&
          entry.length === 2 &&
          typeof entry[0] === 'string' &&
          typeof entry[1] === 'string' &&
          entry[0].isWellFormed() &&
          entry[1].isWellFormed() &&
          !entry[1].includes('\0'),
      ),
    );
    return {
      digest: parsed.digest,
      files: parsed.files as FileEntry[],
    };
  } finally {
    closeSync(fd);
  }
}
