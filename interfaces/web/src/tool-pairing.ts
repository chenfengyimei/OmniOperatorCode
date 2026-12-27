// Bash and other auxiliary calls have separate details. Primary receipts
// have no owner, so a gap or reordering invalidates the entire attribution.
export function pairOperations(calls: readonly { name: string }[], operations: readonly { name: string }[]) {
  const pairs = new Map<number, number>();
  for (const [index, { name }] of calls.entries()) {
    if (name !== 'read' && name !== 'edit' && name !== 'test') continue;
    if (operations[pairs.size]?.name !== name) return;
    pairs.set(index, pairs.size);
  }
  return pairs.size === operations.length ? pairs : undefined;
}
