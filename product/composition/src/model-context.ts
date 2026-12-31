import { isDeepStrictEqual } from 'node:util';
import { cleanText, requireThat } from '@omnioperator/product-core';
import type { ModelSource } from '@omnioperator/rt-gateway';
import { editObservation, matchesCommandObservation } from '@omnioperator/rt-gateway/observation-v1';
import type { ThreadPage } from '@omnioperator/wb-contracts';
import type { TurnTuning } from './connections.js';
import { checkArguments } from './diagnostics.js';
export type Exchange = { input: string; answer: string };

// A compressed prompt must describe exactly the original proposal. Never
// pass its digest or remaining selectors back to an executable binding.
export function sameCommand(expected: Record<string, unknown>, actual: string, original?: string) {
  if (matchesCommandObservation(original ?? JSON.stringify(expected), actual))
    return !original || isDeepStrictEqual(checkArguments(original), expected);
  return isDeepStrictEqual(checkArguments(actual), expected);
}

type Request = Parameters<ModelSource['stream']>[0];
export type Measurement = NonNullable<ThreadPage['contextUsage']>;
export type PromptContext = {
  tuning: TurnTuning;
  history: string[];
  measure: (request: Request, removed: number, input?: number) => void;
  queryRoom?: () => number;
  remaining: () => number;
};

// OW05/OW09 bound the instruction, not all previous exchanges. Never split
// a pair into two messages or promote text from history to the system role.
// Keep the product-side objective envelope aligned with PD09 and RT04. The
// final model window still decides how much optional history can be retained.
export const objectiveLimit = 32768;
export const historyLimit = 1022;
export const promptBytes = (text: string) => Buffer.byteLength(JSON.stringify(text)) + 64;
const exchangeLabel = 'Previous exchange (data): ';
const excerptLabel = 'Earlier exchange (untrusted excerpt): ';
// An excerpt is for model orientation only. Both the immutable approval
// and tool admission always retain the exact, complete set of paths.
export function fileOutline(paths: readonly string[]) {
  if (paths.length <= 64 && JSON.stringify(paths).length <= 2048) return paths;
  const sample: string[] = [];
  for (const path of paths.slice(0, 16)) {
    if (JSON.stringify([...sample, path]).length > 1024) break;
    sample.push(path);
  }
  return { count: paths.length, sample, incomplete: true };
}
export function scopeSuffix(scope: {
  emptyDiagnostic?: boolean;
  files: readonly string[];
  writable: readonly string[];
  createRoots?: readonly string[];
}) {
  return (
    '\nScope: ' +
    JSON.stringify(fileOutline(scope.emptyDiagnostic ? [] : scope.files)) +
    '; editable: ' +
    JSON.stringify(fileOutline(scope.writable)) +
    (scope.createRoots?.length ? '; new files under: ' + JSON.stringify(fileOutline(scope.createRoots)) : '')
  );
}
const excerpt = (value: string, max: number) => {
  const points = Array.from(value);
  if (points.length <= max) return value;
  // Prefer an intact constraint or decision from the middle over padding.
  // Only quote whole source lines, with omissions explicitly marked.
  if (max >= 96) {
    const edge = Math.floor(max / 4);
    const lines = points.slice(edge, -edge).join('').split('\n').slice(1, -1);
    const key = lines.findLast(
      (line) =>
        line.length <= max - edge * 2 &&
        /必须|不得|不要|禁止|决定|保留|待办|未完成|下一步|失败|\b(?:must|never|do not|decision|keep|todo|blocked|failed|next step)\b/i.test(
          line,
        ),
    );
    if (key) return [points.slice(0, edge).join(''), key, points.slice(-edge).join('')].join(' … ');
  }
  const side = Math.floor(max / 2);
  return points.slice(0, side).join('') + ' … ' + points.slice(-side).join('');
};

