import { createHash, randomUUID } from 'node:crypto';
import {
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  lstatSync,
  existsSync,
  readdirSync,
} from 'node:fs';
import { join } from 'node:path';
import { privateDir, requireFact } from './sqlite.js';
export function vault(directory?: string) {
  const base = directory && join(directory, 'artifacts'),
    memory = new Map<string, string>();
  if (base) privateDir(base);
  const sum = (text: string) => createHash('sha256').update(text).digest('hex');
  function read(id: string) {
    requireFact(/^[a-f0-9]{64}$/.test(id), 'INVALID');
    let text = memory.get(id);
    if (base) {
      const path = join(base, id),
        st = lstatSync(path);
      requireFact(st.isFile() && st.nlink === 1 && st.size <= 128 * 1024 * 1024, 'DENIED');
      text = readFileSync(path, 'utf8');
    }
    requireFact(text !== undefined && sum(text) === id, 'CORRUPT');
    return text;
  }
  return {
    read,
    write(text: string) {
      const size = Buffer.byteLength(text);
      requireFact(size > 0 && size <= 128 * 1024 * 1024, 'LIMIT');
      const digest = sum(text);
      if (base) {
        const path = join(base, digest);
        if (!existsSync(path)) {
          const tmp = join(base, 'tmp-' + randomUUID());
          writeFileSync(tmp, text, { flag: 'wx', mode: 0o600, flush: true });
          renameSync(tmp, path);
        }
      } else memory.set(digest, text);
      read(digest);
      return { digest, size };
    },
    sweep(keep: Set<string>) {
      if (base)
        for (const id of readdirSync(base))
          if (/^(?:tmp-[0-9a-f-]{36}|[a-f0-9]{64})$/.test(id) && !keep.has(id)) unlinkSync(join(base, id));
      for (const key of memory.keys()) if (!keep.has(key)) memory.delete(key);
    },
  };
}
