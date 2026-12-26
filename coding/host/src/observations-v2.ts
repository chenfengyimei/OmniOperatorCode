import { must } from '@omnioperator/cp-core';
import type { createCodingHost } from './index.js';
import { observedActions as recordedActions } from './observations-v1.js';
import { observations } from './staging.js';

/** Resolve creation and check coverage from the same binding as the ledger. */
export function observedActions(host: ReturnType<typeof createCodingHost>) {
  const targets = observations.get(host);
  must(targets, 'DENIED');
  return recordedActions(host).map((action) => {
    const fact = targets.get(action.key);
    must(fact && (fact.kind === 'create' ? 'edit' : fact.kind) === action.kind, 'UNKNOWN');
    if (action.kind === 'test') return { ...action, ...(fact.covers && { covers: [...fact.covers] }) };
    must(fact.kind !== 'test', 'UNKNOWN');
    return { ...action, kind: fact.kind };
  });
}
