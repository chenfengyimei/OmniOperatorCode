import { transition } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { validateTurn } from '@omnioperator/pd-contracts/turn-v1';
import type { ProductRun } from '@omnioperator/pd-contracts';
import type { Journal } from '@omnioperator/product-store';

/**
 * The durable run state boundary used by the product coordinator.
 *
 * Keeping persistence and state-transition checks in one small adapter makes
 * it impossible for a new scheduler branch to write a run without the
 * protocol validator and the corresponding journal event.  The coordinator
 * still owns admission, authorization and scheduling.  This module only
 * commits an already-authorized transition.
 */
export function saveRun(db: Journal, run: ProductRun) {
  const checked = validateTurn('pd10', run);
  db.put('run', run.id, checked);
  db.event({
    kind: 'run.' + run.state,
    subject: run.id,
    session: run.session,
    run: run.id,
    revision: run.revision,
  });
  return checked;
}

export function changeRun(
  db: Journal,
  get: (id: string) => ProductRun,
  old: ProductRun,
  state: ProductRun['state'],
  extra: { answer?: string; reason?: string } = {},
) {
  requireThat(get(old.id).revision === old.revision, 'CONFLICT');
  transition('RunStatus', old.state, state);
  return saveRun(db, { ...old, ...extra, state, revision: old.revision + 1 });
}
