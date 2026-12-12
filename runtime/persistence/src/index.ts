import { type Store, type Journal, type RuntimeEvent, ensure } from '@omnioperator/rt-contracts';
import { verify, page } from './records.js';
export { sqlite } from './sqlite.js';

export function memory(): Store {
  const records = new Map<string, Journal>(),
    log = new Map<string, RuntimeEvent[]>();
  let closed = false;
  const open = () => ensure(!closed, 'CLOSED');
  function write(data: Journal, revision?: number, events: RuntimeEvent[] = []) {
    open();
    const id = data.session.id;
    verify(data, records.get(id), revision, events);
    const next = structuredClone(data),
      tail = structuredClone(events);
    records.set(id, next);
    log.set(id, [...(log.get(id) ?? []), ...tail]);
  }
  return {
    create: (d) => write(d),
    commit: write,
    read(id) {
      open();
      return structuredClone(records.get(id));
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
