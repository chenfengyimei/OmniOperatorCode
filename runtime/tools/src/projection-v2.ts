import { structuredPorts } from './parameters.js';
import {
  assertSafe,
  ensure,
  type ToolIntent,
  type HistoryEntry,
  type ToolPort,
} from '@omnioperator/rt-contracts';

export type Projection = (
  ref: Readonly<{ key: string; operationId: string; digest: string }>,
) => string | undefined;
const views = new WeakMap<ToolPort, Projection>(),
  scopes = new WeakMap<object, Map<string, Projection>>();
export function attach(port: ToolPort, read: Projection) {
  ensure(!views.has(port), 'CONFLICT');
  views.set(port, read);
  structuredPorts.add(port);
}
export function connect(catalog: object, bindings: readonly { spec: { name: string }; port: ToolPort }[]) {
  const store = new Map<string, Projection>();
  for (const binding of bindings) {
    const read = views.get(binding.port);
    if (read) store.set(binding.spec.name, read);
  }
  if (store.size) scopes.set(catalog, store);
}
/** Rehydrate the current turn's completed results before context accounting. Never overwrite the journal. */
export function project(
  catalog: object,
  history: HistoryEntry[],
  runId: string,
  intents: readonly ToolIntent[],
) {
  const map = scopes.get(catalog);
  if (!map || !intents.length) return history;
  const out = history.slice();
  // Providers may reuse a call id in a later batch. The journal preserves
  // intent order, including tools without a projection and denied requests.
  let next = 0;
  for (let i = 0; i < history.length; i++) {
    const item = history[i];
    if (item?.runId !== runId || item.message.role !== 'tool') continue;
    const t = intents[next++];
    ensure(t && item.message.callId === t.call.id, 'CORRUPT');
    const read = map.get(t.call.name);
    if (!read || !t.result?.digest || !t.operationId || t.result.status !== 'ok') continue;
    ensure(
      t.state === 'settled' &&
        t.result.effect !== 'unknown' &&
        JSON.parse(item.message.content).digest === t.result.digest,
      'CORRUPT',
    );
    const value = read({ key: t.key, operationId: t.operationId, digest: t.result.digest });
    if (value === undefined) continue;
    ensure(
      typeof value === 'string' && value.isWellFormed() && new TextEncoder().encode(value).length <= 8192,
      'LIMIT',
    );
    assertSafe(value);
    out[i] = {
      runId,
      message: { ...item.message, content: JSON.stringify({ ...t.result, untrustedData: value }) },
    };
  }
  return out;
}
