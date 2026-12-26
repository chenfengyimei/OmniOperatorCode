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
import { acceptedIntent } from './web-intent.js';
import { roster } from './worker-directory.js';

const defaults: BudgetPolicy = { revision: 0, workers: 5, subagents: 5, requests: 12, ask: true };
export function budgetCenter(db: Journal) {
  const policy = budgetPolicy(db.get('settings', 'dispatch-budget') ?? defaults);
  return { policy, defaults, maxTeamSize, minRequests, maxRequests };
}
export function setBudgetPolicy(db: Journal, command: Extract<WebCommand, { action: 'setBudgetPolicy' }>) {
  return db.atomic(() => {
    const { action: _, key: __, revision, ...values } = command;
    requireThat(budgetCenter(db).policy.revision === revision, 'CONFLICT');
    const next = budgetPolicy({ ...values, revision: revision + 1 });
    db.put('settings', 'dispatch-budget', next);
    db.event({ kind: 'budget.configured', subject: db.project, revision: next.revision });
    return { id: db.project, revision: next.revision };
  });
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
export const sequential = (text: string) => /依次|按顺序|先.+再|sequential|in order/i.test(requestBody(text));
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
  spec: { mainReport?: boolean; independentReview?: boolean; expires: number },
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
  // Keep the planning call, integration, checks and final response funded.
  const requested = team.members.length;
  const expires = Math.min(db.now() + 120000, spec.expires - 1000);
  if (requested + 1 + parentRequests(spec, requested) > policy.requests || expires <= db.now()) return false;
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
  if (run.state !== 'queued' || run.mode !== 'build') return;
  const item = db.get<Offer>('budget-offer', run.id);
  if (
    !item ||
    item.decision ||
    item.request.run !== run.id ||
    item.session !== run.session ||
    item.request.revision !== run.revision
  )
    return;
  return item.request;
}
export function pendingBudget(db: Journal, run: ProductRun) {
  const request = unresolved(db, run);
  return request && request.expires > db.now() ? request : undefined;
}
export function decideBudget(
  db: Journal,
  trust: number,
  command: Extract<WebCommand, { action: 'decideBudget' }>,
) {
  return db.atomic(() => {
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
    const request = pendingBudget(db, run);
    requireThat(request && request.revision === command.revision, 'CONFLICT');
    const item = db.need<Offer>('budget-offer', run.id);
    const team = roster(db, trust, run.id);
    requireThat(
      team && item.trust === trust && item.scope === digest([team, binding.policy, request]),
      'CONFLICT',
    );
    db.put('budget-offer', run.id, { ...item, decision: command.decision, key: command.key });
    signal(db, run, command.decision);
    return { id: run.id, revision: request.revision + 1 };
  });
}
export function expireBudget(db: Journal, run: ProductRun) {
  const request = unresolved(db, run);
  if (!request || request.expires > db.now()) return false;
  db.atomic(() => {
    db.put('budget-offer', run.id, { ...db.need<Offer>('budget-offer', run.id), decision: 'expired' });
    signal(db, run, 'expired');
  });
  return true;
}
