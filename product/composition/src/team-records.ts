import type { ProductRun } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { developmentTeam } from '@omnioperator/wb-contracts';
import { type Roster, roster, workerHistory } from './worker-directory.js';
export type RecordStep = {
  id: string;
  workerId: string;
  role: 'worker' | 'subagent';
  title: string;
  files: string[];
  state: 'running' | 'completed' | 'interrupted' | 'failed' | 'cancelled';
  revision: number;
  summary: string;
  attempt: number;
  started: number;
  retryUntil: number;
};
type PrivateLog = { run: string; steps: RecordStep[] };
export function readSteps(db: Journal, run: string) {
  const data = db.get<{ payload: PrivateLog; seal: string }>('team-steps', run);
  if (!data) return [];
  requireThat(data.payload.run === run && digest(data.payload) === data.seal, 'REVIEW');
  return data.payload.steps;
}
export function writeStep(db: Journal, job: ProductRun, item: RecordStep) {
  db.atomic(() => {
    const run = db.need<ProductRun>('run', job.id);
    requireThat(run.state === 'running' && run.session === job.session, 'DENIED');
    const steps = readSteps(db, job.id);
    const i = steps.findIndex((a) => a.id === item.id);
    requireThat((steps[i]?.revision ?? 0) === item.revision && (i >= 0 || steps.length < 16), 'CONFLICT');
    const next = { ...item, revision: item.revision + 1 };
    steps[i < 0 ? steps.length : i] = next;
    const payload = { run: job.id, steps };
    db.put('team-steps', job.id, { payload, seal: digest(payload) });
    db.event({
      kind: 'model.step',
      subject: job.id,
      run: job.id,
      session: job.session,
      revision: run.revision,
    });
  });
  item.revision++;
}

// The sealed roster is the original assignment. The host adds paths to a
// Worker step after a successful create or companion test read. These
// paths are for displaying activity, never for granting access.
export function reportedMembers(team: Roster, steps: RecordStep[]) {
  return team.members.map((member) => {
    const row = steps.find((s) => s.role === 'worker' && s.workerId === member.workerId);
    if (!row) return member;
    const files = [...new Set([...member.files, ...row.files])];
    return { ...member, files };
  });
}

export function viewTeam(db: Journal, job: ProductRun, trust: number, handoff?: ReadonlyMap<string, string>) {
  const r = roster(db, trust, job.id);
  requireThat(!r || r.session === job.session, 'DENIED');
  const recent = workerHistory(db, trust, job.session);
  const recorded = readSteps(db, job.id);
  const members = (r ? reportedMembers(r, recorded) : []).map((m) => ({
    ...m,
    ...(handoff?.has(m.workerId) && { continuedIn: handoff.get(m.workerId) }),
    history: recent
      .filter((h) => h.member.workerId === m.workerId)
      .map((h) => h.job.id)
      .slice(0, 32),
  }));
  const steps = recorded.map((row) => {
    if (['running', 'interrupted'].includes(row.state) && job.state !== 'running')
      return { ...row, state: job.state === 'cancelled' ? 'cancelled' : 'failed', retryUntil: 0 };
    return row;
  });
  return developmentTeam({
    project: db.project,
    trust,
    generation: db.generation,
    cursor: db.cursor(),
    session: job.session,
    run: job.id,
    members,
    steps,
  });
}

export function requestRetry(
  db: Journal,
  job: ProductRun,
  trust: number,
  subagent: string,
  revision: number,
) {
  const team = viewTeam(db, job, trust);
  const item = team.steps.find((s) => s.id === subagent);
  requireThat(item && team.members.some((m) => m.workerId === item.workerId), 'DENIED');
  const ticket = db.need<{ expires: number; state: string }>('approval', job.id);
  requireThat(
    item?.role === 'subagent' &&
      job.state === 'running' &&
      ticket.state === 'approved' &&
      ticket.expires > db.now(),
    'DENIED',
  );
  requireThat(
    item.state === 'interrupted' && item.retryUntil > db.now() && item.revision === revision,
    'CONFLICT',
  );
  item.state = 'running';
  item.retryUntil = 0;
  item.attempt++;
  item.summary = '';
  writeStep(db, job, item);
  return { id: job.id, revision: item.revision };
}
