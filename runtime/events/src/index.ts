import { ensure, type RuntimeEvent } from '@omnioperator/rt-contracts';
export interface Delta {
  runId: string;
  text: string;
}
export type Delivery = { event: RuntimeEvent } | { delta: Delta };
export type Listener = (item: Delivery) => void | Promise<void>;
type Reader = (after: number, limit: number) => RuntimeEvent[];
/** A slow listener retains only its durable cursor and at most one transient fragment. */
export class Feed {
  readonly #listeners = new Set<(delta?: Delta) => void>();
  readonly #read: Reader;
  #closed = false;
  constructor(read: Reader) {
    this.#read = read;
  }
  get size() {
    return this.#listeners.size;
  }
  subscribe(after: number, listener: Listener, onError?: () => void) {
    ensure(!this.#closed, 'CLOSED');
    ensure(this.size < 64, 'LIMIT');
    ensure(Number.isSafeInteger(after) && after >= 0);
    let cursor = after,
      active = true,
      busy = false,
      dirty = false;
    const stop = () => {
      active = false;
      this.#listeners.delete(wake);
    };
    let pending: Delta | undefined;
    const pump = async () => {
      try {
        do {
          dirty = false;
          const page = this.#read(cursor, 32);
          for (const event of page) {
            if (!active || this.#closed) return;
            ensure(event.seq === cursor + 1, 'CORRUPT');
            cursor = event.seq;
            await listener({ event: structuredClone(event) });
          }
          if (page.length === 32) dirty = true;
          if (pending && !dirty && active && !this.#closed) {
            const delta = pending;
            pending = undefined;
            await listener({ delta });
          }
        } while (dirty && active && !this.#closed);
      } catch {
        stop();
        onError?.();
      } finally {
        busy = false;
      }
    };
    const wake = (delta?: Delta) => {
      if (!active || this.#closed) return;
      dirty = true;
      if (delta)
        pending =
          pending?.runId === delta.runId && pending.text.length + delta.text.length <= 65536
            ? { runId: delta.runId, text: pending.text + delta.text }
            : { ...delta };
      if (!busy) {
        busy = true;
        queueMicrotask(() => {
          if (!active || this.#closed) {
            busy = false;
            return;
          }
          void pump().catch(() => {});
        });
      }
    };
    this.#listeners.add(wake);
    wake();
    return stop;
  }
  notify(delta?: Delta) {
    for (const wake of this.#listeners) wake(delta);
  }
  close() {
    this.#closed = true;
    this.#listeners.clear();
  }
}
