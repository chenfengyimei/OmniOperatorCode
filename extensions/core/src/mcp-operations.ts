// For the lifetime of a connection keep every used key, but retain only a
// bounded set of completed response bodies. Never evict pending work.
type Entry = { fingerprint: string; response?: Promise<string> };

export function operations() {
  const seen = new Map<string, Entry>();
  const completed = new Set<Entry>();
  return {
    run(key: string, fingerprint: string, send: () => Promise<string>) {
      const prior = seen.get(key);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw Error('CONFLICT');
        if (!prior.response) throw Error('STALE');
        return prior.response;
      }
      const entry: Entry = { fingerprint };
      seen.set(key, entry);
      const response = send();
      entry.response = response;
      const settle = () => {
        if (seen.get(key) !== entry) return;
        completed.add(entry);
        if (completed.size > 4096) {
          const oldest = completed.values().next().value;
          if (oldest) {
            completed.delete(oldest);
            delete oldest.response;
          }
        }
      };
      response.then(settle, settle);
      return response;
    },
    clear() {
      seen.clear();
      completed.clear();
    },
  };
}
