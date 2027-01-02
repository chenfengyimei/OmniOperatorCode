import { MeteredCallLimit } from './call-limit-v1.js';
import { check, ensure, hash, RuntimeFault, terminal } from './validation.js';
import type { Call, FaultCode, ToolIntent } from './generated.js';
import type { RunRecord, Operation } from './ports.js';

type Cleanup = 'held' | 'clear';
// Carry the kernel observation across the synchronous save callback without widening RT08.
const observed = new WeakMap<Operation | ToolIntent, Cleanup>();
export function withCleanup<T extends Operation | ToolIntent>(item: T, cleanup: Cleanup | undefined): T {
  if (cleanup) observed.set(item, cleanup);
  return item;
}
export function cleanupOf(item: Operation | ToolIntent) {
  return observed.get(item);
}

export class ArgumentFault extends RuntimeFault {
  readonly index: number;
  readonly rule: 'required' | 'maxLength' | 'schema';
  readonly length?: number;
  readonly limit?: number;
  constructor(index: number, keyword: string | undefined, actual: unknown, limit: unknown) {
    super('INVALID');
    this.index = index;
    this.rule = keyword === 'required' || keyword === 'maxLength' ? keyword : 'schema';
    if (
      this.rule === 'maxLength' &&
      typeof actual === 'string' &&
      typeof limit === 'number' &&
      Number.isSafeInteger(limit)
    ) {
      this.length = Array.from(actual).length;
      this.limit = limit;
    }
  }
}

export interface CallFact {
  attemptId: string;
  step: number;
  index: number;
  argumentBytes: number;
  name?: string;
  key?: string;
  rejected?: FaultCode;
  rule?: ArgumentFault['rule'];
  length?: number;
  limit?: number;
  cleanup?: Cleanup;
}
type Measured = RunRecord & { callFactsV1?: CallFact[] };
export function recordCalls(
  run: Measured,
  calls: readonly Call[],
  allowed: readonly string[],
  outcome: { planned: readonly ToolIntent[] } | { code: FaultCode; error: unknown },
) {
  const attempt = run.attempts.at(-1);
  ensure(attempt?.kind === 'decision' && attempt.step === run.view.step, 'CORRUPT');
  run.callFactsV1 ??= [];
  const facts = run.callFactsV1;
  // An oversized response has no valid RT04 call. Retain its measurements
  // in the same fact stream without creating a synthetic call or key.
  if ('error' in outcome && outcome.error instanceof MeteredCallLimit) {
    const error = outcome.error;
    ensure(!calls.length && outcome.code === 'LIMIT' && allowed.includes(error.tool), 'CORRUPT');
    facts.push({
      attemptId: attempt.id,
      step: attempt.step,
      index: 0,
      name: error.tool,
      argumentBytes: error.argumentBytes,
      rejected: 'LIMIT',
      rule: 'maxLength',
      length: error.length,
      limit: 16384,
    });
    return;
  }
  for (const [index, call] of calls.entries()) {
    const fact: CallFact = {
      attemptId: attempt.id,
      step: attempt.step,
      index,
      argumentBytes: new TextEncoder().encode(call.arguments).byteLength,
    };
    if (allowed.includes(call.name)) fact.name = call.name;
    if ('planned' in outcome) {
      const t = outcome.planned[index];
      ensure(t, 'CORRUPT');
      fact.key = t.key;
    } else {
      fact.rejected = outcome.code;
      const e = outcome.error;
      if (e instanceof ArgumentFault && e.index === index) {
        fact.rule = e.rule;
        if (e.length !== undefined && e.limit !== undefined) {
          fact.length = e.length;
          fact.limit = e.limit;
        }
      }
    }
    facts.push(fact);
  }
}
export function recordCleanup(run: Measured, item: ToolIntent) {
  const cleanup = cleanupOf(item);
  if (!cleanup) return false;
  const fact = run.callFactsV1?.find((f) => f.key === item.key);
  if (!fact || fact.cleanup === cleanup) return false;
  fact.cleanup = cleanup;
  return true;
}
export function callFacts(run: Measured): readonly CallFact[] | undefined {
  return run.callFactsV1;
}
const fields = new Set([
  'attemptId',
  'step',
  'index',
  'argumentBytes',
  'name',
  'key',
  'rejected',
  'rule',
  'length',
  'limit',
  'cleanup',
]);
// A persistence snapshot can retain an unchanged Call for many revisions.
// Cache only the derived key and its exact primitive inputs. Call objects
// from other consumers are mutable, so identity alone never proves a key.
const keys = new WeakMap<Call, { run: string; step: number; index: number; id: string; key: string }>();
function derivedKey(call: Call, run: string, step: number, index: number) {
  const { id } = call;
  const prior = keys.get(call);
  if (prior && prior.run === run && prior.step === step && prior.index === index && prior.id === id)
    return prior.key;
  const key = hash([run, step, index, id]);
  keys.set(call, { run, step, index, id, key });
  return key;
}

