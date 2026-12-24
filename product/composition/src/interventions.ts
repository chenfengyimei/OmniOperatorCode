import type { ProductApproval, ProductRun, TerminalLease } from '@omnioperator/pd-contracts';
import { pending } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import { interruptedBuild } from './build-recovery.js';
import { type CaseView, readCases } from './cases.js';

type Related = { id: string; run: string; state: string; generation: number };
type Decision = { id: string; kind?: string; run: string; trust: number; state: string; expires?: number };

// Single synchronous projection. Reading this view never claims, retries or acknowledges work.
// Never return approval scope, model text, ticket digests, environment data or raw receipts.
export function interventions(db: Journal, trust: number, runs: ProductRun[]) {
  const tasks = Map.groupBy(
    db.list<Related & { profile: string; revision: number }>('task-view'),
    (x) => x.run,
  );
  const workers = Map.groupBy(
    db.list<Related & { taskId: string; attempt: number }>('worker-view'),
    (x) => x.run,
  );
  const tickets = Map.groupBy(
    ['ticket', 'publication'].flatMap((k) => db.list<Decision>(k)).filter((x) => x.trust === trust),
    (x) => x.run,
  );
  const cases = new Map(db.list<CaseView>('case-view').map((x) => [x.task, x]));
  const history = [];
  const alerts = [];
  for (const run of runs) {
    const { id, mode, state, revision, reason } = run;
    if (db.get<{ trust: number }>('binding', id)?.trust !== trust) continue;
    const a = db.get<ProductApproval>('approval', id);
    const terminal = db.get<TerminalLease>('terminal', id);
    const charge = db.get<{ state: string; tokens: number; requests: number }>('charge', id);
    const evidence = db.get<{ proofs: unknown[] }>('execution-evidence', id);
    const decisions = (tickets.get(id) ?? []).map(({ id, kind, state, expires }) => ({
      id,
      kind: kind ?? 'publish',
      state,
      expires,
    }));
    const https = db.get<{ state: string; revision: number; generation: number }>('https-mcp', id);
    const interrupted = interruptedBuild(db, run);
    const unresolved =
      https?.state === 'pending' ||
      (state === 'review' && !interrupted) ||
      charge?.state === 'unknown' ||
      decisions.some((d) => ['writing', 'sending', 'partial', 'review'].includes(d.state));
    const actions: string[] = [];
    if (!unresolved) {
      if (state === 'paused') actions.push('resume');
      if (state === 'queued') actions.push('pause');
      if (state === 'approval' && a?.state === 'pending' && a.expires > db.now())
        actions.push('inspect-approval');
      if (pending(run)) actions.push('cancel');
      if (decisions.some((d) => ['proposed', 'pending'].includes(d.state))) actions.push('inspect-delivery');
    } else actions.push('inspect-only');
    const row = {
      run: id,
      mode,
      state: interrupted ? 'failed' : state,
      revision,
      reason,
      actions,
      unresolved,
      approval: a && { state: a.state, revision: a.revision, expires: a.expires, action: a.action },
      charge: charge && { state: charge.state, requests: charge.requests, tokens: charge.tokens },
      tasks: (tasks.get(id) ?? []).map(({ id, profile, state, generation, revision }) => ({
        id,
        profile,
        governance: cases.has(id) ? readCases(cases.get(id) as CaseView) : undefined,
        state,
        generation,
        revision,
      })),
      workers: (workers.get(id) ?? []).map(({ id, taskId, state, generation, attempt }) => ({
        id,
        taskId,
        state,
        generation,
        attempt,
      })),
      terminal: terminal && {
        generation: terminal.generation,
        expires: terminal.expires,
        active: terminal.expires > db.now() && pending(run),
      },
      decisions,
      proofs: evidence?.proofs?.length ?? 0,
      https: https && { revision: https.revision, generation: https.generation, state: https.state },
      bridge: db.get('bridge-intent', id)
        ? { disconnected: !!db.get('bridge-lost', id), verified: !!db.get('bridge-stop', id) }
        : undefined,
    };
    if (unresolved || actions.length) alerts.push(row);
    else history.push(row);
  }
  return { alerts, recent: history.slice(-16).reverse(), older: Math.max(0, history.length - 16) };
}
