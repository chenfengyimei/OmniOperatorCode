import type { Conversation, ProductApproval, ProductProject, ProductRun } from '@omnioperator/pd-contracts';
import { pending, requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import type { ThreadPage } from '@omnioperator/wb-contracts';
import type { Connections } from './connections.js';
import { operate } from './control.js';
import { candidateFacts } from './review.js';
import { buildEvidence, verification, verifyCandidate } from './verification.js';

// One instruction attached to one accepted WB09 message. The ordinary run,
// approval, verification and ticket records remain authoritative for results.
type Instruction = {
  generation: number;
  trust: number;
  key: string;
  full: number;
  permission: number;
  approved?: string;
  decision?: string;
  job?: string;
  conflict?: true;
};
type Intent = { state: string; reference?: string; action: string; trust: number };
type Ticket = {
  id: string;
  run: string;
  state: string;
  candidate: string;
  trust: number;
  project: string;
  kind: string;
};
type Result = ThreadPage['items'][number]['delivery'];
const permission = (db: Journal, session: string) =>
  db.get<{ revision: number }>('session-permission', session)?.revision ?? 0;

export function requestSave(db: Journal, run: ProductRun, trust: number, full: number) {
  const revision = permission(db, run.session);
  const grant = db.get<{ mode: string; trust: number }>('session-permission', run.session);
  const binding = db.need<{ permission?: number; inspect?: true }>('binding', run.id);
  requireThat(
    run.mode === 'build' &&
      !binding.inspect &&
      (!full ||
        (grant?.mode === 'full' &&
          grant.trust === trust &&
          full === revision &&
          full === binding.permission)),
    'CONFLICT',
  );
  db.put('save-request', run.id, {
    generation: db.generation,
    trust,
    key: run.key,
    full,
    permission: revision,
  } satisfies Instruction);
}

export function saveInstruction(db: Journal, run: string) {
  return db.get<Instruction>('save-request', run);
}

function accepted(db: Journal, key: string, run: ProductRun, trust: number, actions: string[]) {
  const i = db.need<Intent>('web-intent', key);
  requireThat(
    i.state === 'accepted' && i.trust === trust && i.reference === run.id && actions.includes(i.action),
    'DENIED',
  );
}

// No resumed job, other session, different model or revoked grant can pick
// up this authorization. A manual choice approves just this disclosure.
export function checkSave(
  db: Journal,
  p: ProductProject,
  models: Connections,
  run: ProductRun,
  req: Instruction,
) {
  const c = db.need<Conversation>('conversation', run.session);
  const b = db.need<{ trust: number; model: number; inspect?: true }>('binding', run.id);
  requireThat(
    p.id === db.project &&
      p.trusted &&
      p.revision === req.trust &&
      b.trust === p.revision &&
      !b.inspect &&
      !db.get('recheck', run.id) &&
      run.project === p.id &&
      run.key === req.key &&
      run.mode === 'build' &&
      c.id === run.session &&
      c.project === p.id &&
      c.state === 'open' &&
      req.generation === db.generation &&
      !req.conflict &&
      req.permission === permission(db, run.session),
    'DENIED',
  );
  accepted(db, req.key, run, p.revision, ['submit', 'feedback']);
  if (req.full) requireThat(models.automatic(run, p.revision, req.full) === 'full', 'DENIED');
  else models.sync(p.revision);
  requireThat(db.need<{ revision: number }>('settings', 'model').revision === b.model, 'DENIED');
  if (req.approved !== undefined) {
    const a = db.need<ProductApproval>('approval', run.id);
    requireThat(
      a.id === run.id &&
        a.project === p.id &&
        a.run === run.id &&
        a.action === 'execute' &&
        a.state === 'approved' &&
        a.digest === req.approved &&
        a.expires > db.now(),
      'DENIED',
    );
    if (!req.full) {
      requireThat(req.decision, 'DENIED');
      accepted(db, req.decision, run, p.revision, ['decide']);
    }
  }
}

export function completeSave(
  db: Journal,
  project: () => ProductProject,
  directory: string,
  models: Connections,
  run: ProductRun,
  job: string | undefined,
  enqueue: Parameters<typeof verifyCandidate>[5],
) {
  const req = saveInstruction(db, run.id);
  if (!req?.approved || req.job !== job || run.state !== 'completed') return;
  try {
    const p = project();
    checkSave(db, p, models, run, req);
    const candidate = candidateFacts(db, run.id).candidate;
    requireThat(
      !db.get('applied', run.id) && !db.list<Ticket>('ticket').some((t) => t.run === run.id),
      'CONFLICT',
    );
    if (!job) {
      // Only a job we allocate here may be approved. Never adopt a manual
      // recheck or replay a failed or cancelled one.
      requireThat(!db.latestRecheck(run.id), 'CONFLICT');
      verifyCandidate(db, p, run.id, candidate, db.id(), enqueue);
      return;
    }
    const v = verification(db, run.id, p.revision);
    requireThat(
      v?.job === job &&
        v.candidate === candidate &&
        v.state === 'passed' &&
        v.digest &&
        buildEvidence(db, run.id, p.revision, v),
      'REVIEW',
    );
    const ticket = operate(db, p, directory, {
      action: 'prepare',
      project: p.id,
      kind: 'apply',
      run: run.id,
      key: db.id(),
    });
    requireThat(
      'state' in ticket &&
        ticket.state === 'pending' &&
        'kind' in ticket &&
        ticket.kind === 'apply' &&
        ticket.candidate === candidate &&
        ticket.run === run.id &&
        ticket.trust === p.revision &&
        ticket.project === p.id,
      'REVIEW',
    );
    checkSave(db, project(), models, run, req);
    // The same operator re-reads the current files, identities, project,
    // repository and candidate, and journals the intent before any write.
    const result = operate(db, p, directory, {
      action: 'approve',
      project: p.id,
      ticket: ticket.id,
      digest: ticket.digest,
      key: db.id(),
    });
    if ('state' in result && result.state === 'review') {
      // Resolve compares the disk to the original intent. It cannot write.
      operate(db, p, directory, {
        action: 'resolve',
        project: p.id,
        ticket: ticket.id,
        digest: ticket.digest,
        key: db.id(),
      });
    }
  } catch (error) {
    // Never re-enter an uncertain command. A stopped delivery must not
    // downgrade the original candidate or overwrite its verification.
    db.atomic(() => {
      const conflict = error instanceof Error && error.message === 'CONFLICT';
      if (conflict) db.put('save-request', run.id, { ...req, conflict: true });
      db.event({
        kind: 'delivery.stopped',
        subject: run.id,
        run: run.id,
        session: run.session,
        revision: run.revision,
      });
    });
  }
}

export function saveResult(db: Journal, run: ProductRun): Result {
  const req = saveInstruction(db, run.id);
  if (!req) return;
  if (pending(run)) {
    if (run.state === 'approval')
      return !req.full && req.generation === db.generation && req.permission === permission(db, run.session)
        ? 'ask'
        : undefined;
    return 'working';
  }
  if (run.state !== 'completed') return run.state === 'review' ? 'uncertain' : 'stopped';
  if (!req.approved) return;
  try {
    const tickets = db.list<Ticket>('ticket').filter((t) => t.run === run.id);
    if (tickets.some((t) => t.state === 'writing' || t.state === 'review')) return 'uncertain';
    const last = db.get<{ id: string; run: string; state: string }>('applied', run.id);
    if (last) {
      const t = tickets.find((t) => t.id === last.id);
      const proof = verification(db, run.id, req.trust);
      requireThat(
        last.run === run.id &&
          t &&
          t.state === last.state &&
          t.project === run.project &&
          t.trust === req.trust &&
          proof?.state === 'passed' &&
          proof.candidate === t.candidate &&
          buildEvidence(db, run.id, req.trust, proof),
        'REVIEW',
      );
      if (t.state === 'restored' && t.kind === 'undo') return 'undone';
      return (t.state === 'applied' && t.kind === 'apply') || (t.state === 'committed' && t.kind === 'commit')
        ? 'saved'
        : 'uncertain';
    }
    if (tickets.some((t) => ['applied', 'restored', 'committed'].includes(t.state))) return 'uncertain';
    if (req.conflict) return 'conflict';
    if (req.job) {
      const job = db.need<ProductRun>('run', req.job);
      requireThat(job.session === run.session && db.latestRecheck(run.id) === job.id, 'REVIEW');
      if (pending(job) && req.generation === db.generation) return 'working';
      if (job.state === 'review') return 'uncertain';
      if (job.state === 'failed' && job.reason === 'CONFLICT') return 'conflict';
    }
    return 'stopped';
  } catch {
    return 'uncertain';
  }
}
