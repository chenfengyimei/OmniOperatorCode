import type { Conversation, ProductApproval, ProductInput, ProductRun } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { creationTargets } from './build-files.js';
import { continuation, precedingBatches, type Continuation, type ModuleUnit } from './module-progress.js';
import { candidateFacts } from './review.js';
import { roster } from './worker-directory.js';
import { storedMessages } from './worker-pages.js';

// Both the execution gate and the history view need the exact same
// assignment. Extra files reported during execution are not ownership.
export function batchMembers(db: Journal, link: Continuation, left: ModuleUnit[]) {
  const { trust, previous, next, session } = link;
  const before = roster(db, trust, previous);
  const after = roster(db, trust, next);
  const { spec } = db.need<{
    spec: Parameters<typeof creationTargets>[0] & { configDigest: string };
  }>('disclosure', previous);
  const paths = new Set(left.flatMap((unit) => unit.files));
  requireThat(
    before &&
      after &&
      before.session === session &&
      after.session === session &&
      left.length &&
      left.length < before.members.length &&
      left.length === after.members.length &&
      digest(before.members.filter((m) => m.files.every((f) => paths.has(f)))) === digest(after.members) &&
      spec.configDigest === link.configDigest &&
      digest(left) === digest(link.units) &&
      digest(link.creates) === digest(creationTargets(spec).filter((f) => paths.has(f))),
    'DENIED',
  );
  return after.members;
}

// A historical link is evidence of dispatch only. Never extend a grant,
// open a session, or infer delivery from a later use of the same Worker.
export function batchHandoff(
  db: Journal,
  previous: ProductRun,
  trust: number,
  delivered: () => boolean,
  remaining?: ModuleUnit[],
) {
  if (previous.mode !== 'build' || previous.state !== 'completed' || previous.project !== db.project) return;
  const next = db.get<string>('module-next', previous.id);
  if (!next || next === previous.id || !delivered()) return;
  try {
    const job = db.need<ProductRun>('run', next);
    const binding = db.need<{ trust: number; inspect?: boolean; direct?: boolean }>('binding', next);
    if (
      job.id !== next ||
      job.session !== previous.session ||
      job.mode !== 'build' ||
      job.project !== db.project ||
      binding.trust !== trust ||
      binding.inspect ||
      binding.direct ||
      job.state === 'queued' ||
      job.state === 'approval' ||
      db.get('recheck', next)
    )
      return;
    const session = db.need<Conversation>('conversation', job.session);
    const link = continuation(db, job, trust);
    if (
      !link ||
      link.previous !== previous.id ||
      session.project !== db.project ||
      session.id !== job.session ||
      session.state === 'cleared'
    )
      return;
    const root = precedingBatches(db, job, trust)[0];
    if (!root || root.id !== link.root) return;
    const ticket = db.need<ProductApproval>('approval', root.id);
    const approval = db.need<ProductApproval>('approval', next);
    const request = db.need<{ key: string; trust: number; approved?: string }>('save-request', next);
    const input = db.need<ProductInput>('input', next);
    if (
      link.inventory !== db.need<{ after: string }>('undo', previous.id).after ||
      ticket.project !== db.project ||
      ticket.run !== root.id ||
      ticket.id !== root.id ||
      ticket.digest !== link.approval ||
      ticket.state !== 'approved' ||
      request.key !== job.key ||
      request.trust !== trust ||
      request.approved !== approval.digest ||
      approval.id !== next ||
      approval.run !== next ||
      approval.project !== db.project ||
      approval.state !== 'approved' ||
      input.session !== job.session ||
      input.project !== db.project ||
      input.mode !== job.mode ||
      input.key !== job.key ||
      input.text !== db.need<ProductInput>('input', root.id).text ||
      !storedMessages(db, next)?.developer.assignment
    )
      return;
    const members = batchMembers(db, link, remaining ?? candidateFacts(db, previous.id).remaining);
    return new Map(members.map(({ workerId }) => [workerId, next]));
  } catch {
    // A missing or damaged subsequent batch cannot hide the original receipt.
    return;
  }
}
