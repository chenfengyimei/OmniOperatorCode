import { ensure, type Limits, type Charge, type RunRecord } from '@omnioperator/rt-contracts';
import { totals } from './index.js';
import { affordable, cost } from './pricing.js';

/** Remaining input after protecting the full response and any proposed summary.
 * The actual reservation still happens inside the attempt's transaction. */
export function inputRoom(
  { charges, limits, price }: Pick<RunRecord, 'charges' | 'limits' | 'price'>,
  summaryInput?: number,
) {
  const used = totals(charges);
  const { window, output } = limits;
  let tokens = limits.tokens - used.tokens;
  let money = limits.costMicros - used.costMicros;
  if (summaryInput !== undefined) {
    ensure(Number.isSafeInteger(summaryInput) && summaryInput >= 0, 'INVALID');
    if (summaryInput + output > window) return 0;
    tokens -= summaryInput + output;
    money -= cost(price, { input: summaryInput, output, cached: 0, reasoning: 0 });
  }
  return affordable(price, money, output, Math.min(window, tokens) - output);
}

export interface WorkEstimate {
  readonly tools: number;
  /** Minimum decisions that cannot share a batch, including the final answer. */
  readonly decisions: number;
  readonly extraRequests: number;
  readonly optionalRequests: number;
  readonly tokens: number;
  readonly costMicros: number;
  readonly durationMs: number;
}
export type Allocation = Pick<Limits, 'steps' | 'tools' | 'tokens' | 'costMicros'> & {
  requests: number;
  remainingMs: number;
};

/** Use remaining amounts at one scope, never add a parent reservation to its children's actual usage. */
export function assessBudget(available: Allocation, work: WorkEstimate) {
  const need = {
    tools: work.tools,
    steps: work.decisions,
    requests: work.decisions + work.extraRequests,
    tokens: work.tokens,
    costMicros: work.costMicros,
    remainingMs: work.durationMs,
  };
  for (const n of [...Object.values(work), ...Object.values(need), ...Object.values(available)])
    ensure(Number.isSafeInteger(n) && n >= 0, 'INVALID');
  const gaps = (Object.keys(need) as (keyof Allocation)[]).filter((k) => {
    ensure(Number.isSafeInteger(available[k]) && available[k] >= 0);
    return need[k] > available[k];
  });
  ensure(Number.isSafeInteger(work.optionalRequests) && work.optionalRequests >= 0);
  const optional = gaps.length ? 0 : Math.min(work.optionalRequests, available.requests - need.requests);
  return { fits: gaps.length === 0, need, gaps, optional };
}

export function breakdown(charges: readonly Charge[]) {
  const total = totals(charges);
  const count = (status: Charge['status']) => {
    const part = charges.filter((c) => c.status === status);
    const { tokens, costMicros } = totals(part);
    return { requests: part.length, tokens, costMicros };
  };
  return {
    known: count('known'),
    unknown: count('unknown'),
    reserved: count('reserved'),
    rejected: count('rejected'),
    total: { requests: charges.length, ...total },
  };
}
