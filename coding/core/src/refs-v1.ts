/** Lower bound for managed references. A repository may protect additional names. */
export const snapshots = Object.freeze([
  'microkernel',
  'sandbox',
  'agent-runtime',
  'owa',
  'coding-pack',
  'omnicode',
]);
export function protectedName(name: string) {
  return snapshots.includes(name.toLowerCase());
}
