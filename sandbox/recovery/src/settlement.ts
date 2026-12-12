import type { Registration } from '@omnioperator/sb-contracts';

// This port can only acknowledge a previous stop. The historical evidence stays byte-for-byte intact.
type Released = (record: Registration) => boolean;
const readers = new WeakMap<object, Released>();

export function attachSettlementReader(journal: object, read: Released): void {
  if (readers.has(journal)) throw Error('Settlement reader already bound');
  readers.set(journal, read);
}

export function pendingRecord(journal: object, record: Registration): boolean {
  if (record.environment.state !== 'destroyed' || !record.evidence?.stopped) return true;
  if (record.evidence.effect !== 'unknown') return false;
  try {
    return readers.get(journal)?.(structuredClone(record)) !== true;
  } catch {
    return true;
  }
}
