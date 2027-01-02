import {
  type ProductApproval,
  type ProductProject,
  type ProductRun,
  transition,
} from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import { saveInstruction } from './project-save.js';
import { changeRun } from './run-lifecycle.js';
import { issueLease } from './terminal.js';
import { approvalDeadline, pendingApprovals } from './turn-approval.js';
import { pendingRecheck } from './verification.js';

// A decision and the matching run transition share the caller's transaction.
// Never replace the signed execution lifetime with the shorter intake window.
export function approvalQueue(db: Journal, project: () => ProductProject) {
  const get = (id: string) => db.need<ProductRun>('run', id);
  function approvals() {
    const p = project();
    return p.trusted ? pendingApprovals(db, p.revision) : [];
  }
  function decide(id: string, revision: number, ok: boolean, decision?: string) {
    const a = db.need<ProductApproval>('approval', id);
    const run = get(id);
    requireThat(
      a.id === id &&
        a.run === id &&
        a.project === db.project &&
        a.state === 'pending' &&
        a.revision === revision &&
        run.id === id &&
        run.project === db.project &&
        run.state === 'approval',
      'CONFLICT',
    );
    const state = approvalDeadline(db, a) <= db.now() ? 'expired' : ok ? 'approved' : 'rejected';
    if (state === 'approved') {
      const p = project();
      requireThat(p.trusted && db.get<{ trust: number }>('binding', id)?.trust === p.revision, 'DENIED');
      if (a.action === 'execute') pendingRecheck(db, a.run, p.revision);
    }
    if (decision) {
      const request = saveInstruction(db, id);
      requireThat(
        request && !request.full && !request.approved && a.action === 'execute' && state === 'approved',
        'DENIED',
      );
      db.put('save-request', id, { ...request, approved: a.digest, decision });
    } else if (state === 'approved' && saveInstruction(db, id)?.full === 0) {
      // A legacy approval covers execution only.
      db.remove('save-request', id);
    }
    transition('DecisionStatus', a.state, state);
    db.put('approval', id, { ...a, state, revision: revision + 1 });
    db.event({ kind: 'approval.' + state, subject: id, run: a.run, revision: revision + 1 });
    if (state === 'approved') issueLease(db, run, a.expires);
    changeRun(db, get, run, state === 'approved' ? 'queued' : 'cancelled');
    return id;
  }
  function expireApprovals() {
    let changed = false;
    for (const a of pendingApprovals(db, 'scheduler')) {
      if (a.expires > db.now()) continue;
      db.atomic(() => decide(a.id, a.revision, false));
      changed = true;
    }
    return changed;
  }
  return { approvals, decide, expireApprovals };
}
