export type FitsPage = (page: unknown) => boolean;

// The caller measures the serialized tool reply together with the current
// request. Keep complete records when possible. Never split an ID, a status,
// a task or a Unicode code point to fit a model window.
export function largest<T>(
  length: number,
  render: (count: number) => T,
  fits: (page: T) => boolean,
  probe = length,
) {
  // For large directories probe progressively, so reading one more page
  // does not require serializing the entire remaining directory.
  let low = 1,
    high = Math.min(probe, length);
  let best: T | undefined;
  while (high > 0) {
    const page = render(high);
    if (!fits(page)) break;
    if (high === length) return page;
    best = page;
    low = high + 1;
    high = Math.min(length, high * 2);
  }
  high--;
  while (low <= high) {
    const count = Math.floor((low + high) / 2);
    const result = render(count);
    if (fits(result)) {
      best = result;
      low = count + 1;
    } else high = count - 1;
  }
  return best;
}
