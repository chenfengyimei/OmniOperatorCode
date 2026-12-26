import { ensure, type Price, type Usage } from '@omnioperator/rt-contracts';

const million = 1_000_000n;
export function cost(p: Price, u: Usage) {
  ensure(u.cached <= u.input && u.reasoning <= u.output);
  const micro =
    BigInt(u.input - u.cached) * BigInt(p.input) +
    BigInt(u.cached) * BigInt(p.cached) +
    BigInt(u.output) * BigInt(p.output);
  const total = Number((micro + million - 1n) / million);
  ensure(Number.isSafeInteger(total), 'LIMIT');
  return total;
}

// Invert the uncached reservation, rounding down before converting to Number.
export function affordable(p: Price, costMicros: number, output: number, cap: number) {
  if (cap <= 0 || costMicros < 0) return 0;
  const left = BigInt(costMicros) * million - BigInt(output) * BigInt(p.output);
  if (left < 0n) return 0;
  if (!p.input || left >= BigInt(cap) * BigInt(p.input)) return cap;
  return Number(left / BigInt(p.input));
}