export function verifyFacts(run: Measured) {
  const attempts = new Map(run.attempts.map((a) => [a.id, a]));
  const charges = new Map(run.charges.map((c) => [c.id, c.status]));
  ensure(
    attempts.size === run.attempts.length &&
      charges.size === run.charges.length &&
      charges.size === attempts.size &&
      run.attempts.every((a) => {
        const status = charges.get(a.id);
        if (a.state === 'sent' || a.state === 'reserved') return status === 'reserved';
        if (a.state === 'unknown') return status === 'unknown';
        return status === 'known' || status === 'unknown' || status === 'rejected';
      }),
    'CORRUPT',
  );
  // Redaction retains the original byte counts. Never accept a redacted
  // in-flight call or treat an ordinary empty argument object as a tombstone.
  const cleared = 'clearedArgumentsV1' in run;
  if (cleared)
    ensure(
      run.clearedArgumentsV1 === true &&
        terminal(run.view.state) &&
        !run.pending &&
        run.view.answer === undefined &&
        run.intents.length > 0 &&
        run.intents.every((t) => t.state === 'settled' && t.call.arguments === '{}'),
      'CORRUPT',
    );
  if (run.callFactsV1 === undefined) return;
  const byKey = new Map(run.intents.map((t) => [t.key, t]));
  const counts = new Map<string, number>();
  ensure(Array.isArray(run.callFactsV1) && byKey.size === run.intents.length, 'CORRUPT');
  for (const f of run.callFactsV1) {
    const a = attempts.get(f.attemptId);
    ensure(
      a?.kind === 'decision' &&
        a.step === f.step &&
        a.state === 'settled' &&
        Object.keys(f).every((k) => fields.has(k)) &&
        f.index === (counts.get(f.attemptId) ?? 0) &&
        f.index < 32 &&
        Number.isSafeInteger(f.argumentBytes) &&
        f.argumentBytes > 0 &&
        f.argumentBytes <= 65536 &&
        (f.name === undefined || /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(f.name)),
      'CORRUPT',
    );
    counts.set(f.attemptId, f.index + 1);
    if (f.key !== undefined) {
      const t = byKey.get(f.key);
      byKey.delete(f.key);
      ensure(
        t &&
          t.call.name === f.name &&
          (cleared || new TextEncoder().encode(t.call.arguments).byteLength === f.argumentBytes) &&
          derivedKey(t.call, run.view.id, f.step, f.index) === f.key &&
          f.rejected === undefined &&
          f.rule === undefined &&
          f.length === undefined &&
          f.limit === undefined &&
          (f.cleanup === undefined || (t.operationId && (f.cleanup === 'held' || f.cleanup === 'clear'))),
        'CORRUPT',
      );
    } else {
      check('FaultCode', f.rejected);
      ensure(
        f.cleanup === undefined &&
          (f.rule === undefined || ['required', 'maxLength', 'schema'].includes(f.rule)) &&
          ((f.length === undefined && f.limit === undefined) ||
            (f.rule === 'maxLength' &&
              typeof f.length === 'number' &&
              Number.isSafeInteger(f.length) &&
              typeof f.limit === 'number' &&
              Number.isSafeInteger(f.limit) &&
              f.limit >= 0 &&
              f.length > f.limit)),
        'CORRUPT',
      );
    }
  }
}