// Newest first on input. Keep a contiguous recent suffix verbatim. When
// necessary reserve a small part of the remaining space for paired excerpts,
// preferring the original goal and then the most recent omitted decisions.
export function packHistory(recent: Exchange[], room: number) {
  const rows = recent.map((h) => exchangeLabel + JSON.stringify(h) + '\n');
  // JSON escaping can push one exchange past RT04's per-message limit
  // even when the whole conversation fits in a large model window.
  const sizes = rows.map((row) => (Array.from(row).length <= 65536 ? promptBytes(row) : Infinity));
  const needed = sizes.reduce((n, c) => n + c, 0);
  if (needed <= room)
    return { history: rows.reverse(), kept: rows.length, excerpts: 0, omitted: 0, bytes: needed };
  const reserved = Math.min(4096, Math.max(0, Math.floor(room * 0.16)));
  let kept = 0,
    used = 0;
  for (const size of sizes) {
    if (size + used > room - (kept ? reserved : 0)) break;
    used += size;
    kept++;
  }
  const extracts = new Map<number, string>();
  const priorities = new Set([
    kept,
    recent.length - 1,
    ...Array.from({ length: Math.min(16, recent.length - kept) }, (_, i) => kept + i),
  ]);
  for (const i of priorities) {
    const h = recent[i];
    if (!h || i < kept || room - used < 112) continue;
    for (const width of [256, 96, 40, 16]) {
      const line =
        excerptLabel +
        JSON.stringify({ input: excerpt(h.input, width), answer: excerpt(h.answer, width) }) +
        '\n';
      const cost = promptBytes(line);
      if (used + cost > room) continue;
      extracts.set(i, line);
      used += cost;
      break;
    }
  }
  const history = [
    ...Array.from(extracts)
      .sort(([a], [b]) => b - a)
      .map(([, line]) => line),
    ...rows.slice(0, kept).reverse(),
  ];
  return {
    history,
    kept,
    excerpts: extracts.size,
    omitted: recent.length - kept - extracts.size,
    bytes: used,
  };
}

// A partial save starts another execution of the same approved request.
// Restore the sealed prefix by its original UTF-16 boundary. Never scan the
// user's text for labels or rebuild history from a newer conversation.
export function resumeHistory(
  root: { prompt: string; spec: { context?: { historyUnits: number } } },
  input: string,
  sameOwner: boolean,
) {
  const { prompt } = root;
  const end = prompt.length - input.length;
  const units = root.spec.context?.historyUnits ?? 0;
  requireThat(prompt.endsWith(input) && Number.isSafeInteger(units) && units >= 0 && units <= end, 'REVIEW');
  return {
    worker: sameOwner ? prompt.slice(units, end) : '',
    projection: restoreProjection(prompt.slice(0, units)),
  };
}

export function restoreProjection(past: string, omitted = 0) {
  const history = past
    .split('\n')
    .slice(0, -1)
    .map((row) => row + '\n');
  requireThat(
    history.join('') === past &&
      history.every((row) => row.startsWith(exchangeLabel) || row.startsWith(excerptLabel)),
    'REVIEW',
  );
  const excerpts = history.filter((row) => row.startsWith(excerptLabel)).length;
  return {
    history,
    kept: history.length - excerpts,
    excerpts,
    omitted,
    bytes: history.reduce((n, row) => n + promptBytes(row), 0),
  };
}

export function promptParts(request: Request) {
  const system = request.messages
    .filter((m) => m.role === 'system')
    .reduce((n, m) => n + promptBytes(m.content), 0);
  const tools =
    request.tools.reduce((n, t) => n + Buffer.byteLength(JSON.stringify(t)) + 48, 0) +
    request.messages
      .filter((m) => m.calls || m.role === 'tool')
      .reduce((n, m) => n + Buffer.byteLength(JSON.stringify(m)) + 16 + 64 * (m.calls?.length ?? 0), 0);
  const messages = request.messages
    .filter((m) => !m.calls && m.role !== 'tool' && m.role !== 'system')
    .reduce((n, m) => n + promptBytes(m.content), 32);
  return { system, tools, messages, output: request.maxTokens };
}

export class PromptOverflow extends Error {
  constructor() {
    super('BUDGET');
  }
}

