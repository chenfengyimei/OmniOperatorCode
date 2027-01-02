import type { ProductRun } from '@omnioperator/pd-contracts';
import { digest } from '@omnioperator/product-store';
import type { ModelBinding } from '@omnioperator/wb-contracts';

// The scheduler must be able to re-enter a declared environment on the
// first poll after a Worker offer times out, without extending the grant.
export const admissionMarginMs = 15_000;
export const decisionPollMs = 5_000;

// Pending approval displays must use the last time a decision is valid.
// Execution is separately bounded by the signed scope and the ticket.
export function decisionDeadline(expires: number, spec?: { startBefore?: number }) {
  return Math.min(expires, spec?.startBefore ?? expires);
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
