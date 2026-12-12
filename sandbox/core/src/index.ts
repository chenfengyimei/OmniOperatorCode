import { fail, ok, type Result, type Signal } from '@omnioperator/protocols';
import type { Handle, Report, Evidence } from '@omnioperator/sb-contracts';

export interface Operations {
  run(signal: Signal, cancelled: () => boolean): Promise<Result<Report>>;
  cancel(): Promise<Result<void>>;
  dispose(): Promise<Result<Evidence>>;
}
type Environment = {
  operations: Operations;
  cancelled: boolean;
  running?: Promise<Result<Report>>;
  stopping?: Promise<Result<void>>;
  disposed?: Promise<Result<Evidence>> | undefined;
};

/** The SB05 transitions themselves are persisted by the host. These opaque references are never restored. */
export class Environments {
  #entries = new WeakMap<Handle, Environment>();
  #active = new Set<Handle>();
  #creating = new Set<Promise<Result<Handle>>>();
  #closed = false;
  get closed() {
    return this.#closed;
  }
  get size() {
    return this.#active.size + this.#creating.size;
  }
  async create(factory: () => Promise<Result<Operations>>): Promise<Result<Handle>> {
    if (this.#closed) return fail('CLOSED');
    const pending = Promise.resolve().then(async (): Promise<Result<Handle>> => {
      if (this.#closed) return fail('CLOSED');
      try {
        const next = await factory();
        if (!next.ok) return next;
        const handle = Object.freeze({}) as Handle;
        this.#entries.set(handle, { operations: next.value, cancelled: false });
        this.#active.add(handle);
        return this.#closed ? fail('CLOSED') : ok(handle);
      } catch {
        return fail('UNKNOWN');
      }
    });
    this.#creating.add(pending);
    try {
      return await pending;
    } finally {
      this.#creating.delete(pending);
    }
  }
  async execute(h: Handle, signal: Signal): Promise<Result<Report>> {
    const entry = this.#entries.get(h);
    if (!entry) return fail('DENIED');
    if (this.#closed) return fail('CLOSED');
    if (entry.running || entry.cancelled) return fail('CONFLICT');
    const cancelled = () => entry.cancelled || this.#closed || signal.aborted;
    entry.running = Promise.resolve()
      .then(() => entry.operations.run(signal, cancelled))
      .catch(() => fail('UNKNOWN'));
    return entry.running;
  }
  async cancel(h: Handle): Promise<Result<void>> {
    const entry = this.#entries.get(h);
    if (!entry) return fail('DENIED');
    entry.cancelled = true;
    entry.stopping ??= Promise.resolve()
      .then(() => entry.operations.cancel())
      .catch(() => fail('BLOCKED'));
    return entry.stopping;
  }
  async destroy(h: Handle): Promise<Result<Evidence>> {
    const entry = this.#entries.get(h);
    if (!entry) return fail('DENIED');
    entry.disposed ??= this.#dispose(h, entry);
    const result = await entry.disposed;
    if (!result.ok) entry.disposed = undefined;
    return result.ok ? ok(structuredClone(result.value)) : result;
  }
  async #dispose(h: Handle, entry: Environment): Promise<Result<Evidence>> {
    await this.cancel(h);
    if (entry.running) await entry.running;
    try {
      const proof = await entry.operations.dispose();
      if (!proof.ok || !proof.value.stopped) return fail('BLOCKED');
      this.#active.delete(h);
      return proof;
    } catch {
      return fail('BLOCKED');
    }
  }
  async close(): Promise<Result<void>> {
    this.#closed = true;
    await Promise.all(this.#creating);
    const results = await Promise.all([...this.#active].map((h) => this.destroy(h)));
    return results.every((r) => r.ok) && this.size === 0 ? ok(undefined) : fail('BLOCKED');
  }
}
