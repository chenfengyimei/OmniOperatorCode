import {
  validate,
  transition,
  type Lifecycle,
  type Manifest,
  type ExtensionPolicy,
  type PackagePort,
} from '@omnioperator/ex-contracts';
import { digest } from '@omnioperator/protocols';
type RecordEntry = {
  manifest: Manifest;
  life: Lifecycle;
  drain?: Promise<Lifecycle>;
  users: Set<AbortController>;
  waiters: Set<() => void>;
};
function requireAllowed(value: unknown): asserts value {
  if (!value) throw Error('DENIED');
}
export function createExtensionHost(
  policy: ExtensionPolicy,
  now: () => number,
  trusted: (m: Manifest) => boolean,
  cleanup: (id: string, generation: number) => Promise<void>,
) {
  const p = validate('ex08', policy);
  const entries = new Map<string, RecordEntry>();
  const history = new Map<string, string>();
  const get = (id: string) => {
    const e = entries.get(id);
    if (!e) throw Error('NOT_FOUND');
    return e;
  };
  function allowed(m: Manifest) {
    const time = now();
    return (
      Number.isSafeInteger(time) &&
      time >= 0 &&
      p.expires > time &&
      m.kind !== 'external' &&
      (m.kind !== 'mcp' || m.isolation === 'isolated') &&
      p.packages.includes(m.id) &&
      m.permissions.every((k) => p.permissions.includes(k)) &&
      trusted(structuredClone(m)) === true
    );
  }
  function move(e: RecordEntry, state: Lifecycle['state']) {
    transition('PackageState', e.life.state, state);
    e.life.state = state;
    return { ...e.life };
  }
  function registerPackages(raw: Manifest[]) {
    const pending = new Map<string, Manifest>();
    const order: Manifest[] = [];
    for (const item of raw) {
      const m = validate('ex01', item);
      requireAllowed(allowed(m));
      const old = entries.get(m.id),
        hash = digest('ex.manifest', m),
        prior = history.get(m.id + '/' + m.version);
      if (
        !hash.ok ||
        pending.has(m.id) ||
        (old && old.life.state !== 'unloaded') ||
        (prior && prior !== hash.value)
      )
        throw Error('CONFLICT');
      pending.set(m.id, m);
    }
    const visiting = new Set<string>(),
      done = new Set<string>();
    function visit(m: Manifest) {
      if (visiting.has(m.id)) throw Error('CYCLE');
      if (done.has(m.id)) return;
      visiting.add(m.id);
      for (const dep of m.dependencies) {
        const child = pending.get(dep.id),
          e = entries.get(dep.id);
        if (
          (child?.version ?? (e?.life.state === 'unloaded' ? undefined : e?.manifest.version)) !== dep.version
        )
          throw Error('DEPENDENCY');
        if (child) visit(child);
      }
      visiting.delete(m.id);
      done.add(m.id);
      order.push(m);
    }
    for (const m of pending.values()) visit(m);
    const names = new Set<string>();
    for (const m of [...entries.values()]
      .filter((e) => e.life.state !== 'unloaded')
      .map((e) => e.manifest)
      .concat(order)) {
      for (const c of m.contributions) {
        const key = c.kind + '/' + c.name;
        if (names.has(key)) throw Error('CONFLICT');
        names.add(key);
      }
    }
    return order.map((manifest) => {
      const { id, version } = manifest,
        hash = digest('ex.manifest', manifest);
      if (!hash.ok) throw Error('INVALID');
      const e: RecordEntry = {
        manifest,
        life: { id, version, generation: (entries.get(id)?.life.generation ?? 0) + 1, state: 'discovered' },
        users: new Set(),
        waiters: new Set(),
      };
      move(e, 'validated');
      move(e, 'resolved');
      entries.set(id, e);
      history.set(id + '/' + version, hash.value);
      return move(e, 'registered');
    });
  }
  // Registration checked the graph for cycles. Recheck every dependency
  // against live trust, sharing results only within one synchronous visit.
  function dependenciesReady(e: RecordEntry, visited: Map<RecordEntry, boolean>) {
    return e.manifest.dependencies.every((d) => {
      const dependency = entries.get(d.id);
      return dependency?.life.version === d.version && usable(dependency, visited);
    });
  }
  function usable(e: RecordEntry, visited: Map<RecordEntry, boolean>): boolean {
    if (e.life.state !== 'active') return false;
    const prior = visited.get(e);
    if (prior !== undefined) return prior;
    const ready =
      allowed(e.manifest) &&
      dependenciesReady(e, visited) &&
      e.life.state === 'active' &&
      entries.get(e.life.id) === e;
    visited.set(e, ready);
    return ready;
  }
  function active(id: string) {
    const e = get(id);
    requireAllowed(usable(e, new Map()));
    return e;
  }
  const api: PackagePort = {
    registerPackage(m) {
      return registerPackages([m])[0] as Lifecycle;
    },
    enablePackage(id) {
      const e = get(id);
      requireAllowed(allowed(e.manifest));
      requireAllowed(dependenciesReady(e, new Map()));
      if (e.life.state === 'active') return { ...e.life };
      if (e.life.state === 'disabled') e.life.generation++;
      move(e, 'enabled');
      return move(e, 'active');
    },
    async disablePackage(id) {
      const e = get(id);
      if (e.life.state === 'disabled') return { ...e.life };
      if (e.drain) return e.drain;
      for (const other of entries.values())
        if (
          ['active', 'draining'].includes(other.life.state) &&
          other.manifest.dependencies.some((d) => d.id === id)
        )
          throw Error('DEPENDENCY');
      if (e.life.state === 'registered') return move(e, 'disabled');
      if (e.life.state !== 'draining') move(e, 'draining');
      e.drain = Promise.resolve()
        .then(async () => {
          for (const c of e.users) c.abort();
          if (e.users.size) await new Promise<void>((resolve) => e.waiters.add(resolve));
          await cleanup(id, e.life.generation);
          return move(e, 'disabled');
        })
        .finally(() => {
          delete e.drain;
        });
      return e.drain;
    },
  };
  return {
    ...api,
    registerPackages,
    listContributions() {
      const visited = new Map<RecordEntry, boolean>();
      return [...entries.values()]
        .filter((e) => usable(e, visited))
        .flatMap((e) => structuredClone(e.manifest.contributions));
    },
    unloadPackage(id: string) {
      for (const e of entries.values())
        if (e.life.state !== 'unloaded' && e.manifest.dependencies.some((d) => d.id === id))
          throw Error('DEPENDENCY');
      return move(get(id), 'unloaded');
    },
    async use<T>(id: string, generation: number, action: (signal: AbortSignal) => Promise<T>) {
      const e = active(id);
      requireAllowed(e.life.generation === generation);
      const c = new AbortController();
      e.users.add(c);
      try {
        const output = await action(c.signal);
        requireAllowed(active(id) === e && e.life.generation === generation);
        return output;
      } finally {
        e.users.delete(c);
        if (!e.users.size) {
          for (const done of e.waiters) done();
          e.waiters.clear();
        }
      }
    },
  };
}

export * from './skills.js';
export * from './mcp.js';
export * from './http.js';
