import { ensure, terminal, type AgentConfig, type Journal, type RunRecord } from '@omnioperator/rt-contracts';
import { totals } from './index.js';

/**
 * A segment may be renewed only when the trusted host opted into continuation.
 * Ordinary sessions keep the original RT10 run deadline and cannot turn a
 * local limit into an unbounded loop.
 */
export function continuationNeeded(r: RunRecord, additionalTools = 0) {
  return (
    r.view.step >= r.limits.steps ||
    (r.limits.tools > 0 &&
      (r.intents.length >= r.limits.tools || r.intents.length + additionalTools > r.limits.tools))
  );
}

/** A proposal is admitted in the current segment when it exactly fills the
 * tool window. Renewal is needed only when the proposal would cross it. */
export function toolWindowExceeded(r: RunRecord, additionalTools: number) {
  return r.limits.tools > 0 && r.intents.length + additionalTools > r.limits.tools;
}

/**
 * Return true only when the durable journal contains enough settled facts to
 * start another segment. This is deliberately a predicate so timeout handling
 * can keep an unresolved operation in review instead of extending it.
 */
export function continuationReady(
  d: Journal,
  r: RunRecord,
  config: AgentConfig & { continueOnLimit?: boolean },
  now: number,
) {
  if (!config.continueOnLimit || !d.assignment || terminal(r.view.state) || r.cancel || r.pending)
    return false;
  if (!continuationNeeded(r) || now >= d.assignment.deadline) return false;
  if (totals(r.charges).unknown) return false;
  return r.intents.every(
    (intent) => intent.state === 'settled' && intent.result && intent.result.effect !== 'unknown',
  );
}

/**
 * Reopen one opted-in segment after the previous step/tool window is fully
 * settled. A managed assignment deadline, when present, remains the outer
 * lease. The local run deadline remains the outer bound for plain runtime
 * callers.
 */
export function renewContinuation(
  d: Journal,
  r: RunRecord,
  config: AgentConfig & { continueOnLimit?: boolean },
  now: number,
) {
  if (!config.continueOnLimit) return false;
  const assignmentDeadline = d.assignment?.deadline;
  if (assignmentDeadline === undefined) {
    ensure(now < r.deadline, 'TIMEOUT');
  } else {
    ensure(now < assignmentDeadline, 'TIMEOUT');
  }
  ensure(!r.cancel && !r.pending && !terminal(r.view.state), 'CONFLICT');
  ensure(!totals(r.charges).unknown, 'UNKNOWN');
  ensure(
    r.intents.every(
      (intent) => intent.state === 'settled' && intent.result && intent.result.effect !== 'unknown',
    ),
    'UNKNOWN',
  );
  if (assignmentDeadline !== undefined) r.deadline = Math.min(assignmentDeadline, now + r.limits.runMs);
  return true;
}
