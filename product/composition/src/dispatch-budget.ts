import type { Conversation, ProductRun } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import {
  type BudgetPolicy,
  budgetPolicy,
  maxRequests,
  maxTeamSize,
  minRequests,
  type ThreadPage,
  type WebCommand,
} from '@omnioperator/wb-contracts';
import { type BuildTarget, requestBody, targetFiles } from './build-target.js';
import { admissionMarginMs, decisionDeadline, decisionPollMs } from './turn-approval.js';
import { acceptedIntent, type WebIntent } from './web-intent.js';
import { roster } from './worker-directory.js';

const defaults: BudgetPolicy = { revision: 0, workers: 5, subagents: 5, requests: 12, ask: true };
export function budgetCenter(db: Journal) {
  const policy = budgetPolicy(db.get('settings', 'dispatch-budget') ?? defaults);
  return { policy, defaults, maxTeamSize, minRequests, maxRequests };
}
function setBudgetPolicy(db: Journal, command: Extract<WebCommand, { action: 'setBudgetPolicy' }>) {
  const { action: _, key: __, revision, ...values } = command;
  requireThat(budgetCenter(db).policy.revision === revision, 'CONFLICT');
  const next = budgetPolicy({ ...values, revision: revision + 1 });
  db.put('settings', 'dispatch-budget', next);
  db.event({ kind: 'budget.configured', subject: db.project, revision: next.revision });
  return { id: db.project, revision: next.revision };
}

type Request = NonNullable<ThreadPage['budgetRequest']>;
type Offer = {
  request: Request;
  session: string;
  trust: number;
  scope: string;
  decision?: 'approve' | 'decline' | 'expired';
  key?: string;
};
type Binding = { trust: number; policy?: BudgetPolicy; budgetPrompt?: true };
export const sequential = (text: string) =>
  /依次|按顺序|先.+(?:再|然后)|sequential|in order|\bfirst\b.+\bthen\b/i.test(requestBody(text));
export function parentRequests(
  spec: { mainReport?: boolean; independentReview?: boolean; target?: BuildTarget },
  groups: number,
) {
  // A single developer needs separate read and edit calls for each extra
  // explicit target. Split teams supply these actions in their proposals.
  const extra = groups === 1 && spec.target ? 2 * (targetFiles(spec.target).length - 1) : 0;
  return 4 + extra + Number(!!spec.mainReport) + Number(!!spec.independentReview);
}

// The policy is captured at admission. Older turns have no interactive client.
export function dispatchLimits(db: Journal, id: string) {
  const binding = db.need<Binding>('binding', id);
  const policy = budgetPolicy(binding.policy ?? defaults);
  const item = db.get<Offer>('budget-offer', id);
  if (item?.decision !== 'approve') return policy;
  const team = roster(db, binding.trust, id);
  const receipt = item.key && acceptedIntent(db, item.key, binding.trust, id, ['decideBudget']);
  requireThat(
    team &&
      receipt &&
      receipt.key === item.key &&
      receipt.hash ===
        digest([
          db.project,
          binding.trust,
          {
            action: 'decideBudget',
            key: item.key,
            session: item.session,
            run: id,
            revision: item.request.revision,
            decision: 'approve',
          },
        ]) &&
      receipt.revision === item.request.revision + 1 &&
      item.trust === binding.trust &&
      item.session === team.session &&
      item.request.run === id &&
      item.request.current === policy.workers &&
      item.request.requested > policy.workers &&
      item.request.requested === team.members.length &&
      item.scope === digest([team, policy, item.request]),
    'CONFLICT',
  );
  return budgetPolicy({ ...policy, workers: item.request.requested });
}

