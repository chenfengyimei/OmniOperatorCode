import { requestSize } from '@omnioperator/rt-context';
import {
  ensure,
  codeOf,
  RuntimeFault,
  type Clock,
  type ModelRequest,
  type ModelAttempt,
  type Journal,
  type RunRecord,
  type Decision,
} from '@omnioperator/rt-contracts';
import { reserve, remaining, settle, within, backoff } from '@omnioperator/rt-budget';
import { get, type Book, type Emit } from '@omnioperator/rt-session';
import type { Gateway } from '@omnioperator/rt-gateway';

export interface Dependencies {
  book: Book;
  gateway: Gateway;
  clock: Clock;
  id: () => string;
}
function delay(clock: Clock, ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const stop = () => {
      off();
      reject(new RuntimeFault('ABORTED'));
    };
    const off = clock.after(ms, () => {
      signal.removeEventListener('abort', stop);
      resolve();
    });
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}
async function bounded<T>(
  fn: () => Promise<T>,
  clock: Clock,
  ms: number,
  parent: AbortSignal,
  ctl: AbortController,
) {
  let cancel = () => {},
    stop = () => {};
  try {
    const interrupt = new Promise<never>((_, reject) => {
      stop = () => {
        reject(new RuntimeFault('ABORTED'));
        ctl.abort();
      };
      cancel = clock.after(ms, () => {
        reject(new RuntimeFault('TIMEOUT'));
        ctl.abort();
      });
      parent.addEventListener('abort', stop, { once: true });
    });
    ensure(!parent.aborted, 'ABORTED');
    return await Promise.race([interrupt, fn()]);
  } finally {
    cancel();
    parent.removeEventListener('abort', stop);
  }
}
type Consume = (d: Journal, r: RunRecord, decision: Decision, emit: Emit) => void;
export async function attempt(
  deps: Dependencies,
  runId: string,
  kind: ModelAttempt['kind'],
  req: ModelRequest,
  tokens: number,
  signal: AbortSignal,
  consume: Consume,
  delta?: (t: string) => void,
) {
  const { book, clock, gateway } = deps;
  // A malformed or oversized local request cannot create a sent attempt or unknown usage.
  const input = Math.max(tokens, requestSize(req));
  ensure(req.model === gateway.model, 'DENIED');
  let waited = 0;
  for (let n = 0; ; n++) {
    const id = deps.id();
    const { ms, limits } = book.change((d, emit) => {
      const r = get(d, runId);
      ensure(!r.cancel && !signal.aborted, 'ABORTED');
      ensure(within(r), 'BUDGET');
      const ms = remaining(r, clock.now());
      reserve(r, id, input, req.maxTokens);
      r.attempts.push({ id, kind, attempt: n, step: r.view.step, state: 'sent' });
      emit(runId, 'attempt');
      return { ms, limits: r.limits };
    });
    const ctl = new AbortController();
    let rejected = false,
      received = false;
    let decision: Decision | undefined, reason: ReturnType<typeof codeOf> | undefined;
    try {
      decision = await bounded(
        () =>
          gateway.decide(req, ctl.signal, (t) => {
            received = true;
            if (!ctl.signal.aborted && !signal.aborted) delta?.(t);
          }),
        clock,
        ms,
        signal,
        ctl,
      );
    } catch (e) {
      reason = codeOf(e);
      rejected = !received && reason === 'RATE_LIMIT' && e instanceof RuntimeFault;
    }
    const outcome = book.change((d, emit) => {
      const r = get(d, runId),
        a = r.attempts.at(-1);
      ensure(a?.id === id && a.state === 'sent', 'CONFLICT');
      settle(r, id, rejected ? 'rejected' : decision?.usage);
      a.state = decision || rejected ? 'settled' : 'unknown';
      d.audit.push({
        kind: 'model',
        runId,
        attemptId: id,
        at: clock.now(),
        step: r.view.step,
        ...(reason ? { code: reason } : {}),
        ...(decision?.usage ? { usage: decision.usage } : {}),
      });
      emit(runId, 'usage');
      if (r.cancel || signal.aborted) return 'ABORTED';
      if (clock.now() >= r.stepDeadline) return 'TIMEOUT';
      if (!within(r)) return 'BUDGET';
      if (!decision) return reason ?? 'UNKNOWN';
      try {
        consume(d, r, decision, emit);
        return undefined;
      } catch (e) {
        return codeOf(e);
      }
    });
    if (!outcome) return;
    const wait = rejected && outcome === 'RATE_LIMIT' ? backoff(limits, n, waited) : 0;
    if (!wait) throw new RuntimeFault(outcome);
    ensure(wait < remaining(get(book.read(), runId), clock.now()), 'TIMEOUT');
    waited += wait;
    await delay(clock, wait, signal);
  }
}
