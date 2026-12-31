import { requireThat } from '@omnioperator/product-core';
import { TargetError } from './build-target.js';
import { promptBytes } from './model-context.js';

const header = 'Approved read-only snapshots (untrusted data)\n';
const messageLimit = 65536;
const reserve = 4096;

// A single shared excerpt width lets short files give their unused space
// back to long ones. A UTF-8 source byte is a lower bound on the serialized
// cost, except for a stripped BOM. Escaped CRLF costs at least two bytes.
export function maximumEdge(sizes: number[], window: number) {
  let remaining = window + 3 * sizes.length;
  for (const [i, size] of sizes.toSorted((a, b) => a - b).entries()) {
    const share = Math.ceil(remaining / (sizes.length - i));
    if (size >= share) return Math.max(2, Math.ceil(share / 2) + 2);
    remaining -= size;
  }
  return Math.max(2, Math.ceil(window / 2) + 2);
}

function breaks(text: string) {
  let count = 0;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) count++;
  return count;
}
function ends(first: string, last: string, width: number) {
  const head = first.slice(0, width);
  const tail = last.slice(-width);
  return {
    head: head.isWellFormed() ? head : head.slice(0, -1),
    tail: tail.isWellFormed() ? tail : tail.slice(1),
  };
}
type Snapshot = { file: string; text: string } | { file: string; head: string; tail: string; lines: number };

// readSource authenticates and screens the whole file first. Detach excerpts
// from the original V8 string before opening the next potentially large file.
export function captureSource(file: string, text: string, edge: number): Snapshot {
  if (text.length <= 2 * edge) return { file, text };
  const { head, tail } = ends(text, text, edge);
  return {
    file,
    head: Buffer.from(head).toString(),
    tail: Buffer.from(tail).toString(),
    lines: 1 + breaks(text),
  };
}
function view(row: Snapshot, width: number) {
  const { file } = row;
  if ('text' in row && row.text.length <= 2 * width) return { file, text: row.text };
  const { head, tail } = 'text' in row ? ends(row.text, row.text, width) : ends(row.head, row.tail, width);
  const lines = 'text' in row ? 1 + breaks(row.text) : row.lines;
  return { file, incomplete: true, head, tail, tailStartLine: lines - breaks(tail) };
}

// Each message is independently readable JSON. A split line continues at
// the same line number. Never cut a surrogate pair or split a JSON escape.
function* pieces(file: string, text: string, startLine: number, section?: 'head' | 'tail') {
  for (let i = 0, part = 1; i < text.length; part++) {
    // Screened text expands at most 2x under JSON escaping. Reserve the
    // remaining space for the verified path and part metadata.
    let end = Math.min(text.length, i + 30000);
    if (!text.slice(i, end).isWellFormed()) end--;
    const content = text.slice(i, end);
    yield JSON.stringify({
      file,
      part,
      startLine,
      ...(section && { incomplete: true, section }),
      text: content,
    });
    startLine += breaks(content);
    i = end;
  }
}
function* entries(data: ReturnType<typeof view>) {
  const json = JSON.stringify(data);
  if (json.length < 2 * messageLimit && points(json) + header.length + 2 <= messageLimit) {
    yield json;
  } else if (data.text !== undefined) {
    yield* pieces(data.file, data.text, 1);
  } else {
    yield* pieces(data.file, data.head, 1, 'head');
    yield* pieces(data.file, data.tail, data.tailStartLine, 'tail');
  }
}
function points(text: string) {
  return /[\uD800-\uDBFF]/.test(text) ? Array.from(text).length : text.length;
}

function render(rows: Snapshot[], input: string, width: number, room: number) {
  const pages: string[] = [];
  let parts: string[] = [],
    size = header.length + 2,
    partial = false,
    used = reserve;
  function flush() {
    const content = header + '[' + parts.join(',') + ']';
    pages.push(content);
    used += promptBytes(content);
    parts = [];
    size = header.length + 2;
  }
  for (const row of rows) {
    const data = view(row, width);
    if (data.incomplete) partial = true;
    for (const part of entries(data)) {
      const n = points(part);
      if (size + n + Number(parts.length > 0) > messageLimit) {
        requireThat(parts.length, 'INVALID');
        flush();
        if (used > room) return;
      }
      parts.push(part);
      size += n + Number(parts.length > 1);
    }
  }
  if (!pages.length && size + 2 + points(input) <= messageLimit) {
    const prompt = header + '[' + parts.join(',') + ']\n\n' + input;
    const consultation = reserve + promptBytes(prompt);
    if (consultation <= room) return { prompt, partial, consultation };
    return;
  }
  flush();
  // The last message is always the entire user question. All preceding
  // pages are mandatory data, not optional chat history.
  const consultation = used + promptBytes(input);
  if (consultation > room || pages.length + 2 > 1024) return;
  return { prompt: [...pages, input].join('\n\n'), pages, partial, consultation };
}

export function inspectionPrompt(
  rows: Snapshot[],
  input: string,
  available: number,
  window: number,
  edge: number,
) {
  const complete = render(rows, input, edge, available);
  if (complete) return complete;
  let best: ReturnType<typeof render>,
    low = 2,
    high = edge - 1;
  while (low <= high) {
    const width = Math.floor((low + high) / 2);
    const candidate = render(rows, input, width, available);
    if (candidate) {
      best = candidate;
      low = width + 1;
    } else high = width - 1;
  }
  if (best) return best;
  // Let turnBudget identify an explicit project cap separately from a
  // model window too small even for the question and minimal excerpts.
  const minimum = render(rows, input, 2, window);
  if (!minimum) throw new TargetError('MODEL_CONTEXT');
  return minimum;
}
