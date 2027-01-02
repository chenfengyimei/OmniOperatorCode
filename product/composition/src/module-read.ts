import { type FileEntry, hash, textDigest } from '@omnioperator/cp-core';
import { maxBuildFileBytes } from './build-files.js';
import { isDigest } from './diagnostics.js';
import { checksum } from './link.js';
import { type Motion, prefix } from './team-tasks.js';

export type ModuleRead = {
  file: string;
  digest: string;
  text: string;
  callId: string;
  offset?: number;
  next?: number;
  total?: number;
  partDigest?: string;
};

// A zero-byte page at EOF is not an empty file. CP omits all cursors for a
// full read and binds the text digest to the complete file, not the page.
export function emptyRead(page: ModuleRead) {
  return (
    page.text === '' &&
    page.offset === undefined &&
    page.next === undefined &&
    page.total === undefined &&
    page.partDigest === undefined &&
    page.digest === textDigest('')
  );
}

// CP normalizes an offset inside a UTF-8 character back to its first byte.
// A tiny limit can still return that one complete character. A short page
// caused by the model's window must not authorize the rest of the file.
function range(args: Motion['args'], page: ModuleRead) {
  const { text, offset, next, total, partDigest } = page;
  if (!text.isWellFormed() || text.includes('\0')) return;
  const requested = args['offset'] ?? 0;
  const limit = args['limit'];
  const size = Buffer.byteLength(text);
  if (typeof requested !== 'number') return;
  const first = text.codePointAt(0);
  const width = first === undefined ? 0 : Buffer.byteLength(String.fromCodePoint(first));
  if (typeof limit === 'number' && size > limit && size > width) return;
  const paged = offset !== undefined || next !== undefined || total !== undefined || partDigest !== undefined;
  if (
    paged &&
    (typeof next !== 'number' ||
      typeof total !== 'number' ||
      typeof offset !== 'number' ||
      !isDigest(partDigest) ||
      checksum(text) !== partDigest ||
      size >= total)
  )
    return;
  const end = next ?? size;
  const length = total ?? size;
  const start = end - size;
  if (
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(length) ||
    start < 0 ||
    end > length ||
    length > maxBuildFileBytes ||
    (size === 0 && end !== length) ||
    (offset !== undefined && offset !== start) ||
    start > requested ||
    (requested !== start && requested - start >= width)
  )
    return;
  return { start, end, length, paged };
}

// The accepted input already has a byte snapshot. Keep one lazy fingerprint
// per file, without allocating another entire Buffer for every page.
export function moduleReads(base: FileEntry[], chunks: ReadonlyMap<string, Uint8Array>) {
  const files = new Map(base);
  const digests = new Map<string, string>();
  return (
    issued: { args: Motion['args']; callId: string },
    page: ModuleRead | undefined,
    touched: ReadonlySet<string>,
    versions: ReadonlyMap<string, string>,
  ) => {
    if (!page || page.callId !== issued.callId || page.file !== issued.args['file'] || !isDigest(page.digest))
      return false;
    const window = range(issued.args, page);
    if (!window) return false;
    const { start, end, length, paged } = window;
    if (touched.has(page.file)) {
      // The initial tree is obsolete after an edit or create. CP binds a
      // partial page to the current snapshot and supplies a separate checksum.
      return versions.get(page.file) === page.digest && (paged || textDigest(page.text) === page.digest);
    }
    const original = files.get(page.file);
    if (original === undefined) return false;
    const bytes = chunks.get(hash(['content', page.file]));
    if (!bytes || bytes.byteLength !== length || !Buffer.from(page.text).equals(bytes.subarray(start, end)))
      return false;
    const current = digests.get(page.file) ?? textDigest(original);
    digests.set(page.file, current);
    return page.digest === current;
  };
}

// Provider-side clipping can turn even a complete CP read into a page.
// Cursor offsets refer to bytes in the source, never UTF-16 positions.
export function visibleRead(observed: ModuleRead, units?: number) {
  const { file, text, next, total } = observed;
  if (units === undefined || units >= text.length) return { file, text, next, total };
  const visible = prefix(text, units);
  const size = Buffer.byteLength(text);
  return {
    file,
    text: visible,
    next: (next ?? size) - size + Buffer.byteLength(visible),
    total: total ?? size,
  };
}
