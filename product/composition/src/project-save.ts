import type {
  ProductInput,
  Conversation,
  ProductApproval,
  ProductProject,
  ProductRun,
} from '@omnioperator/pd-contracts';
import { pending, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import type { ThreadPage } from '@omnioperator/wb-contracts';
import { type Connections, runModel } from './connections.js';
import { deliveryReceipt, operate } from './control.js';
import { creationTargets } from './build-files.js';
import type { Plan } from './engineering.js';
import { type Continuation, continuation, inventoryStamp, precedingBatches } from './module-progress.js';
import { approvalDigest } from './turn-approval.js';
import { roster, saveRoster } from './worker-directory.js';
import { candidateFacts } from './review.js';
import { buildEvidence, verification, verifyCandidate } from './verification.js';
import { acceptedIntent } from './web-intent.js';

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
  requireThat(acceptedIntent(db, key, trust, run.id, actions), 'DENIED');
}

// No resumed job, other session, different model or revoked grant can pick
// up this authorization. A manual choice approves just this disclosure.
export function checkSave(
  db: Journal,
  p: ProductProject,
  models: Connections,
  run: ProductRun,
  req: Instruction,
  settled = false,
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
  const link = continuation(db, run, p.revision);
  const anchor = link ? checkBatch(db, p, run, req, link, settled) : run;
  accepted(db, anchor.key, anchor, p.revision, ['submit', 'feedback']);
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
      const decision = link?.renewed ? db.need<ProductRun>('run', link.renewed) : anchor;
      accepted(db, req.decision, decision, p.revision, ['decide']);
    }
  }
}

const turnSettings = ['turn-tuning', 'turn-model', 'turn-connection'] as const;
const disclosureOf = (db: Journal, id: string) =>
  db.need<{ spec: Plan['spec']; prompt: string }>('disclosure', id);

