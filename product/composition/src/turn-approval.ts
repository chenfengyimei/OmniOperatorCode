import type { ProductApproval, ProductRun } from '@omnioperator/pd-contracts';
import { digest, type Journal } from '@omnioperator/product-store';
import type { ModelBinding } from '@omnioperator/wb-contracts';

// The scheduler must be able to re-enter a declared environment on the
// first poll after a Worker offer times out, without extending the grant.
export const admissionMarginMs = 15_000;
export const decisionPollMs = 5_000;

// Pending approval displays must use the last time a decision is valid.
// Execution is separately bounded by the signed scope and the ticket.
export function decisionDeadline(expires: number, spec?: { startBefore?: number | undefined }) {
  return Math.min(expires, spec?.startBefore ?? expires);
}

export function approvalDeadline(db: Journal, row: ProductApproval) {
  return decisionDeadline(row.expires, { startBefore: db.approvalStartBefore(row.run) });
}

// Only the coordinator settles an expiry. Read-only consumers stop offering
// a decision immediately, including in the interval before the next poll.
export function approvalView(db: Journal, id: string) {
  const row = db.get<ProductApproval>('approval', id);
  if (!row || row.project !== db.project || row.id !== id || row.run !== id) return;
  if (row.state !== 'pending') return row;
  const expires = approvalDeadline(db, row);
  return { ...row, expires, state: expires <= db.now() ? ('expired' as const) : row.state };
}

// Every user-facing index, including the position on a filtered board,
// addresses the same project-wide inbox. Only the scheduler sees overdue rows.
export function pendingApprovals(db: Journal, trust: number | 'scheduler') {
  const now = db.now();
  const result: ProductApproval[] = [];
  for (const { id, approval } of db.pendingApprovals()) {
    if (approval.id !== id || approval.run !== id || approval.project !== db.project) continue;
    if (trust !== 'scheduler' && db.get<{ trust: number }>('binding', id)?.trust !== trust) continue;
    const expires = approvalDeadline(db, approval);
    if (trust === 'scheduler' || expires > now) result.push({ ...approval, expires });
  }
  return result;
}

// The prompt already contains the complete query snapshots and original input.
// Bind their boundaries to PD12 as well. A shorter suffix must never match.
export type QueryScope = { inputUnits: number; historyUnits: number; omitted: number };

// Keep the original PD12 field order and null for a text-only disclosure.
// The approval covers the actual input and one host-derived scope.
export function approvalDigest(
  run: Pick<ProductRun, 'id' | 'session'>,
  prompt: string,
  model: ModelBinding,
  trust: number,
  scope: { readonly base: string; readonly files: readonly string[] } | QueryScope | null,
) {
  return digest([run.id, run.session, prompt, model, trust, scope]);
}
