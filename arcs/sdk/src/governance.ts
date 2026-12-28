import { assert, compatibility } from '@omnioperator/arcs-core';
import {
  validate,
  transition,
  type Agreement,
  type Change,
  type ContractVersion,
  type Opinion,
  type Validation,
} from '@omnioperator/ar-contracts';
import type { Store } from '@omnioperator/project-store';

interface Checks {
  check?(item: Agreement): Validation[];
  evaluate?(item: Agreement, checks: Validation[]): Validation['result'];
}

export function evaluateContract(candidate: Agreement, base: Agreement | undefined, governance: Checks) {
  const built = compatibility(candidate, base);
  const checks = [built];
  const names = new Set([built.validator]);
  for (const finding of governance.check?.(structuredClone(candidate)) ?? []) {
    const row = validate('ar13', finding);
    assert(row.contract === candidate.id && row.version === candidate.version, 'VERSION');
    assert(!names.has(row.validator), 'DUPLICATE');
    names.add(row.validator);
    checks.push(row);
  }
  const decision = governance.evaluate?.(structuredClone(candidate), structuredClone(checks));
  if (governance.evaluate)
    assert(decision === 'compatible' || decision === 'breaking' || decision === 'unknown', 'INVALID');
  const missing = candidate.checks.filter((name) => !names.has(name));
  const result =
    decision === 'breaking' || checks.some((r) => r.result === 'breaking')
      ? 'breaking'
      : missing.length || checks.some((r) => r.result === 'unknown')
        ? 'unknown'
        : (decision ?? 'compatible');
  return validate('ar13', { ...built, result });
}

export function terminal(db: Store, change: Change, to: 'rejected' | 'expired') {
  const next = { ...change, state: transition('ChangeState', change.state, to) };
  db.put('ar.change', change.id, next);
}

// Querying a proposal must not generate a transaction. Older proposals
// may have an opinion or superseding version without a terminal state.
export function changeView(db: Store, c: Change): Change {
  if (c.state !== 'proposed') return c;
  const rejected = c.impact.some(
    (id) => db.get<Opinion>('ar.opinion', c.id + '/' + id)?.decision === 'reject',
  );
  const stale = db.get<ContractVersion>('ar.current', c.candidate.contract)?.digest !== c.base;
  const to = rejected ? 'rejected' : c.until <= db.now() ? 'expired' : stale ? 'rejected' : undefined;
  return to ? { ...c, state: transition('ChangeState', c.state, to) } : c;
}
