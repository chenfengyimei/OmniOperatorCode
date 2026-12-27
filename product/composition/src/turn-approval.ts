import type { ProductRun } from '@omnioperator/pd-contracts';
import { digest } from '@omnioperator/product-store';
import type { ModelBinding } from '@omnioperator/wb-contracts';

// Pending approval displays must use the last time a decision is valid.
// Execution is separately bounded by the signed scope and the ticket.
export function decisionDeadline(expires: number, spec?: { startBefore?: number }) {
  return Math.min(expires, spec?.startBefore ?? expires);
}

// Keep the original PD12 field order and null for a text-only disclosure.
// The approval covers the actual input and one host-derived scope.
export function approvalDigest(
  run: Pick<ProductRun, 'id' | 'session'>,
  prompt: string,
  model: ModelBinding,
  trust: number,
  scope: { readonly base: string; readonly files: readonly string[] } | null,
) {
  return digest([run.id, run.session, prompt, model, trust, scope]);
}
