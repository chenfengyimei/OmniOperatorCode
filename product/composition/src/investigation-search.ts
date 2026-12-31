import type { FileEntry } from '@omnioperator/cp-core';
import { setImmediate } from 'node:timers/promises';
import { prefix } from './team-tasks.js';

// This is a bounded view of the owner's sealed input. Do not split a
// multi-megabyte file into an array of strings or open a workspace path.
export async function investigationSearch(
  base: readonly FileEntry[],
  files: readonly string[],
  signal: AbortSignal,
  live: () => boolean,
  query?: string,
) {
  signal.throwIfAborted();
  if (!live()) return { lines: [], incomplete: true };
  const allowed = new Set(files);
  const needle = query && new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
  const lines: string[] = [];
  let size = 0;
  let incomplete = false;
  let scanned = 0;
  for (const [file, text] of base) {
    if (!allowed.has(file)) continue;
    let start = 0;
    for (let number = 1; start <= text.length; number++) {
      const end = text.indexOf('\n', start);
      const line = text.slice(start, end < 0 ? undefined : end);
      start += line.length + 1;
      scanned += line.length + 1;
      if (scanned >= 1024 * 1024) {
        scanned = 0;
        await setImmediate(undefined, { signal });
        if (!live()) return { lines, incomplete: true };
      }
      const index = needle ? line.search(needle) : 0;
      if (index < 0) continue;
      // Keep the hit, not just the first 800 characters of a minified line.
      let left = line.length <= 800 ? 0 : Math.max(0, index - 160);
      if (left && (line.charCodeAt(left) & 0xfc00) === 0xdc00) left--;
      const part = prefix(line.slice(left, left + 800), 800);
      const match = file + ':' + number + ' ' + (left ? '…' : '') + part;
      if (part.length < line.length) incomplete = true;
      size += match.length + 1;
      if (size > 4051) return { lines, incomplete: true };
      lines.push(match);
    }
  }
  return { lines, incomplete };
}
