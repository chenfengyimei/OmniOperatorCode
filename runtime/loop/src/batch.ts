import { toolFaultOf } from '@omnioperator/rt-contracts/tool-fault-v1';
import { callFacts, recordCleanup } from '@omnioperator/rt-contracts/facts-v1';
import { continuationReady } from '@omnioperator/rt-budget/continuation-v1';
import { totals } from '@omnioperator/rt-budget';
import { requiredSteps, type ExecutionConfig } from '@omnioperator/rt-contracts/tool-policy-v1';
import {
  type FaultCode,
  type Journal,
  type RunRecord,
  type ToolIntent,
  type Checkpoint,
  check,
  ensure,
} from '@omnioperator/rt-contracts';
import { discard, get, move, type Book, type Emit } from '@omnioperator/rt-session';
import type { Catalog } from '@omnioperator/rt-tools';
import type { Clock } from '@omnioperator/rt-contracts';

export interface BatchOptions {
  book: Book;
  clock: Clock;
  catalog: Catalog;
  config: ExecutionConfig;
  overBudget: boolean;
  closed: () => boolean;
  setActive: (controller: AbortController | undefined) => void;
  checkpoint: (d: Journal, r: RunRecord, emit: Emit) => Checkpoint;
}

export async function runBatch(
  current: RunRecord,
  lookup: FaultCode | undefined,
  options: BatchOptions,
): Promise<'settled' | 'waiting' | 'review' | 'continue'> {
  const { book, clock, catalog, config, closed, setActive, checkpoint } = options;
  const id = current.view.id;
  const n = current.pending?.calls?.length;
  ensure(n, 'CORRUPT');
  const intents = current.intents.slice(-n);
  const expired = () => clock.now() >= Math.min(current.deadline, current.stepDeadline);
  const boundary = new AbortController();
  // A pre-upgrade journal may contain an over-budget batch. Cancel the
  // unsent suffix locally and reconcile sent keys without submitting again.
  const cancelling = () =>
    options.overBudget || boundary.signal.aborted || get(book.read(), id).cancel || expired();
  const transient = (code?: FaultCode) =>
    code === 'TIMEOUT' || code === 'UNAVAILABLE' || code === 'INTERRUPTED';
  let canInspect = !lookup && current.view.state !== 'waiting-review';
  let reviewCode = lookup ?? current.view.reason ?? 'UNKNOWN';
  const save = (item: ToolIntent) =>
    book.change((d, emit) => {
      const r = get(d, id),
        i = r.intents.findIndex((t) => t.key === item.key);
      ensure(i >= 0 && r.pending, 'CONFLICT');
      ensure(!boundary.signal.aborted, 'ABORTED');
      check('ToolIntent', item);
      const code = toolFaultOf(item);
      const previousCode = reviewCode;
      if (item.state === 'review') {
        // A concurrent permission or identity failure outranks a network
        // loss. Never let arrival order turn a mixed batch into a retry.
        if (!transient(code)) canInspect = false;
        if (
          code &&
          code !== 'UNKNOWN' &&
          (reviewCode === 'UNKNOWN' ||
            (code !== 'NOT_FOUND' &&
              (!transient(code) || transient(reviewCode) || current.view.state === 'waiting-review')))
        )
          reviewCode = code;
      }
      const changed = recordCleanup(r, item);
      // The diagnostic is carried separately from RT08. An inspection
      // may change just that code without changing the pending intent.
      if (!changed && previousCode === reviewCode && JSON.stringify(r.intents[i]) === JSON.stringify(item))
        return;
      r.intents[i] = item;
      d.audit.push({
        runId: id,
        at: clock.now(),
        kind: 'tool',
        step: r.view.step,
        ...(code ? { code } : {}),
        ...(item.operationId ? { operationId: item.operationId } : {}),
      });
      emit(id, 'tool');
    });
  // A missing submit reply is ambiguous, even if the caller has already cancelled.
  // Fence the late continuation and leave the stable key available to inspection.
  const left = Math.min(current.stepDeadline, current.deadline) - clock.now();
  const timeout = Math.min(current.limits.requestMs, left > 0 ? left : 1500);
  setActive(boundary);
  const off = clock.after(timeout, () => {
    if (reviewCode === 'UNKNOWN' || transient(reviewCode)) reviewCode = 'TIMEOUT';
    boundary.abort();
  });
  const lost = new Promise<'review'>((resolve) =>
    boundary.signal.addEventListener('abort', () => resolve('review'), { once: true }),
  );
  let status: 'settled' | 'waiting' | 'review';
  try {
    // Recovery can inspect only keys that crossed the durable sent fence.
    // In particular, never let Catalog.advance submit a planned sibling.
    const batch = lookup ? intents.filter((t) => t.state !== 'planned' && t.state !== 'settled') : intents;
    status = await Promise.race([lost, catalog.advance(batch, current.limits.parallel, cancelling, save)]);
    if (status === 'settled' && lookup && intents.some((t) => t.state === 'planned')) return 'continue';
  } finally {
    off();
    setActive(undefined);
  }
  if (status === 'review' && canInspect && transient(reviewCode) && !closed() && !expired()) {
    const latest = get(book.read(), id);
    if (
      !latest.cancel &&
      latest.intents.slice(-n).some((t) => t.state !== 'planned' && t.state !== 'settled')
    ) {
      // A timeout has no save callback. Retain its diagnosis even if the
      // single by-key lookup immediately finds a definitive receipt.
      if (boundary.signal.aborted)
        book.change((d, emit) => {
          d.audit.push({
            runId: id,
            step: current.view.step,
            at: clock.now(),
            kind: 'tool',
            code: reviewCode,
          });
          emit(id, 'tool');
        });
      return runBatch(latest, reviewCode, options);
    }
  }
  // An inspection that started after the deadline already requested
  // cancellation. A still-pending receipt cannot be settled or resubmitted,
  // and polling it every 125 ms would keep the session alive indefinitely.
  const overdue = status === 'waiting' && left <= 0;
  if (overdue) {
    status = 'review';
    reviewCode = 'TIMEOUT';
  }
  book.change((d, emit) => {
    const r = get(d, id);
    if (status !== 'settled') {
      const previous = r.view.state,
        reason = r.view.reason;
      if (r.cancel && status === 'waiting') move(r, 'cancelling');
      else
        move(
          r,
          status === 'review' ? 'waiting-review' : 'waiting-approval',
          status === 'review' ? reviewCode : undefined,
        );
      if (r.view.state !== previous || r.view.reason !== reason) {
        if (status === 'review' && (boundary.signal.aborted || overdue))
          d.audit.push({ runId: id, step: r.view.step, at: clock.now(), kind: 'tool', code: reviewCode });
        emit(id, 'state');
      }
      return;
    }
    ensure(r.pending);
    d.history.push({ runId: id, message: r.pending });
    for (const t of intents) {
      ensure(t.result);
      d.history.push({
        runId: id,
        message: { role: 'tool', content: JSON.stringify(t.result), callId: t.call.id },
      });
    }
    delete r.pending;
    if (r.cancel) {
      if (r.view.state !== 'cancelling') move(r, 'cancelling');
      move(r, 'cancelled');
      discard(d, r);
    } else if (options.overBudget) {
      move(r, 'failed', 'BUDGET');
      discard(d, r);
    } else if (expired() && !continuationReady(d, r, config, clock.now(), callFacts(r))) {
      move(r, 'failed', 'TIMEOUT');
      discard(d, r);
    } else {
      // In rolling jobs the first mandatory step marks a new cycle of
      // work (edit before test for a developer). Renew reminders only
      // with its confirmed batch, never on a read, a proposed call, a
      // new budget window or an earlier successful check.
      if (r.repeats && config.continueOnLimit && !totals(r.charges).unknown) {
        const [primary] = requiredSteps(config, config.definition.tools);
        const settled = r.intents.slice(-n);
        if (
          primary &&
          settled.some((item) => item.call.name === primary) &&
          settled.every(
            (item) =>
              item.state === 'settled' && item.result?.status === 'ok' && item.result.effect !== 'unknown',
          )
        )
          r.repeats = 0;
      }
      move(r, 'running');
    }
    emit(id, 'message');
    checkpoint(d, r, emit);
  });
  return status;
}