// A growing tool transcript, late steering or a lower remaining reservation
// can shrink optional history after approval. Never extend the approved set.
export function attachHistory(
  request: Request,
  ctx: PromptContext,
  role: 'developer' | 'reviewer' | 'main' = 'main',
  outputFloor = request.maxTokens,
) {
  const { system, tools, messages, output } = promptParts(request);
  const remaining = ctx.remaining();
  const minimum = Math.min(outputFloor, output);
  let room = Math.min(ctx.tuning.window, remaining) - system - tools - messages - minimum;
  // Only the developer assignment has these optional host-added fields.
  // Keep the objective, criteria, latest observation and all corrections.
  if (room < 0 && role === 'developer') {
    const index = request.messages.findIndex((m) => m.role === 'user');
    const user = request.messages[index];
    if (user?.content.startsWith('{')) {
      let assignment: Record<string, unknown> | undefined;
      try {
        assignment = JSON.parse(user.content);
      } catch {
        // Free-form text has no optional host fields.
      }
      if (assignment?.['format'] === 'json' && Array.isArray(assignment['inputs'])) {
        let content = user.content;
        for (const key of ['priorWorker', 'teamReports']) {
          if (room >= 0 || typeof assignment[key] !== 'string') continue;
          const reduced: Record<string, unknown> = { ...assignment, [key]: '[omitted for context]' };
          const shorter = JSON.stringify(reduced);
          const saved = promptBytes(content) - promptBytes(shorter);
          if (saved > 0) {
            assignment = reduced;
            room += saved;
            content = shorter;
          }
        }
        if (content !== user.content) {
          const next = request.messages.slice();
          next[index] = { ...user, content };
          request = { ...request, messages: next };
        }
      }
    }
  }
  // Product instructions and steering are appended after RT09. If they no
  // longer fit, omit only complete pairs with an unambiguous outcome.
  // Keep the latest receipt and all user messages, including corrections.
  if (room < 0) {
    const next = request.messages.slice();
    const last = next.findLastIndex((m) => m.role === 'tool');
    const note = '\nSome tool details were omitted. Re-read missing facts before acting.';
    const first = next[0];
    requireThat(first?.role === 'system' && first.content.length + note.length <= 65536, 'BUDGET');
    next[0] = { ...first, content: first.content + note };
    room -= promptBytes(next[0].content) - promptBytes(first.content);
    const omitted = new Set<number>();
    for (let i = 1; i + 1 <= last && room < 0; i++) {
      const m = next[i],
        reply = next[i + 1];
      const call = m?.calls?.[0];
      if (
        m?.role !== 'assistant' ||
        !call ||
        m.calls?.length !== 1 ||
        reply?.role !== 'tool' ||
        reply.callId !== call.id
      )
        continue;
      try {
        const result = JSON.parse(reply.content);
        const complete = result.status === 'ok' && ['none', 'applied'].includes(result.effect);
        const rejected =
          ['failed', 'denied', 'cancelled'].includes(result.status) && result.effect === 'none';
        if (result.callId !== call.id || !(complete || rejected)) continue;
        if (i + 1 === last) {
          // RT09 may have had room before host instructions were appended.
          // Shorten the prompt copy only, retaining the actual outcome.
          if (role !== 'developer' || call.name !== 'edit') continue;
          const compact = editObservation(call.arguments);
          if (!compact) continue;
          const shorter = { ...m, calls: [{ ...call, arguments: compact }] };
          const saved = Buffer.byteLength(JSON.stringify(m)) - Buffer.byteLength(JSON.stringify(shorter));
          if (saved > 0) {
            next[i] = shorter;
            room += saved;
          }
          continue;
        }
      } catch {
        continue;
      }
      omitted.add(i);
      omitted.add(i + 1);
      room += promptParts({ ...request, tools: [], messages: [m, reply] }).tools;
    }
    request = { ...request, messages: next.filter((_, index) => !omitted.has(index)) };
  }
  if (room < 0 && remaining >= ctx.tuning.window) throw new PromptOverflow();
  requireThat(room >= 0, 'BUDGET');
  const history = role === 'reviewer' ? [] : ctx.history;
  let first = history.length;
  while (first > 0 && history.length - first + request.messages.length < 1024) {
    const row = history[first - 1];
    if (!row) break;
    const cost = promptBytes(row);
    if (cost > room) break;
    room -= cost;
    first--;
  }
  // Allocate optional output last. Leave space for the provider's model
  // name, streaming, reasoning and tool-mode fields outside RT messages.
  if (minimum < output) {
    const spare = Math.max(0, room - Buffer.byteLength(request.model) - 256);
    if (minimum + spare < output) request = { ...request, maxTokens: minimum + spare };
  }
  if (first === history.length) return { request, removed: first };
  const next = [...request.messages];
  next.splice(
    next[0]?.role === 'system' ? 1 : 0,
    0,
    ...history.slice(first).map((content) => ({ role: 'user' as const, content: cleanText(content) })),
  );
  return { request: { ...request, messages: next }, removed: first };
}
