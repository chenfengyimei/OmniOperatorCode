import { withCleanup } from '@omnioperator/rt-contracts/facts-v1';
import type * as P from '@omnioperator/protocols';
import type { Operation } from '@omnioperator/rt-contracts';
export function project(view: P.View, callId: string): Operation {
  return withCleanup(projectView(view, callId), view.cleanup);
}
function projectView(view: P.View, callId: string): Operation {
  const operationId = view.id;
  const { receipt, resolution } = view;
  if (view.phase === 'review' && !resolution) return { operationId, state: 'review' };
  if (!receipt || view.cleanup === 'held') return { operationId, state: 'waiting' };
  const effect = resolution ?? receipt.effect;
  if (effect === 'unknown' || receipt.operationId !== operationId) return { operationId, state: 'review' };
  const status =
    receipt.reason === 'succeeded'
      ? 'ok'
      : receipt.reason === 'cancel'
        ? 'cancelled'
        : ['denied', 'revoked'].includes(receipt.reason)
          ? 'denied'
          : 'failed';
  const digest =
    typeof receipt.result === 'string' && /^[0-9a-f]{64}$/.test(receipt.result) ? receipt.result : undefined;
  return {
    operationId,
    state: 'settled',
    result: {
      callId,
      status,
      effect,
      ...(digest ? { digest } : {}),
      ...(receipt.code ? { code: receipt.code } : {}),
    },
  };
}
