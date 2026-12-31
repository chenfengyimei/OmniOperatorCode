import { requireThat } from '@omnioperator/product-core';
import type { ModelSource } from '@omnioperator/rt-gateway';
import { mainQueryToolNames } from './agent-capabilities.js';
import { promptParts } from './model-context.js';

type QueryRequest = Parameters<ModelSource['stream']>[0];
type Message = QueryRequest['messages'][number];
type QueryCall = NonNullable<Message['calls']>[number];
const names: Set<string> = new Set(mainQueryToolNames);
const omissionReason = 'context_window';
const marker = JSON.stringify({ omitted: true, omissionReason });

// A digest stays for the whole discussion so even an evicted lookup stops a
// loop without a new scan. Only read bodies age out. Write receipts remain
// available for idempotent replies and are pinned in the active transcript.
export function queryReceipts(window: number) {
  const replies = new Map<string, string>();
  const reads = new Map<string, number>();
  let bytes = 0;
  return {
    get: (key: string) => replies.get(key),
    remember(key: string, content: string, read: boolean) {
      replies.set(key, content);
      if (!read) return;
      const size = Buffer.byteLength(content);
      reads.set(key, size);
      bytes += size;
      for (const [id, length] of reads) {
        if (bytes <= window || id === key) break;
        bytes -= length;
        reads.delete(id);
        replies.set(id, marker);
      }
    },
  };
}

export function querySize(request: QueryRequest) {
  const parts = promptParts(request);
  return parts.messages + parts.system + parts.tools + parts.output;
}

// RT06 scopes IDs to one assistant batch. Never use an ID from a later
// batch to complete an earlier one, or drop evidence of a non-query tool.
function* priorBatches(request: QueryRequest) {
  const { messages } = request;
  for (let i = 0; i < messages.length; i++) {
    const assistant = messages[i];
    const calls = assistant?.calls;
    if (assistant?.role !== 'assistant' || !calls?.length || !calls.every((c) => names.has(c.name))) continue;
    const end = i + 1 + calls.length;
    const pending = new Set(calls.map((c) => c.id));
    if (pending.size !== calls.length || end > messages.length || messages[end]?.role === 'tool') continue;
    const replies = messages.slice(i + 1, end);
    if (!replies.every((r) => r.role === 'tool' && r.callId && pending.delete(r.callId))) continue;
    const bytes = promptParts({ ...request, tools: [], messages: [assistant, ...replies] }).tools;
    const readOnly = calls.every((c) => c.name.startsWith('get_') || c.name.startsWith('list_'));
    yield { start: i, end, bytes, readOnly };
    i = end - 1;
  }
}

// promptParts counts tool content inside its serialized message. Account
// for the second layer of escaping, including quoted and non-ASCII rows.
const wireSize = (content: string) => Buffer.byteLength(JSON.stringify(content));
const validSize = (content: string) => content.length <= 65536 || Array.from(content).length <= 65536;

function packPage(content: string, room: number, dropped: boolean) {
  if (!dropped && wireSize(content) <= room && validSize(content)) return content;
  try {
    const page = JSON.parse(content);
    if (page && typeof page === 'object' && !Array.isArray(page)) {
      const prior = dropped ? { earlierBatchesOmitted: true, omissionReason } : {};
      const marked = JSON.stringify({ ...page, ...prior });
      if (wireSize(marked) <= room && validSize(marked)) return marked;
      const rows = page.records;
      if (Array.isArray(rows)) {
        let best = marker;
        // A large directory may contain hundreds of records. Preserve its
        // original cursor and report omissions only on the tool-free answer.
        let low = 0,
          high = rows.length - 1;
        while (low <= high) {
          const n = Math.floor((low + high) / 2);
          const candidate = JSON.stringify({
            ...page,
            ...prior,
            records: rows.slice(0, n),
            omitted: rows.length - n,
            omissionReason,
          });
          if (wireSize(candidate) > room || !validSize(candidate)) high = n - 1;
          else {
            best = candidate;
            low = n + 1;
          }
        }
        return best;
      }
    }
  } catch {
    // An unreadable result cannot supply partial facts.
  }
  return marker;
}

export function fitQueryBatch(
  request: QueryRequest,
  assistant: Message,
  calls: readonly QueryCall[],
  contents: readonly string[],
  window: number,
) {
  return packBatch(request, assistant, calls, contents, window, false);
}

// Keep the catalogue in the quote. Continuing with an abbreviated page
// could skip records at the next cursor. Never discard a write or a mixed
// batch and then let the model act again without its receipt.
export function nextQueryBatch(
  request: QueryRequest,
  assistant: Message,
  calls: readonly QueryCall[],
  contents: readonly string[],
  window: number,
) {
  const next = packBatch(request, assistant, calls, contents, window, true);
  return next.fits ? next.request : undefined;
}

function packBatch(
  request: QueryRequest,
  assistant: Message,
  calls: readonly QueryCall[],
  contents: readonly string[],
  window: number,
  continuing: boolean,
) {
  requireThat(calls.length === contents.length && calls.length > 0, 'INVALID');
  const replies = calls.map((call, i) => ({
    role: 'tool' as const,
    callId: call.id,
    content: contents[i] ?? '',
  }));
  const full = { ...request, messages: [...request.messages, assistant, ...replies] };
  let room = window - querySize(full);
  let count = full.messages.length;
  if (room >= 0 && count <= 1024 && contents.every(validSize))
    return { request: full, omitted: false, fits: true };

  // Remove only complete older batches, oldest first. The latest assistant
  // and every one of its receipts (or explicit markers) are mandatory.
  const remove = new Set<number>();
  const first = replies[0];
  if (continuing && first) {
    if (!contents.every(validSize)) return { request: full, omitted: false, fits: false };
    const page = JSON.parse(first.content);
    if (!page || typeof page !== 'object' || Array.isArray(page))
      return { request: full, omitted: false, fits: false };
    const marked = JSON.stringify({ ...page, earlierBatchesOmitted: true, omissionReason });
    if (!validSize(marked)) return { request: full, omitted: false, fits: false };
    room -= wireSize(marked) - wireSize(first.content);
    first.content = marked;
  }
  for (const { start, end, bytes, readOnly } of priorBatches(request)) {
    if (room >= 0 && count <= 1024) break;
    if (continuing && !readOnly) continue;
    for (let i = start; i < end; i++) remove.add(i);
    room += bytes;
    count -= end - start;
  }
  const messages = request.messages.filter((_, i) => !remove.has(i));
  messages.push(assistant);
  if (continuing) {
    messages.push(...replies);
    return { request: { ...request, messages }, omitted: true, fits: room >= 0 && count <= 1024 };
  }
  // Reserve a reply for every call before spending space on individual
  // rows. A short result can cost less than an omission marker.
  const minimum = replies.map(({ content }, i) =>
    i === 0 && remove.size ? wireSize(marker) : Math.min(wireSize(content), wireSize(marker)),
  );
  for (const [i, reply] of replies.entries()) room += wireSize(reply.content) - (minimum[i] ?? 0);
  for (const [i, reply] of replies.entries()) {
    const budget = room + (minimum[i] ?? 0);
    const content = packPage(reply.content, budget, i === 0 && remove.size > 0);
    messages.push({ ...reply, content });
    room = budget - wireSize(content);
  }
  const packed = { ...request, messages };
  return { request: packed, omitted: true, fits: messages.length <= 1024 && querySize(packed) <= window };
}
