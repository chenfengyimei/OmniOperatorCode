import { ensure, type ToolIntent } from '@omnioperator/rt-contracts';
import { callFacts, verifyFacts } from '@omnioperator/rt-contracts/facts-v1';
import { breakdown } from '@omnioperator/rt-budget/plan-v1';
export { assessBudget } from '@omnioperator/rt-budget/plan-v1';
import { readers } from './fact-binding.js';

function describe(t: ToolIntent) {
  return {
    key: t.key,
    state: t.state,
    name: t.call.name,
    ...(t.operationId ? { operationId: t.operationId } : {}),
    ...(t.result
      ? { status: t.result.status, effect: t.result.effect, code: t.result.code, digest: t.result.digest }
      : {}),
  };
}

/** A read has no wake, submission or lease side effects. No arguments or model text are returned. */
export function readRunFacts(handle: object, id: string) {
  const read = readers.get(handle);
  ensure(read, 'DENIED');
  const { run, storage } = read(id);
  verifyFacts(run);
  const charged = run.charges;
  const byKey = new Map(run.intents.map((t) => [t.key, t]));
  const calls = (callFacts(run) ?? []).map((f) => {
    const intent = f.key ? byKey.get(f.key) : undefined;
    if (intent) byKey.delete(intent.key);
    return { ...f, ...(intent ? describe(intent) : { state: 'not-submitted' as const }) };
  });
  const charges = new Map(charged.map((c) => [c.id, c]));
  return structuredClone({
    runId: id,
    storage,
    state: run.view.state,
    reason: run.view.reason,
    calls,
    unlinked: [...byKey.values()].map(describe),
    attempts: run.attempts.map((a) => ({ ...a, charge: charges.get(a.id) })),
    usage: breakdown(charged),
  });
}
