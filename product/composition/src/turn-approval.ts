import type { ProductRun } from '@omnioperator/pd-contracts';
import { digest } from '@omnioperator/product-store';
import type { ModelBinding } from '@omnioperator/wb-contracts';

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
