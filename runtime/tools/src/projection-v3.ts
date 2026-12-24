import { ensure, type HistoryEntry, type ToolIntent } from '@omnioperator/rt-contracts';
import { project } from './projection-v2.js';

/** Materialize only this run's verified exchanges, newest first, before RT09 context selection. */
export function projectRun(
  catalog: object,
  history: HistoryEntry[],
  runId: string,
  intents: readonly ToolIntent[],
  visible: readonly string[],
  availableBytes: number,
): HistoryEntry[] {
  ensure(Number.isSafeInteger(availableBytes) && availableBytes >= 0, 'CONTEXT');
  const allowed = new Set(visible);
  const paired: { index: number; item: HistoryEntry; intent: ToolIntent }[] = [];
  const keys = new Set<string>();
  let next = 0;
  // Validate every pair before asking a materializer for any bytes. IDs can repeat across batches.
  for (let i = 0; i < history.length; i++) {
    const item = history[i];
    if (item?.runId !== runId) continue;
    const m = item.message;
    ensure(m.role !== 'tool', 'CORRUPT');
    if (!m.calls) continue;
    ensure(m.role === 'assistant', 'CORRUPT');
    for (const call of m.calls) {
      const intent = intents[next++],
        result = history[++i];
      ensure(
        intent &&
          !keys.has(intent.key) &&
          intent.state === 'settled' &&
          intent.call.name === call.name &&
          intent.call.id === call.id &&
          intent.call.arguments === call.arguments &&
          intent.result?.callId === call.id &&
          intent.result.effect !== 'unknown' &&
          result?.runId === runId &&
          result.message.role === 'tool' &&
          result.message.callId === call.id &&
          result.message.content === JSON.stringify(intent.result),
        'CORRUPT',
      );
      keys.add(intent.key);
      if (allowed.has(call.name)) paired.push({ index: i, item: result, intent });
    }
  }
  ensure(next === intents.length, 'CORRUPT');
  const out = history.slice();
  const encoder = new TextEncoder();
  let remaining = availableBytes;
  for (const { index, item, intent } of paired.reverse()) {
    if (!remaining) break;
    // Reuse the V2 reader so expiry, revocation, digest and per-result caps cannot diverge.
    const [projected] = project(catalog, [item], runId, [intent]);
    if (!projected || projected === item) continue;
    const size = encoder.encode(JSON.stringify(projected.message)).length;
    if (size > remaining) continue;
    out[index] = projected;
    remaining -= size;
  }
  return out;
}
