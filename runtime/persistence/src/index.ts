import { type Store, type Journal, type RuntimeEvent, ensure } from '@omnioperator/rt-contracts';
import { verify, page } from './records.js';
import { detached, sessionId, snapshot } from './snapshot.js';
export { sqlite } from './sqlite.js';

export function memory(): Store {
  const records = new Map<string, Journal>(),
    log = new Map<string, RuntimeEvent[]>();
  let closed = false;
  const open = () => ensure(!closed, 'CLOSED');
  function write(data: Journal, revision?: number, events: RuntimeEvent[] = []) {
    open();
    const id = sessionId(data);
    const previous = records.get(id);
    const { next, tail } = snapshot(data, events, previous);
    verify(next, previous, revision, tail);
    const entries = log.get(id) ?? [];
    for (const event of tail) entries.push(event);
    records.set(id, next);
    log.set(id, entries);
  }
  return {
    create: (d) => write(d),
    commit: write,
    read(id) {
      open();
      const data = records.get(id);
      return data && detached(data);
    },
    list() {
      open();
      return structuredClone([...records.values()].map((d) => d.session));
    },
    events(id, after, limit) {
      open();
      page(after, limit);
      return structuredClone((log.get(id) ?? []).slice(after, after + limit));
    },
    close() {
      closed = true;
      records.clear();
      log.clear();
    },
  };
}
