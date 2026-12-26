import { ensure, type RunRecord } from '@omnioperator/rt-contracts';

// Derive windows from committed totals. A crash cannot reset an allowance
// or lose the decision which crossed a boundary.
export function beginStep(r: RunRecord, now: number, renew: boolean) {
  if (!r.view.step) r.deadline = Math.min(r.deadline, now + r.limits.runMs);
  ensure(now < r.deadline, 'TIMEOUT');
  ensure(r.view.step < r.limits.steps || renew, 'BUDGET');
  r.view.step++;
  r.stepDeadline = Math.min(r.deadline, now + r.limits.stepMs);
}
export function admitBatch(r: RunRecord, count: number, renew: boolean) {
  const { batch, tools } = r.limits;
  ensure(count > 0 && count <= batch && count <= tools, 'BUDGET');
  ensure(r.intents.length + count <= tools || renew, 'BUDGET');
}
