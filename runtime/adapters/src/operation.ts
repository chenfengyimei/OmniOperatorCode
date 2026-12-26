import { withCleanup } from '@omnioperator/rt-contracts/facts-v1';
import { toolFaultOf, withToolFault } from '@omnioperator/rt-contracts/tool-fault-v1';
import type * as P from '@omnioperator/protocols';
import type { Operation } from '@omnioperator/rt-contracts';
// Only capability discovery and local request construction can use this.
// Once submitted, even an exception named DENIED may follow an actual write.
export function beforeSubmitFailure(callId: string, error: unknown): Operation {
  const op = withToolFault<Operation>({ state: 'settled' }, error);
  const code = toolFaultOf(op) ?? 'UNKNOWN';
  op.result = { callId, status: code === 'DENIED' ? 'denied' : 'failed', effect: 'none', code };
  return op;
}
export function project(view: P.View, callId: string): Operation {
  return withCleanup(projectView(view, callId), view.cleanup);
}
function projectView(view: P.View, callId: string): Operation {
  const operationId = view.id;
  const { receipt, resolution } = view;
  if ((receipt && receipt.operationId !== operationId) || (!receipt && view.phase === 'settled'))
    return withToolFault({ operationId, state: 'review' }, 'CORRUPT');
  if (view.phase === 'review' && !resolution)
    return withToolFault({ operationId, state: 'review' }, receipt?.code);
  if (!receipt || view.cleanup === 'held') return { operationId, state: 'waiting' };
  const effect = resolution ?? receipt.effect;
  if (effect === 'unknown') return withToolFault({ operationId, state: 'review' }, receipt.code);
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
