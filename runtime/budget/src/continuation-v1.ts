import { ensure, terminal, type AgentConfig, type Journal, type RunRecord } from '@omnioperator/rt-contracts';
import { totals } from './index.js';

type Config = AgentConfig & { continueOnLimit?: boolean };
type Calls = readonly { step: number; key?: string }[] | undefined;

/** Cheap cumulative hints retained for hosts that only inspect RT10 totals. */
export function continuationNeeded(r: RunRecord, additionalTools = 0) {
  return (
    r.view.step >= r.limits.steps ||
    (r.limits.tools > 0 &&
      (r.intents.length >= r.limits.tools || r.intents.length + additionalTools > r.limits.tools))
  );
}

export function toolWindowExceeded(r: RunRecord, additionalTools: number) {
  return r.limits.tools > 0 && r.intents.length + additionalTools > r.limits.tools;
}

// Replay only admitted batches. A rejected proposal consumes its decision
// step but has no tool key. Skip spans without tools in constant time.
function boundary(r: RunRecord, calls: Calls, proposed: number) {
  const { steps, tools } = r.limits;
  const current = r.view.step;
  let first = 1,
    used = 0,
    admitted = 0;
  function advance(step: number) {
    if (step - first >= steps) {
      first += Math.floor((step - first) / steps) * steps;
      used = 0;
    }
  }
  let previous = 0,
    size = 0;
  function finishBatch() {
    advance(previous);
    if (used + size > tools) {
      // The entire batch was admitted in the next segment.
      first = previous;
      used = 0;
    }
    used += size;
    if (used === tools && previous < current) {
      first = previous + 1;
      used = 0;
    }
  }
  for (const call of calls ?? []) {
    if (!call.key) continue;
    if (call.key !== r.intents[admitted]?.key || call.step < previous || call.step > current || !call.step)
      return undefined;
    if (call.step !== previous) {
      if (size) finishBatch();
      previous = call.step;
      size = 0;
    }
    if (++size > tools) return undefined;
    admitted++;
  }
  if (admitted !== r.intents.length) return undefined;
  if (size) finishBatch();
  advance(current);
  // At proposal time this step already owns its clock, even if it is
  // the last step. Only an overflowing batch can move to a fresh segment.
  return proposed > 0
    ? used + proposed > tools
    : current - first + 1 === steps || (tools > 0 && used === tools);
}

function settled(r: RunRecord) {
  return (
    !totals(r.charges).unknown &&
    r.intents.every(
      (intent) => intent.state === 'settled' && intent.result && intent.result.effect !== 'unknown',
    )
  );
}

/** An expired segment may only resume on an actual settled boundary. */
export function continuationReady(d: Journal, r: RunRecord, config: Config, now: number, calls?: Calls) {
  if (!config.continueOnLimit || !d.assignment || terminal(r.view.state) || r.cancel || r.pending)
    return false;
  return now < d.assignment.deadline && boundary(r, calls, 0) === true && settled(r);
}

/**
 * Cumulative steps and tools remain in the ledger. Permission to exceed
 * the first window does not by itself start another local clock.
 */
export function renewContinuation(
  d: Journal,
  r: RunRecord,
  config: Config,
  now: number,
  calls?: Calls,
  proposed = 0,
) {
  if (!config.continueOnLimit) return false;
  const { tools, batch } = r.limits;
  if (proposed > 0) {
    if (proposed > batch || proposed > tools || !toolWindowExceeded(r, proposed)) return false;
  } else if (!continuationNeeded(r)) return false;
  const deadline = d.assignment?.deadline;
  ensure(now < (deadline ?? r.deadline), 'TIMEOUT');
  ensure(!r.cancel && !r.pending && !terminal(r.view.state), 'CONFLICT');
  ensure(settled(r), 'UNKNOWN');
  const renew = boundary(r, calls, proposed);
  if (renew === undefined) return false;
  if (deadline !== undefined && renew) r.deadline = Math.min(deadline, now + r.limits.runMs);
  return true;
}
