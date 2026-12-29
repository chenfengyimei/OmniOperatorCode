import { type FileEntry, hash, replaceExact, textDigest, treeDigest } from '@omnioperator/cp-core';
import { cleanText, requireThat } from '@omnioperator/product-core';
import { fitsEditArguments, maxBuildFileBytes } from './build-files.js';
import type { ModuleRead } from './module-read.js';

export type Join = (
  snapshots: { base: FileEntry[]; current: FileEntry[]; incoming: FileEntry[] },
  authority: {
    current: () => string;
    canRead: () => boolean;
    canChange: (path: string) => boolean;
    approved: () => boolean;
  },
) => { state: 'candidate'; files: FileEntry[] } | { state: 'conflict' };
export type Patch = { file: string; expected: string; before: string; after: string };
// replaceExact already checked uniqueness and line endings on this pinned
// input. Locate that same fragment in the original UTF-8 byte coordinates.
export function locate(patch: Patch, body: string, page: ModuleRead) {
  if (page.digest !== patch.expected) return;
  if (page.total === undefined) return 'visible';
  const lf = patch.before.replaceAll('\r\n', '\n');
  const match = body.includes('\r\n') ? lf.replaceAll('\n', '\r\n') : lf;
  if (page.text.includes(match)) return 'visible';
  const offset = Buffer.from(body).indexOf(match);
  if (offset >= 0) return { offset, limit: Buffer.byteLength(match) };
  return;
}
export function proposal(
  raw: string,
  files: string[],
  base: FileEntry[],
  join: Join,
  limit: { before: number; after: number },
) {
  const value = JSON.parse(raw);
  requireThat(
    typeof value.summary === 'string' &&
      value.summary.length <= 1024 &&
      Array.isArray(value.edits) &&
      value.edits.length > 0 &&
      value.edits.length <= files.length &&
      Object.keys(value).length === 2,
    'INVALID',
  );
  const summary = cleanText(value.summary);
  const allowed = new Set(files);
  const next = new Map(base);
  const edits = new Map<string, Patch>();
  for (const input of value.edits) {
    const { file, before, after } = input;
    const text = next.get(file);
    requireThat(
      allowed.has(file) &&
        !edits.has(file) &&
        typeof text === 'string' &&
        Object.keys(input).length === 3 &&
        typeof before === 'string' &&
        typeof after === 'string' &&
        Array.from(before).length <= limit.before &&
        Array.from(after).length <= limit.after,
      'DENIED',
    );
    const edit = { expected: textDigest(text), before, after };
    // Keep a team proposal executable by the same exact-edit path as a direct
    // Worker call. A larger rewrite must be emitted as sequential edits after
    // fresh reads instead of creating a call that is guaranteed to fail at the
    // runtime boundary.
    requireThat(fitsEditArguments(JSON.stringify({ ...edit, file })), 'BUDGET');
    const updated = replaceExact(text, { path: file, ...edit });
    requireThat(updated.trim() && Buffer.byteLength(updated) <= maxBuildFileBytes, 'BUDGET');
    next.set(file, updated);
    edits.set(file, { ...edit, file });
  }
  const incoming = [...next] as FileEntry[];
  return {
    summary,
    edits,
    merge(current: FileEntry[]) {
      const result = join(
        { base, current, incoming },
        {
          current: () => hash([treeDigest(base), treeDigest(current), treeDigest(incoming)]),
          canRead: () => true,
          canChange: (path) => allowed.has(path),
          approved: () => false,
        },
      );
      requireThat(result.state === 'candidate', 'CONFLICT');
      return result.files;
    },
  };
}
