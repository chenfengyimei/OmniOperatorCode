import {
  type CapabilityRef,
  type Cleanup,
  type Declaration,
  type Lease,
  type Manifest,
  type PluginFactory,
  type StopProof,
  type Handle,
  type Result,
  type Effect,
  fail,
  ok,
  sameCapability,
  stopped,
  transition,
  validate,
  digest,
} from '@omnioperator/protocols';
import { fixtures, unwrap } from './fixtures.js';
import { localRef } from './controls.js';

export class CleanupProbe {
  #entries = new Map<string, Cleanup>();
  #running: Promise<void> | undefined;
  get residual() {
    return [...this.#entries.keys()].reverse();
  }
  own(id: string, cleanup: Cleanup) {
    if (this.#entries.has(id)) return fail('CONFLICT');
    if (this.#entries.size >= 256) return fail('LIMIT');
    this.#entries.set(id, cleanup);
    return ok(undefined);
  }
  async close(wait = true) {
    if (!this.#running)
      this.#running = this.#drain().finally(() => {
        this.#running = undefined;
      });
    if (wait) await this.#running;
    return validate('CloseReport', { complete: !this.#entries.size, residual: this.residual, elapsedMs: 0 });
  }
  async #drain() {
    for (const key of this.residual) {
      const cleanup = this.#entries.get(key);
      if (!cleanup || !(await cleanup()).ok) return;
      this.#entries.delete(key);
    }
  }
}

const keyOf = (ref: Pick<CapabilityRef, 'name' | 'version'>) => `${ref.name}@${ref.version}`;
function byVersion(a: CapabilityRef, b: CapabilityRef) {
  const right = b.version.split('.').map(Number);
  for (const [i, value] of a.version.split('.').map(Number).entries()) {
    const diff = (right[i] ?? 0) - value;
    if (diff) return diff;
  }
  return 0;
}
export class RegistryProbe {
  #active = new Map<string, CapabilityRef>();
  #highest = new Map<string, number>();
  register(defs: readonly Declaration[]): Result<CapabilityRef[]> {
    if (!defs.length || defs.length > 64) return fail('LIMIT');
    const staged = new Map<string, CapabilityRef>();
    for (const def of defs) {
      const verified = validate('Declaration', def);
      if (!verified.ok) return verified;
      const { name, version } = verified.value;
      const key = keyOf(def);
      if (staged.has(key) || this.#active.has(key)) return fail('CONFLICT');
      if ([...this.#active.values(), ...staged.values()].filter((c) => c.name === name).length >= 16)
        return fail('LIMIT');
      staged.set(key, { name, version, generation: (this.#highest.get(key) ?? 0) + 1 });
    }
    for (const [key, ref] of staged) {
      this.#active.set(key, ref);
      this.#highest.set(key, ref.generation);
    }
    return ok(structuredClone([...staged.values()]));
  }
  removeAll() {
    this.#active.clear();
  }
  discover(granted: readonly CapabilityRef[]) {
    return structuredClone(
      [...this.#active.values()].filter((ref) => granted.some((g) => sameCapability(g, ref))).sort(byVersion),
    );
  }
  resolve(ref: CapabilityRef) {
    const current = this.#active.get(keyOf(ref));
    return current && sameCapability(current, ref) ? ok({ ...current }) : fail('STALE');
  }
}

// One explicitly trusted test factory. No filesystem or module loader.
export class PluginProbe {
  readonly cleanups = new CleanupProbe();
  readonly registry = new RegistryProbe();
  state: 'absent' | 'staging' | 'active' | 'draining' | 'disabled' = 'absent';
  handle: Handle | undefined;
  readonly #digest: string;
  readonly #factory: PluginFactory;
  constructor(plugin: { manifest: Manifest; factory: PluginFactory }) {
    this.#digest = unwrap(digest('plugin.v1', plugin.manifest));
    this.#factory = plugin.factory;
  }
  #move(next: typeof this.state) {
    unwrap(transition('p16', this.state, next));
    this.state = next;
  }
  async stage(manifest: Manifest) {
    if (this.state !== 'absent') return fail('CONFLICT');
    const hash = digest('plugin.v1', manifest);
    if (!hash.ok || this.#digest !== hash.value) return fail('DENIED');
    const checked = validate('Manifest', manifest);
    if (!checked.ok) return checked;
    if (manifest.dependencies.length) return fail('VERSION');
    this.#move('staging');
    const declarations: Declaration[] = [];
    this.handle = localRef<Handle>();
    let result: Result<void>;
    try {
      result = await this.#factory({
        handle: this.handle,
        own: (id, cleanup) => this.cleanups.own(id, cleanup),
        declare: (def) => {
          declarations.push(structuredClone(def));
          return ok(undefined);
        },
      });
    } catch {
      result = fail('INTERNAL');
    }
    const collected = digest('test.defs', declarations);
    if (
      result.ok &&
      (!collected.ok || collected.value !== unwrap(digest('test.defs', checked.value.capabilities)))
    )
      result = fail('DENIED');
    const batch = result.ok ? this.registry.register(declarations) : result;
    if (!batch.ok) {
      await this.unload();
      return batch;
    }
    this.#move('active');
    return ok(undefined);
  }
  allowed(handle: Handle) {
    return this.state === 'active' && handle === this.handle;
  }
  async unload(wait = true) {
    if (this.state === 'absent') return ok([]);
    if (this.state !== 'draining') {
      this.#move('draining');
      this.handle = undefined;
      this.registry.removeAll();
    }
    const report = unwrap(await this.cleanups.close(wait));
    if (report.complete && this.state === 'draining') {
      this.#move('disabled');
      this.#move('absent');
    }
    return ok(report.residual);
  }
}

export class LeaseProbe {
  #current: Lease | undefined;
  #highest = 0;
  slot = false;
  claim(operationId: string) {
    if (this.#current) return fail('BUSY');
    this.#current = { ...fixtures().Lease, operationId, fence: ++this.#highest };
    this.slot = true;
    return ok({ ...this.#current });
  }
  settle(lease: Lease, effect: Effect, proof?: StopProof) {
    const current = this.#current;
    if (
      !current ||
      current.spaceId !== lease.spaceId ||
      current.targetId !== lease.targetId ||
      current.bootId !== lease.bootId ||
      current.operationId !== lease.operationId ||
      current.fence !== lease.fence
    )
      return fail('STALE');
    if (stopped(current, 'memory', proof)) this.slot = false;
    if (this.slot || effect === 'unknown') {
      current.state = 'fenced';
      return fail('BLOCKED');
    }
    this.#current = undefined;
    return ok(undefined);
  }
}
