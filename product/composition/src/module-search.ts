import type { Search } from '@omnioperator/cp-contracts';
import { type FileEntry, openTree, textDigest } from '@omnioperator/cp-core';
import { requireThat } from '@omnioperator/product-core';

// This is a navigation request, not an execution capability. Only the
// ordinary CP read can return source text and enable the next exact edit.
export const searchTool = {
  name: 'search',
  description:
    'Find a line in unchanged assigned files and companion tests. Opens a real read at the match. Use the same query and progress.search.cursor for the next line. For changed files use read or bash.',
  parameters: JSON.stringify({
    type: 'object',
    additionalProperties: false,
    properties: {
      kind: { type: 'string', enum: ['text', 'symbol', 'glob', 'regex'] },
      query: { type: 'string', minLength: 1, maxLength: 4096 },
      cursor: { type: 'string', minLength: 1, maxLength: 4096 },
    },
    required: ['kind', 'query'],
  }),
};

export type SearchAction = {
  name: 'search';
  query: Pick<Search, 'kind' | 'query' | 'cursor'>;
  files: string[];
};
export type SearchMatch = { status: 'found'; line: number; cursor?: string };
export type SearchResult = SearchMatch | { status: 'empty' | 'unsupported' | 'stale' | 'repeat' | 'limit' };
export type SearchRead = { result: SearchMatch; digest: string; offset: number; file: string; bytes: Buffer };

export function locateSource(
  run: string,
  owner: string,
  base: FileEntry[],
  touched: ReadonlySet<string>,
  action: SearchAction,
  maximum: number,
): SearchRead | Exclude<SearchResult, SearchMatch> {
  const files = new Set(action.files.filter((f) => !touched.has(f)));
  const entries = base.filter(([f]) => files.has(f));
  if (!entries.length) return { status: action.query.cursor ? 'stale' : 'empty' };
  const tree = openTree(run, owner, entries, (file, write) => !write && files.has(file));
  let page: ReturnType<typeof tree.search>;
  try {
    // CP09 binds the cursor to the execution, owner, exact tree and query.
    page = tree.search({ ...action.query, workspace: run, limit: 1 });
  } catch (error) {
    const reason = error instanceof Error ? error.message : '';
    if (reason === 'STALE') return { status: 'stale' };
    if (reason === 'LIMIT') return { status: 'limit' };
    if (['UNSUPPORTED', 'INVALID', 'DENIED'].includes(reason)) return { status: 'unsupported' };
    throw error;
  }
  const row = page.rows[0];
  if (!row) return { status: 'empty' };
  const text = tree.read(row.path);
  let start = 0;
  for (let line = 1; line < row.line; line++) {
    start = text.indexOf('\n', start) + 1;
    requireThat(start > 0, 'CONFLICT');
  }
  // CP09 counts lines. CP reads use UTF-8 bytes, including CRLF. On a
  // minified line, seek near a literal even beyond the first read window.
  let offset = Buffer.byteLength(text.slice(0, start));
  const bytes = Buffer.from(text);
  if (action.query.kind === 'text') {
    const match = text.indexOf(action.query.query, start);
    requireThat(match >= start, 'CONFLICT');
    offset = Math.max(offset, Buffer.byteLength(text.slice(0, match)) - 64);
    while (offset > 0 && ((bytes[offset] ?? 0) & 0xc0) === 0x80) offset--;
  }
  if (offset > maximum) return { status: 'limit' };
  return {
    file: row.path,
    bytes,
    digest: textDigest(text),
    offset,
    result: { status: 'found', line: row.line, ...(page.cursor && { cursor: page.cursor }) },
  };
}

export function matchesRead(
  selected: SearchRead,
  observed:
    | { file: string; digest: string; next?: number; total?: number; text: string; callId?: string }
    | undefined,
  callId: string,
) {
  if (observed?.callId !== callId || observed.file !== selected.file || observed.digest !== selected.digest)
    return false;
  const end = observed.next ?? selected.bytes.length;
  return (
    (observed.total ?? selected.bytes.length) === selected.bytes.length &&
    end <= selected.bytes.length &&
    end === selected.offset + Buffer.byteLength(observed.text) &&
    selected.bytes.subarray(selected.offset, end).equals(Buffer.from(observed.text))
  );
}