function checkBatch(
  db: Journal,
  p: ProductProject,
  run: ProductRun,
  req: Instruction,
  link: Continuation,
  settled: boolean,
) {
  const parents = precedingBatches(db, run, p.revision);
  const anchor = parents[0],
    previous = parents.at(-1);
  requireThat(anchor && previous && link.generation === db.generation, 'DENIED');
  const original = saveInstruction(db, anchor.id);
  const model = runModel(db, anchor.id);
  const disclosure = disclosureOf(db, anchor.id);
  const a = db.need<ProductApproval>('approval', anchor.id);
  requireThat(
    model &&
      original?.key === anchor.key &&
      original.trust === req.trust &&
      original.approved === link.approval &&
      a.digest === link.approval &&
      a.state === 'approved' &&
      approvalDigest(anchor, disclosure.prompt, model, p.revision, disclosure.spec) === link.approval &&
      disclosure.spec.configDigest === link.configDigest &&
      db.need<ProductInput>('input', anchor.id).text === db.need<ProductInput>('input', run.id).text,
    'DENIED',
  );
  for (const key of turnSettings)
    requireThat(digest(db.get(key, anchor.id) ?? null) === digest(db.get(key, run.id) ?? null), 'DENIED');

  // A restarted, unstarted batch has no inherited right to execute. Only
  // a new explicit decision on its own disclosure can renew that right.
  if (link.renewed === run.id) requireThat(!req.full && (!req.approved || req.decision), 'DENIED');
  else {
    const owner = link.renewed ?? anchor.id;
    const grant = saveInstruction(db, owner);
    const ticket = db.need<ProductApproval>('approval', owner);
    requireThat(
      parents.some((r) => r.id === owner) &&
        grant?.generation === db.generation &&
        grant.approved === ticket.digest &&
        ticket.state === 'approved' &&
        ticket.expires > db.now() &&
        grant.permission === req.permission &&
        grant.full === req.full &&
        grant.decision === req.decision,
      'DENIED',
    );
  }
  const spec = disclosureOf(db, previous.id).spec;
  const left = candidateFacts(db, previous.id).remaining;
  const names = left.flatMap((u) => u.files);
  const priorTeam = roster(db, p.revision, previous.id);
  const currentTeam = roster(db, p.revision, run.id);
  requireThat(
    priorTeam &&
      currentTeam &&
      priorTeam.session === run.session &&
      currentTeam.session === run.session &&
      digest(priorTeam.members.filter((m) => m.files.every((f) => names.includes(f)))) ===
        digest(currentTeam.members) &&
      spec.configDigest === link.configDigest &&
      left.length &&
      digest(left) === digest(link.units) &&
      digest(link.creates) === digest(creationTargets(spec).filter((f) => names.includes(f))) &&
      parents.every((parent) => saveResult(db, parent) === 'saved') &&
      (settled ||
        (link.inventory === inventoryStamp(db) &&
          db.need<{ after: string }>('undo', previous.id).after === link.inventory)),
    'DENIED',
  );
  return anchor;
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
  if (!req?.approved || req.job !== job || run.state !== 'completed' || db.get('observation-seal', run.id))
    return;
  try {
    const p = project();
    checkSave(db, p, models, run, req);
    const candidate = candidateFacts(db, run.id).candidate;
    requireThat(
      !db.get('applied', run.id) && !db.list<{ run: string }>('ticket').some((t) => t.run === run.id),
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
  if (!req || db.get('observation-seal', run.id)) return;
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
    const receipt = deliveryReceipt(db, req.trust, run.id);
    if (receipt === 'uncertain') return receipt;
    if (receipt) {
      const proof = verification(db, run.id, req.trust);
      requireThat(
        db.project === run.project &&
          req.key === run.key &&
          req.approved === db.get<ProductApproval>('approval', run.id)?.digest &&
          proof?.state === 'passed' &&
          proof.candidate === receipt.candidate &&
          buildEvidence(db, run.id, req.trust, proof),
        'REVIEW',
      );
      return receipt.state === 'restored' ? 'undone' : 'saved';
    }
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

// Only a fully settled, independently verified project write may seed the
// next batch. Each batch strictly reduces the unstarted set. A failed save,
// unknown effect or an exhausted authorization cannot generate another run.
export function nextBatch(
  db: Journal,
  p: ProductProject,
  models: Connections,
  previous: ProductRun,
  save: (run: ProductRun) => void,
) {
  const req = saveInstruction(db, previous.id);
  if (
    !req?.approved ||
    db.get('module-next', previous.id) ||
    !db.get<{ spec?: { units?: unknown } }>('disclosure', previous.id)?.spec?.units ||
    saveResult(db, previous) !== 'saved'
  )
    return;
  const { remaining } = candidateFacts(db, previous.id);
  if (!remaining.length) return;
  // settle() advanced the workspace revision. Verify the actual result of
  // this batch here, not the inventory it started from.
  const inventory = inventoryStamp(db);
  requireThat(db.need<{ after: string }>('undo', previous.id).after === inventory, 'CONFLICT');
  const restart = req.generation !== db.generation;
  if (!restart) checkSave(db, p, models, previous, req, true);
  else
    requireThat(
      req.trust === p.revision &&
        p.trusted &&
        req.permission === permission(db, previous.session) &&
        db.need<Conversation>('conversation', previous.session).state === 'open',
      'DENIED',
    );
  const current = continuation(db, previous, p.revision);
  const root = current?.root ?? previous.id;
  const anchor = db.need<ProductApproval>('approval', root);
  requireThat(anchor.state === 'approved', 'DENIED');
  const spec = disclosureOf(db, previous.id).spec;
  const left = remaining.flatMap((u) => u.files);
  requireThat(spec.units && remaining.length < spec.units.length && left.length, 'REVIEW');
  const team = roster(db, p.revision, previous.id);
  requireThat(team && team.session === previous.session, 'REVIEW');
  const members = team.members.filter((m) => m.files.every((f) => left.includes(f)));
  requireThat(
    members.length === remaining.length && members.flatMap((m) => m.files).length === left.length,
    'REVIEW',
  );
  const id = db.id(),
    key = db.id();
  const link: Continuation = {
    root,
    previous: previous.id,
    next: id,
    session: previous.session,
    trust: p.revision,
    approval: anchor.digest,
    generation: db.generation,
    ...(restart ? { renewed: id } : current?.renewed && { renewed: current.renewed }),
    inventory,
    configDigest: spec.configDigest,
    units: remaining,
    creates: creationTargets(spec).filter((f) => left.includes(f)),
  };
  db.atomic(() => {
    requireThat(!db.get('module-next', previous.id), 'CONFLICT');
    db.put('module-next', previous.id, id);
    db.put('module-source', id, { link, seal: digest(link) });
    const {
      proofVersion: _,
      budgetPrompt: __,
      ...binding
    } = db.need<Record<string, unknown>>('binding', previous.id);
    db.put('binding', id, binding);
    for (const kind of turnSettings) {
      const value = db.get(kind, previous.id);
      if (value) db.put(kind, id, value);
    }
    db.put('input', id, { ...db.need<ProductInput>('input', previous.id), key });
    db.put('save-request', id, {
      generation: db.generation,
      trust: req.trust,
      key,
      full: restart ? 0 : req.full,
      permission: req.permission,
      ...(!restart && req.decision && { decision: req.decision }),
    } satisfies Instruction);
    saveRoster(db, { ...team, run: id, members });
    // Messages already queued behind this task wait for all its batches.
    for (const after of db.list<{ id: string; run: string }>('run-after')) {
      if (after.run === previous.id) db.put('run-after', after.id, { ...after, run: id });
    }
    save({
      id,
      state: 'queued',
      project: p.id,
      revision: 1,
      key,
      created: db.now(),
      mode: 'build',
      session: previous.session,
    });
  });
}

// Only restore a queue entry that never started. An existing operation,
// charge or approved request always keeps its original recovery path.
export function recoverBatch(
  db: Journal,
  p: ProductProject,
  models: Connections,
  last: ProductRun,
  save: (run: ProductRun) => void,
) {
  if (!p.trusted) return;
  if (last.state === 'completed') {
    const source = db.get<{ run: string }>('recheck', last.id)?.run;
    if (!source) return;
    const job = db.need<ProductRun>('run', source);
    if (db.get('module-next', job.id) || saveInstruction(db, job.id)?.job !== last.id) return;
    nextBatch(db, p, models, job, save);
    return;
  }
  if (!['queued', 'paused', 'approval'].includes(last.state)) return;
  const link = continuation(db, last, p.revision);
  const req = saveInstruction(db, last.id);
  if (!link || !req || req.approved || req.job || req.conflict || req.generation === db.generation) return;
  const ticket = db.get<ProductApproval>('approval', last.id);
  requireThat(
    (!ticket || ticket.state === 'pending') &&
      req.key === last.key &&
      req.trust === p.revision &&
      req.permission === permission(db, last.session) &&
      link.inventory === inventoryStamp(db) &&
      !['charge', 'bridge-intent', 'execution-ref', 'candidate', 'review', 'applied'].some((k) =>
        db.get(k, last.id),
      ),
    'CONFLICT',
  );
  const fresh: Continuation = { ...link, generation: db.generation, renewed: last.id };
  db.atomic(() => {
    db.put('module-source', last.id, { link: fresh, seal: digest(fresh) });
    db.put('save-request', last.id, {
      generation: db.generation,
      trust: p.revision,
      key: last.key,
      full: 0,
      permission: req.permission,
    } satisfies Instruction);
  });
}
