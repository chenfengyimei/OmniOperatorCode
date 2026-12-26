import { ensure } from '@omnioperator/owa-core';
import type { Allocation, Task } from '@omnioperator/ow-contracts';
import type { Observation } from '@omnioperator/owa-adapters';
import type { WorkerFacts } from '@omnioperator/owa-adapters/facts-v1';
import type { WorkScope } from './module-binding.js';

// Bound only to the scoped assembly's own validator. Unregistered validators
// always receive the full audit trail, even in the same process.
export const executionReceipts = new WeakMap<
  object,
  (task: Task, allocation: Allocation, all: Observation['operations']) => Observation['operations']
>();

export function correctedReceipts(scope: WorkScope, facts: WorkerFacts, all: Observation['operations']) {
  const calls = facts.calls.filter((call) => call.state !== 'not-submitted');
  ensure(calls.length === all.length, 'EVIDENCE');
  for (const [index, call] of calls.entries()) {
    const op = all[index];
    ensure(
      op &&
        call.key === op.key &&
        call.state === op.state &&
        call.operationId === op.operationId &&
        call.status === op.result?.status &&
        call.effect === op.result?.effect &&
        call.code === op.result?.code &&
        call.digest === op.result?.digest,
      'EVIDENCE',
    );
  }
  const corrected = new Set<string>();
  const omitted = new Set<string>();
  const tools = [
    scope.tools.read,
    scope.tools.edit,
    ...(scope.tools.create ? [scope.tools.create] : []),
    scope.tools.test,
  ];
  for (const call of calls.toReversed()) {
    if (!call.name || !tools.includes(call.name) || call.state !== 'settled') continue;
    if (call.status === 'ok' && call.cleanup === 'clear' && call.operationId && call.digest) {
      corrected.add(call.name);
    } else if (
      corrected.has(call.name) &&
      call.status === 'denied' &&
      ['CONFLICT', 'INVALID', 'LIMIT'].includes(call.code ?? '') &&
      call.effect === 'none' &&
      call.operationId === undefined &&
      call.digest === undefined &&
      call.cleanup === undefined
    ) {
      omitted.add(call.key);
    }
  }
  return all.filter((op) => !omitted.has(op.key));
}
