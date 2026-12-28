import { ensure } from '@omnioperator/rt-contracts';

// Only work which can make progress needs a slot. Workspace ownership,
// metering and the original operation keys survive a yield.
export class WorkerSlots {
  readonly #ceiling: number;
  #limit: number;
  #bound = false;
  readonly #active = new Set<symbol>();
  readonly #waiting = new Map<symbol, () => void>();

  constructor(max?: number) {
    this.#ceiling = max ?? 64;
    this.#limit = max ?? 5;
    ensure(Number.isSafeInteger(this.#ceiling) && this.#ceiling > 0 && this.#ceiling <= 64);
  }

  bind(requested: number) {
    ensure(!this.#bound && !this.#active.size && !this.#waiting.size, 'CONFLICT');
    ensure(Number.isSafeInteger(requested) && requested > 0 && requested <= 64);
    this.#bound = true;
    this.#limit = Math.min(requested, this.#ceiling);
    return this.#limit;
  }

  slot() {
    const token = Symbol();
    const take = (wake?: () => void) => {
      if (this.#active.has(token)) return true;
      if (this.#active.size < this.#limit) {
        this.#active.add(token);
        return true;
      }
      if (wake) this.#waiting.set(token, wake);
      return false;
    };
    return {
      // Preserve synchronous admission for standalone handles. A project
      // already admitted its assignment, so races with wakes must queue.
      admit: () => ensure(this.#bound || take(), 'LIMIT'),
      take,
      release: () => {
        this.#waiting.delete(token);
        if (!this.#active.delete(token)) return;
        const next = this.#waiting.entries().next().value;
        if (!next) return;
        const [reserved, wake] = next;
        this.#waiting.delete(reserved);
        this.#active.add(reserved);
        wake();
      },
    };
  }
}
