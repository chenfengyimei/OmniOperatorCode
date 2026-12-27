import type { Observation } from '@omnioperator/owa-adapters';
import { requireThat } from '@omnioperator/product-core';

type Proof = { key: string; operationId: string; digest: string };

// OWA already reconciles corrected local argument errors. A refusal still
// present here forbids success. Only an admission failure with no operation,
// effect or receipt may close as a negative result after all issued work stops.
export function matchOperations(operations: Observation['operations'], proofs: Proof[]) {
  const remaining = new Map(proofs.map((p) => [p.key, p]));
  const keys = new Set<string>();
  requireThat(
    remaining.size === proofs.length && new Set(proofs.map((p) => p.operationId)).size === proofs.length,
    'REVIEW',
  );
  let refusal: { key: string; code: string } | undefined;
  for (const op of operations) {
    requireThat(op.state === 'settled' && !keys.has(op.key), 'REVIEW');
    keys.add(op.key);
    const proof = remaining.get(op.key);
    const result = op.result;
    if (proof) {
      requireThat(
        op.operationId === proof.operationId &&
          result?.status === 'ok' &&
          result.effect !== 'unknown' &&
          result.digest === proof.digest,
        'REVIEW',
      );
      remaining.delete(op.key);
    } else {
      requireThat(
        op.operationId === undefined &&
          result?.status === 'denied' &&
          result.effect === 'none' &&
          result.digest === undefined &&
          result.code &&
          ['DENIED', 'ISOLATION', 'INVALID', 'VERSION', 'LIMIT', 'NOT_FOUND', 'CONFLICT'].includes(
            result.code,
          ),
        'REVIEW',
      );
      refusal ??= { key: op.key, code: result.code };
    }
  }
  requireThat(remaining.size === 0, 'REVIEW');
  return refusal;
}
