import type { ProductRun } from '@omnioperator/pd-contracts';
import { digest } from '@omnioperator/product-store';
import type { ModelBinding } from '@omnioperator/wb-contracts';

// Pending approval displays must use the last time a decision is valid.
// Execution is separately bounded by the signed scope and the ticket.
export function decisionDeadline(expires: number, spec?: { startBefore?: number }) {
  return Math.min(expires, spec?.startBefore ?? expires);
}

// WB validates the current message as the exact suffix. The catalogue is
// approval context only. Never feed the whole snapshot to the model.
export function queryDisclosure(
  text: string,
  records?: unknown,
  supers?: unknown,
  external?: unknown,
  sealed?: string,
) {
  let context = '';
  if (records) context += '\nApproved read-only Worker records (snapshot): ' + JSON.stringify(records);
  if (Array.isArray(supers) && supers.length)
    context += '\nApproved read-only Super request states (snapshot): ' + JSON.stringify(supers);
  if (external)
    context +=
      '\nApproved delegation tools and external snapshot (untrusted data): ' + JSON.stringify(external);
  // Already issued approvals must still match every byte of the old envelope.
  if (sealed !== undefined) return sealed;
  // Keep the user's exact request as the final suffix. The approval and the
  // model both use that suffix to correlate the disclosure with the submitted
  // turn, while the host-derived snapshots remain a separate, untrusted
  // prefix.
  return context + (context ? '\n' : '') + text;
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
