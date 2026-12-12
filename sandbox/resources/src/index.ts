import { fail, ok, type Result } from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';

export type Mode = 'enforced' | 'monitored' | 'unsupported';
export type Enforcement = Partial<Record<keyof S.Budget, Mode>>;
const amounts = ['cpuMs', 'memoryBytes', 'scratchBytes', 'processes'] as const;
type Held = { attempt: S.Attempt; budget: S.Budget };
export interface Occupancy {
  readonly concurrent: number;
  readonly memoryBytes: number;
  readonly cpuMs: number;
  readonly processes: number;
  readonly scratchBytes: number;
}

/** Local admission to one physical pool. Logical authority and fencing stay with the issuer. */
export class ResourcePool {
  #maximum: S.Budget;
  #modes: Enforcement;
  #active = new Map<string, Held>();
  constructor(capacity: S.Budget, modes: Enforcement) {
    const parsed = S.validate('sb07', capacity);
    if (!parsed.ok) throw Error('Invalid physical pool capacity');
    this.#maximum = parsed.value;
    this.#modes = { ...modes };
  }
  occupancy(): Occupancy {
    const totals = { concurrent: this.#active.size, memoryBytes: 0, cpuMs: 0, processes: 0, scratchBytes: 0 };
    for (const { budget } of this.#active.values())
      for (const kind of amounts) totals[kind] += budget[kind] ?? 0;
    return totals;
  }
  admit(attempt: S.Attempt, policy: S.Policy, now: number): Result<void> {
    const a = S.validate('sb01', attempt),
      p = S.validate('sb03', policy);
    if (!a.ok || !p.ok || !Number.isSafeInteger(now) || now < 0) return fail('INVALID');
    const hash = S.policyDigest(p.value);
    if (
      !hash.ok ||
      hash.value !== a.value.policyDigest ||
      a.value.targetId !== p.value.workspace.targetId ||
      a.value.backendId !== p.value.backendId ||
      a.value.backendRevision !== p.value.backendRevision
    )
      return fail('DENIED');
    if (now >= a.value.until) return fail('TIMEOUT');
    const budget = p.value.budget,
      cap = this.#maximum,
      used = this.occupancy();
    for (const key of Object.keys(budget) as (keyof S.Budget)[]) {
      if (this.#modes[key] !== 'enforced' || cap[key] === undefined) return fail('ISOLATION');
    }
    for (const kind of amounts) {
      const bound = cap[kind],
        amount = budget[kind];
      if (bound === undefined) continue;
      if (amount === undefined) return fail('ISOLATION');
      if (amount > bound) return fail('LIMIT');
      if (amount > bound - used[kind]) return fail('BUSY');
    }
    if (budget.wallMs > cap.wallMs || budget.outputBytes > cap.outputBytes) return fail('LIMIT');
    if (used.concurrent >= Math.min(cap.concurrent, budget.concurrent)) return fail('BUSY');
    for (const { attempt: owner, budget: held } of this.#active.values()) {
      if (owner.environmentId === a.value.environmentId || owner.operationId === a.value.operationId)
        return fail('CONFLICT');
      if (used.concurrent >= held.concurrent) return fail('BUSY');
    }
    this.#active.set(a.value.environmentId, { attempt: a.value, budget });
    return ok(undefined);
  }
  release(record: S.Evidence): Result<void> {
    const checked = S.validate('sb11', record);
    if (!checked.ok) return checked;
    const { attempt, stopped } = checked.value;
    const current = this.#active.get(attempt.environmentId);
    if (!current || !S.sameAttempt(current.attempt, attempt)) return fail('STALE');
    if (!stopped) return fail('BLOCKED');
    this.#active.delete(attempt.environmentId);
    return ok(undefined);
  }
}
