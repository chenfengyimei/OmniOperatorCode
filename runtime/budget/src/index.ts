import {
  ensure,
  check,
  type Charge,
  type RunRecord,
  type Usage,
  type Price,
  type Limits,
} from '@omnioperator/rt-contracts';
export const defaults: Readonly<Limits> = Object.freeze({
  window: 32768,
  output: 2048,
  tokens: 200000,
  costMicros: 1000000,
  runMs: 300000,
  requestMs: 60000,
  stepMs: 90000,
  // A run is still bounded by tokens, time and cost. These ceilings leave
  // room for ordinary multi-file development without forcing a healthy run
  // into REVIEW after a few dozen read/edit cycles.
  steps: 128,
  tools: 256,
  batch: 8,
  parallel: 4,
  retries: 2,
  retryMs: 5000,
});
export function maximum(limits: Limits, upper: Limits) {
  for (const k of Object.keys(upper) as (keyof Limits)[]) ensure(limits[k] <= upper[k], 'DENIED');
}
function cost(p: Price, u: Usage) {
  ensure(u.cached <= u.input && u.reasoning <= u.output);
  const micro =
    BigInt(u.input - u.cached) * BigInt(p.input) +
    BigInt(u.cached) * BigInt(p.cached) +
    BigInt(u.output) * BigInt(p.output);
  const total = Number((micro + 999999n) / 1000000n);
  ensure(Number.isSafeInteger(total), 'LIMIT');
  return total;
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
  if (r.view.step === 0) r.deadline = Math.min(r.deadline, now + r.limits.runMs);
  ensure(now < r.deadline, 'TIMEOUT');
  ensure(r.view.step < r.limits.steps, 'BUDGET');
  r.view.step++;
  r.stepDeadline = Math.min(r.deadline, now + r.limits.stepMs);
}
export function remaining(r: RunRecord, now: number) {
  const left = Math.min(r.deadline, r.stepDeadline) - now;
  ensure(left > 0, 'TIMEOUT');
  return Math.min(r.limits.requestMs, left);
}
export function allowBatch(r: RunRecord, count: number) {
  ensure(count > 0 && count <= r.limits.batch && r.intents.length + count <= r.limits.tools, 'BUDGET');
}
export function backoff(l: Limits, attempt: number, waited: number) {
  const delay = 100 * 2 ** attempt;
  return attempt < l.retries && waited + delay <= l.retryMs ? delay : 0;
}
