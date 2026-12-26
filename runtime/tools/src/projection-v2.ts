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
/** Rehydrate just the last completed batch before context accounting. Never overwrite the journal. */
export function project(
  catalog: object,
  history: HistoryEntry[],
  runId: string,
  intents: readonly ToolIntent[],
) {
  const map = scopes.get(catalog);
  if (!map || !intents.length) return history;
  const out = history.slice();
  let i = history.length - 1;
  while (i >= 0 && history[i]?.runId === runId && history[i]?.message.role === 'user') i--;
  for (let j = intents.length - 1; j >= 0; j--, i--) {
    const item = history[i],
      t = intents[j];
    if (!item || item.runId !== runId || item.message.role !== 'tool' || !t) break;
    const read = map.get(t.call.name);
    if (!read || !t.result?.digest || !t.operationId || t.result.status !== 'ok') continue;
    ensure(
      t.state === 'settled' &&
        t.result.effect !== 'unknown' &&
        item.message.callId === t.call.id &&
        JSON.parse(item.message.content).digest === t.result.digest,
      'CORRUPT',
    );
    const value = read({ key: t.key, operationId: t.operationId, digest: t.result.digest });
    if (value === undefined) continue;
    ensure(
      typeof value === 'string' && value.isWellFormed() && new TextEncoder().encode(value).length <= 60000,
      'LIMIT',
    );
    const projected = JSON.stringify({ ...t.result, untrustedData: value });
    ensure(new TextEncoder().encode(projected).length <= 65536, 'LIMIT');
    assertSafe(value);
    out[i] = {
      runId,
      message: { ...item.message, content: projected },
    };
  }
  return out;
}
