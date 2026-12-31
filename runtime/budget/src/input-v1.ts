import { ensure, type RunRecord } from '@omnioperator/rt-contracts';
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
  return affordable(price, money, output, Math.min(window, tokens) - output, 'input');
}

/** Quote only. An actual send still requires the atomic RT10 reservation. */
export function outputRoom(
  { charges, limits, price }: Pick<RunRecord, 'charges' | 'limits' | 'price'>,
  input: number,
) {
  ensure(Number.isSafeInteger(input) && input >= 0, 'INVALID');
  const used = totals(charges);
  const cap = Math.min(limits.output, Math.min(limits.window, limits.tokens - used.tokens) - input);
  return affordable(price, limits.costMicros - used.costMicros, input, cap, 'output');
}
