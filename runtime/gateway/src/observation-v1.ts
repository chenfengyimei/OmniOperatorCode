import { hash } from '@omnioperator/rt-contracts';

/** Verify a compressed prompt against the exact tool request from this stream. */
export function matchesObservation(original: string, projected: string) {
  const { truncated, argumentsDigest, ...selectors } = JSON.parse(projected);
  if (truncated !== true || argumentsDigest !== hash(original)) return false;
  const data = JSON.parse(original);
  return Object.entries(selectors).every(([key, value]) => Object.hasOwn(data, key) && data[key] === value);
}
