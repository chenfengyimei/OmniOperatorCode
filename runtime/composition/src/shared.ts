import { randomUUID } from 'node:crypto';
import type { Clock, Journal, RunRecord } from '@omnioperator/rt-contracts';
import type { RunStatus } from '@omnioperator/rt-sdk';
import { get, type Emit } from '@omnioperator/rt-session';
import { totals } from '@omnioperator/rt-budget';
import { checkpoint } from '@omnioperator/rt-recovery';
export const wall: Clock = {
  now: Date.now,
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};
export function mark(d: Journal, r: RunRecord, emit: Emit) {
  return checkpoint(d, r, randomUUID(), emit);
}
export function status(d: Journal, id: string): RunStatus {
  const r = get(d, id);
  return {
    ...r.view,
    usage: totals(r.charges),
    operations: r.intents.map((t) => ({
      key: t.key,
      state: t.state,
      ...(t.operationId ? { operationId: t.operationId } : {}),
      ...(t.result ? { result: t.result } : {}),
    })),
  };
}

// The last closing runner can still read or commit to the shared journal.
// Preserve the failure only after every sibling has finished draining.
export async function drainAll(pending: Promise<void>[]) {
  const results = await Promise.allSettled(pending);
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
}
