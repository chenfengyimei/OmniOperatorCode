import type { Conversation, ProductInput, ProductRun } from '@omnioperator/pd-contracts';
import { validate } from '@omnioperator/pd-contracts';
import { cleanText, pageLimit, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { buildAnswer } from './main-report.js';
import type { Exchange } from './model-context.js';
import { saveResult } from './project-save.js';
import { mergedRefs } from './session-merge.js';
import { observationView } from './verification.js';

// The caller owns the command transaction, including any branch or Worker binding.
export function createConversation(
  db: Journal,
  trust: number,
  title: string | ((id: string) => string),
  parent?: string,
) {
  const id = db.id();
  const c = validate('pd08', {
    project: db.project,
    id,
    title: cleanText(typeof title === 'string' ? title : title(id)),
    revision: 1,
    state: 'open',
    created: db.now(),
    ...(parent ? { parent } : {}),
  });
  db.put('conversation', c.id, c);
  recordTitle(db, c, trust);
  db.event({ kind: 'conversation.created', subject: c.id, revision: 1, session: c.id });
  return c;
}

// Web-created titles can be prefixes of a message. Treat them as content
// even on routes that return only conversation metadata.
export function recordTitle(db: Journal, c: Conversation, trust: number) {
  db.put('title-scope', c.id, digest([db.project, c.id, trust, c.title]));
}
export function webConversation(db: Journal, c: Conversation, trust: number): Conversation {
  requireThat(c.project === db.project, 'DENIED');
  if (c.state === 'cleared') return { ...c, title: 'cleared' };
  const permitted = db.get<string>('title-scope', c.id) === digest([db.project, c.id, trust, c.title]);
  return permitted ? c : { ...c, title: '… ' + c.id.slice(0, 8) };
}

// This is the native owner's explicit PD08/archive read. It must never feed
// the web projection, a new branch, or a model request.
export function localHistory(db: Journal, session: string, all: ProductRun[]): Exchange[] {
  const saved = db.get<{ trust: number }>('branch-scope', session);
  const source = saved
    ? branchHistory(db, session, saved.trust)
    : (db.get<Exchange[]>('branch', session) ?? []);
  return [
    ...source,
    ...all
      .filter((r) => {
        if (r.session !== session || r.state !== 'completed' || r.answer === undefined) return false;
        const review = db.get<{ payload?: { changes?: unknown[] } }>('review', r.id);
        return !(
          r.mode === 'build' &&
          Array.isArray(review?.payload?.changes) &&
          review.payload.changes.length === 0
        );
      })
      .map((r) => ({ input: db.need<ProductInput>('input', r.id).text, answer: r.answer ?? '' })),
  ];
}

export function branchHistory(db: Journal, session: string, trust: number): Exchange[] {
  const binding = db.get<{ trust: number; seal: string }>('branch-scope', session);
  // A legacy branch has no trustworthy grant provenance. Keep the archived
  // record in place, but never adopt it into the current context.
  if (!binding || binding.trust !== trust) return [];
  const exchanges = db.need<Exchange[]>('branch', session);
  requireThat(
    exchanges.length <= 12 && binding.seal === digest([db.project, session, trust, exchanges]),
    'REVIEW',
  );
  return exchanges;
}

export function saveBranch(db: Journal, session: string, trust: number, exchanges: Exchange[]) {
  requireThat(exchanges.length <= 12, 'INVALID');
  db.put('branch', session, exchanges);
  db.put('branch-scope', session, { trust, seal: digest([db.project, session, trust, exchanges]) });
}

// Reuse the same trust-filtered ordering as WB08. A prompt or a new branch
// uses a separately bounded read. Only the branch snapshot is fixed at twelve.
export function conversationHistory(db: Journal, session: string, trust: number, limit = 12) {
  const history: Exchange[] = [];
  function append(run: ProductRun, id: string) {
    if (run.state !== 'completed' || run.answer === undefined || db.get('recheck', id)) return;
    // External bodies are untrusted. They remain visible in the thread and
    // inbox, never promoted to a previous user instruction in a later run.
    if (db.get('webhook-source', id) || db.get('external-producer', id) || db.get('external-task', id))
      return;
    const next = db.get<string>('module-next', id);
    const child = next && db.get<ProductRun>('run', next);
    if (
      child &&
      child.session === run.session &&
      child.state === 'completed' &&
      saveResult(db, child) === 'saved'
    )
      return;
    const review = db.get<{ payload?: { changes?: unknown[] } }>('review', id);
    if (
      run.mode === 'build' &&
      Array.isArray(review?.payload?.changes) &&
      review.payload.changes.length === 0
    )
      return;
    const input = db.need<ProductInput>('input', id);
    requireThat(
      input.project === db.project && input.session === run.session && input.key === run.key,
      'DENIED',
    );
    // Continue from verified effects only. Neither the private Worker
    // transcript nor the generated Main narrative goes into a new branch.
    const observed = observationView(db, run, trust, input.text);
    if (observed === null) return;
    const answer =
      run.mode === 'build' && review?.payload?.changes?.length
        ? buildAnswer(db, run, input, trust, false)
        : (observed?.answer ?? run.answer);
    history.push({ input: input.text, answer });
  }

  let offset: number | null = 0;
  while (offset !== null) {
    const batch = db.sessionRuns(session, trust, offset, pageLimit);
    for (const id of batch.ids) {
      const run = db.need<ProductRun>('run', id);
      requireThat(run.id === id && run.project === db.project && run.session === session, 'DENIED');
      append(run, id);
      if (history.length === limit) return history.reverse();
    }
    offset = batch.next;
  }
  for (const { ref, run } of mergedRefs(db, session, trust)) {
    if (ref.role !== 'assistant') continue;
    append(run, ref.run);
    if (history.length === limit) return history.reverse();
  }
  const branch = branchHistory(db, session, trust);
  return [...branch.slice(Math.max(0, branch.length + history.length - limit)), ...history.reverse()];
}
