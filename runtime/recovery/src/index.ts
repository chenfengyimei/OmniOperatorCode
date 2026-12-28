import { discardInput } from '@omnioperator/rt-contracts/inputs-v1';
import {
  type Journal,
  type RunRecord,
  type Checkpoint,
  type RuntimeEvent,
  type Store,
  validate,
  hash,
  ensure,
  transition,
  terminal,
} from '@omnioperator/rt-contracts';
import type { Catalog } from '@omnioperator/rt-tools';
export function checkpoint(
  d: Journal,
  r: RunRecord,
  id: string,
  emit: (runId: string, kind: 'checkpoint') => void,
): Checkpoint {
  const c = validate('rt13', {
    id,
    runId: r.view.id,
    seq: d.seq + 1,
    step: r.view.step,
    generation: d.session.generation,
    count: d.history.length,
    digest: hash(d.history),
  });
  d.checkpoints.push(c);
  if (d.checkpoints.length > 16) d.checkpoints.shift();
  emit(r.view.id, 'checkpoint');
  return structuredClone(c);
}
export function reconstruct(d: Journal) {
  const last = d.checkpoints.at(-1);
  const count = last?.count ?? 0;
  if (last) {
    ensure(
      last.seq <= d.seq &&
        count <= d.history.length &&
        last.generation <= d.session.generation &&
        d.runs.some((r) => r.view.id === last.runId && r.view.step >= last.step),
      'CORRUPT',
    );
    ensure(hash(d.history.slice(0, count)) === last.digest, 'CORRUPT');
  }
  const prefix = d.history.slice(0, count),
    tail = d.history.slice(count);
  const pending: { id: string; runId: string }[] = [];
  for (const item of [...prefix, ...tail]) {
    const m = validate('rt04', item.message);
    if (m.role === 'tool') {
      const next = pending.shift();
      ensure(next && next.id === m.callId && next.runId === item.runId, 'CORRUPT');
    } else {
      ensure(!pending.length && m.role !== 'system', 'CORRUPT');
      if (m.calls) pending.push(...m.calls.map((c) => ({ id: c.id, runId: item.runId })));
    }
  }
  ensure(!pending.length, 'CORRUPT');
  return { prefix, tail };
}
/** After a crash, adopt a projection only under the same verified host binding.
 * A sent tool keeps its key; only Catalog.advance may inspect it. */
export function adopt(
  store: Store,
  id: string,
  binding: string,
  catalog: Catalog,
  allowed: string[],
  now: number,
) {
  const d = store.read(id);
  ensure(d && d.binding === binding, 'DENIED');
  reconstruct(d);
  const revision = d.session.revision;
  const events: RuntimeEvent[] = [];
  for (const r of d.runs) {
    if (terminal(r.view.state)) continue;
    const runId = r.view.id;
    if (r.pending) {
      const calls = r.pending.calls;
      ensure(calls, 'CORRUPT');
      const planned = catalog.plan(calls, allowed, runId, r.view.step);
      const batch = r.intents.slice(-planned.length);
      ensure(
        batch.length === planned.length &&
          batch.every(
            (intent, i) => intent.key === planned[i]?.key && hash(intent.call) === hash(planned[i]?.call),
          ),
        'CORRUPT',
      );
    } else
      ensure(
        r.intents.every((t) => t.state === 'settled'),
        'CORRUPT',
      );
    settleInterrupted(d, r);
    events.push(recoveryEvent(d, r, now));
  }
  commitRecovery(store, d, revision, events);
  return d.session;
}

function settleInterrupted(d: Journal, r: RunRecord) {
  const last = r.attempts.at(-1);
  for (const a of r.attempts) {
    if (a.state !== 'sent' && a.state !== 'reserved') continue;
    ensure(a === last && a.step === r.view.step, 'CORRUPT');
    const charge = r.charges.find((c) => c.id === a.id);
    ensure(charge?.status === 'reserved' && !r.pending, 'CORRUPT');
    if (a.state === 'reserved') {
      a.state = 'settled';
      charge.status = 'rejected';
      charge.tokens = 0;
      charge.costMicros = 0;
    } else {
      a.state = 'unknown';
      charge.status = 'unknown';
    }
  }
  // A process can exit in the backoff between a settled 429 and another
  // attempt. Its transient classification was local to that response; the
  // durable RATE_LIMIT is not permission to begin a fresh retry window.
  if (!last || r.pending || last.step !== r.view.step) return;
  const failedDecision = last.kind === 'decision' && last.state === 'unknown';
  const refused = last.state === 'settled' && r.charges.find((c) => c.id === last.id)?.status === 'rejected';
  if (!failedDecision && !refused) return;
  const outcome = d.audit.findLast(
    (e) => e.kind === 'model' && e.runId === r.view.id && e.attemptId === last.id && e.step === last.step,
  );
  // A reserved attempt released before dispatch has no provider response.
  if (refused && outcome?.code !== 'RATE_LIMIT') return;
  if (r.cancel && r.view.state === 'running') r.view = transition(r.view, 'cancelling');
  r.view = {
    ...transition(r.view, r.cancel ? 'cancelled' : 'failed'),
    reason: outcome?.code ?? 'INTERRUPTED',
  };
  for (const i of d.inputs) discardInput(i, r);
}

function commitRecovery(store: Store, d: Journal, revision: number, events: RuntimeEvent[]) {
  d.session.generation++;
  d.session.revision++;
  store.commit(d, revision, events);
}

// A crash can leave a single-step Main question holding its logical workspace.
// This path never adopts a host or returns its history. It may only end an
// interrupted, tool-free run already fenced as sent in the project journal.
export function interruptConsultation(
  store: Store,
  id: string,
  workspace: string,
  sent: (key: string) => boolean,
  now: number,
) {
  const d = store.read(id),
    a = d?.assignment,
    r = d?.runs[0];
  if (
    !d ||
    !a ||
    !r ||
    d.runs.length !== 1 ||
    a.workspaceBinding !== workspace ||
    a.assignmentId !== d.session.agentId ||
    id !== hash(['worker', d.session.agentId, a.assignmentId]) ||
    r.view.id !== hash([id, a.assignmentId]) ||
    r.view.turnId !== a.assignmentId ||
    a.outputContract !== 'text' ||
    a.allowedCapabilities.length ||
    a.inputReferences.length ||
    a.budget.tools ||
    a.budget.steps !== 1 ||
    a.budget.retries ||
    r.limits.tools ||
    r.limits.steps !== 1 ||
    r.limits.retries ||
    !['queued', 'running'].includes(r.view.state) ||
    r.pending ||
    r.intents.length ||
    r.attempts.length > 1 ||
    r.charges.length !== r.attempts.length ||
    r.attempts.some((t) => t.kind !== 'decision' || t.state !== 'sent') ||
    !sent(a.assignmentId)
  )
    return false;
  reconstruct(d);
  settleInterrupted(d, r);
  if (!terminal(r.view.state)) {
    r.view = { ...transition(r.view, 'failed'), reason: 'INTERRUPTED' };
    for (const i of d.inputs) discardInput(i, r);
  }
  commitRecovery(store, d, d.session.revision, [recoveryEvent(d, r, now)]);
  return true;
}

function recoveryEvent(d: Journal, r: RunRecord, now: number): RuntimeEvent {
  const runId = r.view.id;
  d.audit.push({ runId, step: r.view.step, at: now, kind: 'recovery' });
  return {
    seq: ++d.seq,
    sessionId: d.session.id,
    runId,
    at: now,
    step: r.view.step,
    state: r.view.state,
    kind: 'recovered',
  };
}
