import { beginStep, admitBatch } from './windows-v1.js';
import {
  ensure,
  check,
  type Charge,
  type RunRecord,
  type Usage,
  type Limits,
} from '@omnioperator/rt-contracts';
import { cost } from './pricing.js';
export const defaults: Readonly<Limits> = Object.freeze({
  window: 32768,
  // The runtime default is deliberately an open-ended development envelope.
  // Product-level project allowances use 0 for unlimited. RT10 is an older
  // frozen contract whose numeric fields are positive, so the largest safe
  // integer represents the same practical policy here without changing the
  // protocol fingerprint. Explicit host assignments can still use tighter
  // limits, and the request/context window remains enforced per call.
  output: 16384,
  tokens: Number.MAX_SAFE_INTEGER,
  costMicros: Number.MAX_SAFE_INTEGER,
  runMs: 86400000,
  requestMs: 3600000,
  stepMs: 3600000,
  // These are the RT10 maxima. Managed callers may roll into another segment
  // after settled receipts, while ordinary long-running agents no longer stop
  // after a small default allowance.
  steps: 512,
  tools: 1024,
  batch: 32,
  parallel: 32,
  retries: 8,
  retryMs: 60000,
});
export function maximum(limits: Limits, upper: Limits) {
  for (const k of Object.keys(upper) as (keyof Limits)[]) ensure(limits[k] <= upper[k], 'DENIED');
}
type Ledger = Pick<RunRecord, 'charges' | 'price' | 'limits'>;
export function totals(charges: readonly Charge[]) {
  let tokens = 0,
    costMicros = 0,
    unknown = false;
  const ids = new Set<string>();
  for (const c of charges) {
    ensure(!ids.has(c.id), 'CONFLICT');
    ids.add(c.id);
    tokens += c.tokens;
    costMicros += c.costMicros;
    unknown ||= c.status === 'unknown' || c.status === 'reserved';
  }
  ensure(Number.isSafeInteger(tokens) && Number.isSafeInteger(costMicros), 'LIMIT');
  return { tokens, costMicros, unknown };
}
export function within(r: Ledger) {
  const used = totals(r.charges);
  return used.tokens <= r.limits.tokens && used.costMicros <= r.limits.costMicros;
}
export function reserve(r: Ledger, id: string, input: number, output: number) {
  ensure(!r.charges.some((c) => c.id === id), 'CONFLICT');
  ensure(Number.isSafeInteger(input) && input >= 0 && Number.isSafeInteger(output), 'INVALID');
  ensure(input + output <= r.limits.window && output <= r.limits.output && output > 0, 'CONTEXT');
  const item: Charge = {
    id,
    status: 'reserved',
    tokens: input + output,
    costMicros: cost(r.price, { input, output, cached: 0, reasoning: 0 }),
  };
  check('Charge', item);
  ensure(within({ ...r, charges: [...r.charges, item] }), 'BUDGET');
  r.charges.push(item);
}
export function settle(r: Ledger, id: string, usage: Usage | 'rejected' | undefined) {
  const item = r.charges.find((c) => c.id === id);
  ensure(item, 'NOT_FOUND');
  if (item.status !== 'reserved') {
    ensure(
      usage === 'rejected'
        ? item.status === 'rejected'
        : usage === undefined
          ? item.status === 'unknown'
          : item.status === 'known' &&
            item.usage &&
            item.usage.input === usage.input &&
            item.usage.output === usage.output &&
            item.usage.cached === usage.cached &&
            item.usage.reasoning === usage.reasoning,
      'CONFLICT',
    );
    return;
  }
  if (usage === 'rejected') {
    item.status = 'rejected';
    item.tokens = 0;
    item.costMicros = 0;
  } else if (!usage) item.status = 'unknown';
  else {
    check('Usage', usage);
    const amount = cost(r.price, usage);
    ensure(Number.isSafeInteger(usage.input + usage.output), 'LIMIT');
    item.status = 'known';
    item.usage = { ...usage };
    item.tokens = usage.input + usage.output;
    item.costMicros = amount;
  }
}
export function begin(r: RunRecord, now: number) {
  beginStep(r, now, false);
}
export function remaining(r: RunRecord, now: number) {
  const left = Math.min(r.deadline, r.stepDeadline) - now;
  ensure(left > 0, 'TIMEOUT');
  return Math.min(r.limits.requestMs, left);
}
export function allowBatch(r: RunRecord, count: number) {
  admitBatch(r, count, false);
}
export function backoff(l: Limits, attempt: number, waited: number) {
  const delay = 100 * 2 ** attempt;
  return attempt < l.retries && waited + delay <= l.retryMs ? delay : 0;
}
