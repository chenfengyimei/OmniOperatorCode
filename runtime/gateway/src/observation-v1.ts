import { hash } from '@omnioperator/rt-contracts';

// The product may have to compact an edit after adding user steering.
export function editObservation(original: string) {
  const { file, after } = JSON.parse(original);
  if (typeof file !== 'string' || typeof after !== 'string') return;
  return JSON.stringify({ file, truncated: true, argumentsDigest: hash(original) });
}

/** Verify a compressed prompt against the exact tool request from this stream. */
export function matchesObservation(original: string, projected: string) {
  const { truncated, argumentsDigest, ...selectors } = JSON.parse(projected);
  if (truncated !== true || argumentsDigest !== hash(original)) return false;
  const data = JSON.parse(original);
  return Object.entries(selectors).every(([key, value]) => Object.hasOwn(data, key) && data[key] === value);
}
