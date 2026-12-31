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
export function affordable(
  p: Price,
  costMicros: number,
  fixed: number,
  cap: number,
  side: 'input' | 'output',
) {
  if (cap <= 0 || costMicros < 0) return 0;
  const rate = BigInt(p[side]);
  const fixedRate = side === 'input' ? p.output : p.input;
  const left = BigInt(costMicros) * million - BigInt(fixed) * BigInt(fixedRate);
  if (left < 0n) return 0;
  // Free-model catalogues are valid RT10 prices. There is no division to do
  // when the variable side is free, so the remaining cap is fully affordable.
  if (rate === 0n) return cap;
  if (left >= BigInt(cap) * rate) return cap;
  return Number(left / rate);
}