export function requestWorkers(
  db: Journal,
  run: ProductRun,
  input: string,
  spec: { mainReport?: boolean; independentReview?: boolean; expires: number; startBefore?: number },
) {
  const { trust, policy, budgetPrompt } = db.need<Binding>('binding', run.id);
  if (
    !spec.mainReport ||
    !budgetPrompt ||
    !policy?.ask ||
    sequential(input) ||
    db.get('budget-offer', run.id)
  )
    return false;
  const team = roster(db, trust, run.id);
  if (!team || team.members.length <= policy.workers) return false;
  // An offer only changes concurrency. Historical call counts have no effect.
  const requested = team.members.length;
  const lastPoll = decisionDeadline(spec.expires, spec) - admissionMarginMs - 1000;
  const expires = Math.min(db.now() + 120000, lastPoll - decisionPollMs);
  if (expires <= db.now()) return false;
  const request: Request = {
    run: run.id,
    revision: run.revision,
    current: policy.workers,
    requested,
    // One representative per Worker. The seal below binds the complete roster.
    files: team.members.map((m) => m.files[0] ?? ''),
    expires,
  };
  db.atomic(() => {
    const item: Offer = { request, session: run.session, trust, scope: digest([team, policy, request]) };
    db.put('budget-offer', run.id, item);
    signal(db, run, 'requested');
  });
  return true;
}
function signal(db: Journal, run: ProductRun, action: string) {
  db.event({
    kind: 'budget.' + action,
    run: run.id,
    session: run.session,
    subject: run.id,
    revision: run.revision,
  });
}
function unresolved(db: Journal, run: ProductRun) {
  if ((run.state !== 'queued' && run.state !== 'paused') || run.mode !== 'build') return;
  const item = db.get<Offer>('budget-offer', run.id);
  if (
    !item ||
    item.decision ||
    item.request.run !== run.id ||
    item.session !== run.session ||
    item.request.revision !== run.revision - Number(run.state === 'paused')
  )
    return;
  return item;
}
export function pendingBudget(db: Journal, run: ProductRun) {
  if (run.state !== 'queued') return;
  const request = unresolved(db, run)?.request;
  return request && request.expires > db.now() ? request : undefined;
}

// A pause leaves the last queued request sealed. Only its immediate resume
// may bind the same roster and deadline to a fresh, actionable revision.
// Called in the same journal transaction as the run transition.
export function resumeBudget(db: Journal, paused: ProductRun, next: ProductRun) {
  const item = unresolved(db, paused);
  if (!item) return;
  const binding = db.need<Binding>('binding', paused.id);
  const team = roster(db, binding.trust, paused.id);
  requireThat(
    paused.state === 'paused' &&
      next.state === 'queued' &&
      next.id === paused.id &&
      next.revision === paused.revision + 1 &&
      next.session === item.session &&
      binding.budgetPrompt &&
      binding.policy?.ask &&
      item.trust === binding.trust &&
      team?.session === item.session &&
      item.scope === digest([team, binding.policy, item.request]),
    'CONFLICT',
  );
  const request = { ...item.request, revision: next.revision };
  db.put('budget-offer', next.id, { ...item, request, scope: digest([team, binding.policy, request]) });
}

function decideBudget(db: Journal, trust: number, command: Extract<WebCommand, { action: 'decideBudget' }>) {
  const run = db.need<ProductRun>('run', command.run);
  const binding = db.need<Binding>('binding', run.id);
  requireThat(
    run.id === command.run &&
      run.project === db.project &&
      run.session === command.session &&
      binding.trust === trust &&
      binding.budgetPrompt &&
      db.need<Conversation>('conversation', run.session).state === 'open',
    'DENIED',
  );
  const item = unresolved(db, run);
  requireThat(
    run.state === 'queued' &&
      item &&
      item.request.expires > db.now() &&
      item.request.revision === command.revision,
    'CONFLICT',
  );
  const request = item.request;
  const team = roster(db, trust, run.id);
  requireThat(
    team?.session === run.session &&
      item.trust === trust &&
      item.scope === digest([team, binding.policy, request]),
    'CONFLICT',
  );
  db.put('budget-offer', run.id, { ...item, decision: command.decision, key: command.key });
  signal(db, run, command.decision);
  return { id: run.id, revision: request.revision + 1 };
}

// These mutations are entirely local. The decision, event and proof consumed
// by dispatchLimits must either all survive a host restart or all roll back.
export function commitBudget(
  db: Journal,
  trust: number,
  command: Extract<WebCommand, { action: 'decideBudget' | 'setBudgetPolicy' }>,
  intent: WebIntent,
) {
  return db.atomic(() => {
    requireThat(
      intent.key === command.key &&
        intent.action === command.action &&
        intent.trust === trust &&
        intent.state === 'checking' &&
        intent.hash === digest([db.project, trust, command]) &&
        !db.get('web-intent', intent.key),
      'CONFLICT',
    );
    const result =
      command.action === 'decideBudget' ? decideBudget(db, trust, command) : setBudgetPolicy(db, command);
    db.put('web-intent', intent.key, {
      ...intent,
      state: 'accepted',
      reference: result.id,
      revision: result.revision,
    });
    return result;
  });
}
export function budgetStatus(db: Journal, run: ProductRun) {
  const item = unresolved(db, run);
  if (!item) return;
  if (item.request.expires > db.now()) return 'waiting';
  db.atomic(() => {
    db.put('budget-offer', run.id, { ...item, decision: 'expired' });
    signal(db, run, 'expired');
  });
  return 'expired';
}
