import { finishFailure } from './failure.js';
import { rateRejection } from '@omnioperator/rt-contracts/rejection-v1';
import { MeteredCallLimit } from '@omnioperator/rt-contracts/call-limit-v1';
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
  limit?: (d: Journal, r: RunRecord, error: MeteredCallLimit, emit: Emit) => void,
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
    let received = false;
    let rejection: ReturnType<typeof rateRejection>;
    let decision: Decision | undefined, reason: ReturnType<typeof codeOf> | undefined;
    let oversized: MeteredCallLimit | undefined;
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
      if (
        e instanceof MeteredCallLimit &&
        kind === 'decision' &&
        req.tools.some((tool) => tool.name === e.tool)
      )
        oversized = e;
      reason = codeOf(e);
      if (!received) rejection = rateRejection(e);
    }
    const outcome = book.change((d, emit) => {
      const r = get(d, runId),
        a = r.attempts.at(-1);
      ensure(a?.id === id && a.state === 'sent', 'CONFLICT');
      const usage = decision?.usage ?? oversized?.usage;
      settle(r, id, rejection ? 'rejected' : usage);
      a.state = decision || rejection || oversized ? 'settled' : 'unknown';
      d.audit.push({
        kind: 'model',
        runId,
        attemptId: id,
        at: clock.now(),
        step: r.view.step,
        ...(reason ? { code: reason } : {}),
        ...(usage && { usage }),
      });
      emit(runId, 'usage');
      const consumeResult = (): ReturnType<typeof codeOf> | undefined => {
        if (r.cancel || signal.aborted) return 'ABORTED';
        if (clock.now() >= r.stepDeadline) return 'TIMEOUT';
        if (!within(r)) return 'BUDGET';
        try {
          if (oversized && limit) {
            limit(d, r, oversized, emit);
            return;
          }
          if (!decision) return reason ?? 'UNKNOWN';
          consume(d, r, decision, emit);
          return undefined;
        } catch (e) {
          return codeOf(e);
        }
      };
      const failure = consumeResult();
      if (!failure) return;
      const wait = rejection === 'transient' && failure === 'RATE_LIMIT' ? backoff(limits, n, waited) : 0;
      // Crashing between settlement and the outer catch must not turn a
      // definitive refusal into a new dispatch on the next startup.
      if (!wait && (kind === 'decision' || failure === 'RATE_LIMIT')) finishFailure(d, r, emit, failure);
      return { failure, wait };
    });
    if (!outcome) return;
    const { wait, failure } = outcome;
    if (!wait) throw new RuntimeFault(failure);
    ensure(wait < remaining(get(book.read(), runId), clock.now()), 'TIMEOUT');
    waited += wait;
    await delay(clock, wait, signal);
  }
}
