import * as P from '@omnioperator/protocols';
import { Signal, safe, take, requireThat } from './context.js';

export class CleanupStack {
  #entries = new Map<string, P.Cleanup>();
  #closing: Promise<void> | undefined;
  get residual() {
    return [...this.#entries.keys()].reverse();
  }
  own(id: string, cleanup: P.Cleanup) {
    if (!P.validate('Id', id).ok || typeof cleanup !== 'function') return P.fail('INVALID');
    if (this.#entries.has(id)) return P.fail('CONFLICT');
    if (this.#entries.size >= 256) return P.fail('LIMIT');
    this.#entries.set(id, cleanup);
    return P.ok(undefined);
  }
  drain() {
    this.#closing ??= Promise.resolve()
      .then(async () => {
        for (const id of this.residual) {
          try {
            const cleanup = this.#entries.get(id);
            if (!cleanup || !(await cleanup()).ok) return;
          } catch {
            return;
          }
          this.#entries.delete(id);
        }
      })
      .finally(() => {
        this.#closing = undefined;
      });
    return this.#closing;
  }
}
export interface Startup {
  bootId: string;
  clock: P.Clock;
  budget: number;
  open(life: Lifecycle): P.Reply<void>;
  recover(): P.Reply<void>;
  ready(): void;
  drain(): void;
  stats(): Pick<P.Health, 'blocked' | 'active' | 'admitting'>;
}
export class Lifecycle implements P.Lifecycle {
  readonly #ports: Startup;
  readonly #stack = new CleanupStack();
  #state: P.LifecycleState = 'new';
  #opening: Promise<P.Result<P.Health>> | undefined;
  #closing: Promise<void> | undefined;
  constructor(ports: Startup) {
    this.#ports = ports;
  }
  #move(next: P.LifecycleState) {
    take(P.transition('p05', this.#state, next));
    this.#state = next;
  }
  own(id: string, fn: P.Cleanup) {
    return ['opening', 'recovering', 'ready'].includes(this.#state)
      ? this.#stack.own(id, fn)
      : P.fail('CLOSED');
  }
  health() {
    return safe(() => {
      const { admitting, blocked, active } = this.#ports.stats();
      return take(
        P.validate('Health', {
          bootId: this.#ports.bootId,
          state: this.#state,
          admitting: this.#state === 'ready' && admitting,
          active,
          blocked,
        }),
      );
    });
  }
  async start(): P.Reply<P.Health> {
    if (this.#state !== 'new')
      return P.fail(
        this.#state === 'ready'
          ? 'CONFLICT'
          : this.#state === 'recovering' || this.#state === 'opening'
            ? 'BUSY'
            : 'CLOSED',
      );
    this.#move('opening');
    this.#opening = Promise.resolve()
      .then(() => this.#init())
      .catch(() => P.fail('INTERNAL'));
    const result = await this.#opening;
    this.#opening = undefined;
    if (!result.ok) await this.close();
    return result;
  }
  async #init(): P.Reply<P.Health> {
    const opened = await this.#ports.open(this);
    if (!opened.ok) return opened;
    const move = safe(() => {
      requireThat(this.#state === 'opening', 'CLOSED');
      this.#move('recovering');
    });
    if (!move.ok) return move;
    const recovered = await this.#ports.recover();
    if (!recovered.ok) return recovered;
    if (this.#state !== 'recovering') return P.fail('CLOSED');
    this.#move('ready');
    this.#ports.ready();
    return this.health();
  }
  async close(budget = this.#ports.budget): P.Reply<P.CloseReport> {
    if (!P.validate('Nat', budget).ok) return P.fail('INVALID');
    const begin = this.#ports.clock.sample().monoMs;
    if (this.#state !== 'closed') {
      if (this.#state !== 'draining') {
        this.#move('draining');
        this.#ports.drain();
      }
      this.#closing ??= Promise.resolve()
        .then(async () => {
          if (this.#opening) await this.#opening;
          await this.#stack.drain();
          if (!this.#stack.residual.length) this.#move('closed');
        })
        .finally(() => {
          this.#closing = undefined;
        });
      if (budget > 0) {
        const signal = new Signal();
        await Promise.race([
          this.#closing,
          this.#ports.clock.waitUntil(begin + Math.min(budget, this.#ports.budget), signal),
        ]);
        signal.abort();
      }
    }
    const residual = this.#stack.residual;
    if (this.#opening && !residual.length) residual.push('opening');
    return P.validate('CloseReport', {
      complete: this.#state === 'closed',
      residual,
      elapsedMs: Math.max(0, this.#ports.clock.sample().monoMs - begin),
    });
  }
}
