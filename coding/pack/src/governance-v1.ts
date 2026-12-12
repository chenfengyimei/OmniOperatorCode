import type { EngineeringLedger } from '@omnioperator/engineering-host';
import { referenceJournal } from '@omnioperator/engineering-host/references-v1';
import {
  preparePublication,
  advancePublication,
  type Port,
  type Publication,
} from '@omnioperator/git-governance';
import type { Integration } from '@omnioperator/cp-contracts';
import { hash, must } from '@omnioperator/cp-core';
export { proposeIntegration } from '@omnioperator/git-governance/merge-v1';
export { discoverSuites } from '@omnioperator/test-governance/catalog-v1';

export interface ReferenceBinding {
  project: string;
  repository: string;
  actor: string;
  assignment: string;
  generation: number;
  policy: string;
  expires: number;
  remotes: string[];
}

/** Trusted adapter only. The port is pre-bound to the original kernel identity and repository. */
export function bindReferences(
  ledger: EngineeringLedger,
  input: ReferenceBinding,
  now: () => number,
  port: Port,
) {
  const binding = structuredClone(input),
    { project, repository, actor, assignment, generation, policy, expires, remotes } = binding;
  must(
    ledger.project === project &&
      [repository, actor, assignment, policy].every((v) => typeof v === 'string' && v.trim()) &&
      Number.isSafeInteger(generation) &&
      generation > 0 &&
      remotes.length <= 16 &&
      new Set(remotes).size === remotes.length,
    'DENIED',
  );
  const scope = hash(['git-publication-v1', binding]);
  const journal = referenceJournal(ledger, scope, expires);
  function prepare(plan: Integration): Publication {
    must(plan.repository === repository && expires > now(), 'DENIED');
    const row = preparePublication(plan, scope, expires, remotes);
    const existing = journal.load(row.key);
    if (existing) return existing.fact;
    journal.save(row, 0);
    return row;
  }
  async function advance(key: string) {
    const r = journal.load(key);
    must(r, 'NOT_FOUND');
    let version = r.revision;
    return advancePublication(r.fact, scope, expires, remotes, now, port, (fact) => {
      version = journal.save(fact, version);
    });
  }
  function inspect() {
    return journal.list();
  }
  return Object.freeze({ prepare, advance, inspect });
}
