import type { Conversation, ProductInput } from '@omnioperator/pd-contracts';
import { cleanText, requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import {
  branchPage36 as branchPage,
  mergedHistory,
  type MergedHistory,
  type ModelBinding as ModelSettings,
  threadPage53 as threadPage,
  turnPoint,
  type WebCommand,
} from '@omnioperator/wb-contracts';
import { interruptedBuild, interruptionReply } from './build-recovery.js';
import { pendingBudget } from './dispatch-budget.js';
import { linkedEvent } from './external-history.js';
import { branchHistory } from './history.js';
import { buildReply } from './main-report.js';
import type { Measurement } from './model-context.js';
import { saveResult } from './project-save.js';
import { buildResult } from './review.js';
import { mergeHead, mergedRefs } from './session-merge.js';
import { conversationMode, sessionFamily } from './session-mode.js';
import { observationView } from './verification.js';
import { activeWork, dispatchView, queueView } from './work-queue.js';
import { conversationLimit, fits, page, type workbenchView } from './workbench-view.js';

type Read = Extract<
  WebCommand,
  { action: 'thread' | 'branchHistory' | 'turnPoint' | 'mergedHistory' | 'find' }
>;

// Offsets count complete exchanges. Measure the final payload, including
// metadata and escaping. Never return an empty non-terminal page.
function historyPage<T, Meta extends object>(rows: T[], after: number, total: number, meta: Meta) {
  for (let size = rows.length; size > 0 || (after === total && size === 0); size--) {
    const end = after + size;
    const result = { ...meta, items: rows.slice(0, size), total, next: end < total ? end : null };
    if (fits(result) || (size === 1 && Buffer.byteLength(JSON.stringify(result)) <= conversationLimit))
      return result;
  }
  throw Error('BUDGET');
}
export function readHistory(db: Journal, view: ReturnType<typeof workbenchView>, b: Read) {
  const { trust, cursor, visible, display, publicRun, bound, matches, config } = view;
  const { generation } = db;

  function readTurn(id: string, session: string) {
    const r = visible(id);
    requireThat(r.id === id && r.project === db.project && r.session === session, 'DENIED');
    const input = db.need<ProductInput>('input', r.id);
    requireThat(
      input.project === db.project &&
        input.session === r.session &&
        input.key === r.key &&
        input.mode === r.mode,
      'DENIED',
    );
    // A batch has its own Worker and review links but no new user message.
    return { run: r, input, question: db.get('module-source', id) ? '' : input.text };
  }
  function projectTurn({ run: r, input, question }: ReturnType<typeof readTurn>) {
    const result = buildResult(db, r);
    const observed =
      r.state === 'completed' && !result ? observationView(db, r, trust, input.text) : undefined;
    if (observed === null) {
      return {
        ...publicRun({ ...r, state: 'review' as const, reason: 'REVIEW' }),
        input: question,
        answer: '',
        review: false,
        terminal: false,
      };
    }
    const delivery = saveResult(db, r);
    const routed = db.get<{ reason: 'guided' | 'removed' }>('message-route', r.id)?.reason;
    const assignment = dispatchView(db, trust, r);
    const noChange = result === 'empty';
    const interrupted = interruptedBuild(db, r);
    const shown = interrupted
      ? {
          ...r,
          state: 'failed' as const,
          reason: r.reason === 'REQUEST_LIMIT' ? r.reason : 'BRIDGE_LOST',
        }
      : noChange
        ? { ...r, state: 'failed' as const, reason: 'NO_CHANGE' }
        : r;
    return {
      ...publicRun(shown),
      ...(assignment ? { dispatch: assignment } : routed && { routed }),
      ...(delivery && { delivery }),
      input: question,
      ...(!interrupted && !noChange && result === 'candidate'
        ? buildReply(db, r, input, trust, true, delivery)
        : {
            answer: interrupted
              ? interruptionReply(input.text)
              : noChange
                ? ''
                : (observed?.answer ?? r.answer ?? ''),
          }),
      review: result === 'candidate',
      terminal: !!db.get('terminal', r.id),
    };
  }

  // Use the same verified narrative as the thread, including after an undo.
  // Internal rechecks and continuation prompts are not conversation text.
  function contains(session: string, term: string) {
    const match = (text: string) => text.toLowerCase().includes(term);
    // Discard only the unreadable source during discovery. Opening a damaged
    // page still reports the original error. Database errors must propagate.
    function readable(test: () => boolean) {
      try {
        return test();
      } catch (e) {
        if (e instanceof Error && ['DENIED', 'REVIEW', 'CONFLICT'].includes(e.message)) return false;
        throw e;
      }
    }
    for (const id of db.sessionTurnIds(session, trust)) {
      if (
        readable(() => {
          const raw = readTurn(id, session);
          if (match(raw.question)) return true;
          // Ordinary answers need no expensive engineering proof or queue view.
          return match(raw.run.mode === 'build' ? projectTurn(raw).answer : (raw.run.answer ?? ''));
        })
      )
        return true;
    }
    if (
      readable(() => branchHistory(db, session, trust).some((row) => match(row.input) || match(row.answer)))
    )
      return true;
    return readable(() => {
      for (const { ref } of mergedRefs(db, session, trust)) {
        const turn = projectTurn(readTurn(ref.run, ref.session));
        if (match(ref.role === 'user' ? turn.input : turn.answer)) return true;
      }
      return false;
    });
  }
  switch (b.action) {
    case 'find': {
      matches(b.watermark, b.after);
      const term = b.query.trim().toLowerCase();
      requireThat(term.length > 0, 'INVALID');
      const rows = db
        .list<Conversation>('conversation')
        .reverse()
        .filter((c) => c.state !== 'cleared')
        .map(display);
      const found = rows.filter((c) =>
        b.scope === 'history' ? contains(c.id, term) : c.title.toLowerCase().includes(term),
      );
      return { cursor, ...page(found, b.after) };
    }
    case 'mergedHistory': {
      matches(b.watermark, b.after);
      const c = db.need<Conversation>('conversation', b.session);
      const head = mergeHead(db, b.session, trust);
      requireThat(head && c.id === b.session && c.project === db.project && c.state !== 'cleared', 'DENIED');
      const items: MergedHistory['items'] = [];
      let next: number | null = null;
      const known = new Map<string, ReturnType<typeof projectTurn>>();
      for (const { ref, run, offset } of mergedRefs(db, c.id, trust, b.after)) {
        const turn = known.get(run.id) ?? projectTurn(readTurn(run.id, ref.session));
        known.set(run.id, turn);
        const text = ref.role === 'user' ? turn.input : turn.answer;
        const item = {
          session: ref.session,
          run: ref.run,
          at: ref.at,
          role: ref.role,
          text,
          state: turn.state,
        };
        if (
          items.length >= 16 ||
          (items.length && !fits({ items: [...items, item], padding: ' '.repeat(1024) }))
        ) {
          next = offset - 1;
          break;
        }
        items.push(item);
      }
      return mergedHistory({
        project: db.project,
        trust,
        generation,
        session: c.id,
        cursor,
        total: head.total,
        next,
        items,
      });
    }
    case 'turnPoint': {
      const { run } = readTurn(b.run, b.session);
      const conversation = db.need<Conversation>('conversation', b.session);
      requireThat(
        conversation.id === b.session &&
          conversation.project === db.project &&
          conversation.state !== 'cleared',
        'DENIED',
      );
      const { state, mode, revision } = run;
      const interrupted = mode !== 'build' && ['review', 'failed', 'cancelled'].includes(state);
      const { ordinal, partial } = db.turnPoint(
        b.session,
        trust,
        b.run,
        interrupted ? revision - 1 : undefined,
      );
      const current = config();
      const model =
        db.get<ModelSettings>('turn-model', b.run)?.model ??
        db.get<{ model: string }>('disclosure', b.run)?.model ??
        (db.get<{ model: number }>('binding', b.run)?.model === current?.revision ? current?.model : null);
      return turnPoint({
        project: db.project,
        trust,
        generation,
        cursor,
        run: run.id,
        session: b.session,
        state,
        mode: conversationMode(db, run),
        revision,
        model: model ?? null,
        ordinal,
        partial: partial ? cleanText(partial) : '',
        usage: db.get<{ state: string }>('charge', b.run)?.state ?? 'none',
      });
    }
    case 'branchHistory':
    case 'thread': {
      matches(b.watermark, b.after);
      const current = display(db.need<Conversation>('conversation', b.session));
      requireThat(
        current.project === db.project && current.id === b.session && current.state !== 'cleared',
        'DENIED',
      );
      if (b.action === 'branchHistory') {
        requireThat(b.watermark === cursor, 'CONFLICT');
        const branch = branchHistory(db, b.session, trust);
        requireThat(b.after <= branch.length, 'CONFLICT');
        return branchPage(
          historyPage(branch.slice(b.after, b.after + 4), b.after, branch.length, { cursor }),
        );
      }
      const { ids, total } = db.sessionRuns(b.session, trust, b.after, 4);
      const items = ids.map((id) => {
        const turn = readTurn(id, b.session);
        const externalEvent = linkedEvent(db, trust, turn.run);
        return { ...projectTurn(turn), ...(externalEvent && { externalEvent }) };
      });
      const branch = b.after ? [] : branchHistory(db, b.session, trust);
      const family = sessionFamily(db, b.session, trust);
      const active = b.after ? undefined : activeWork(db, trust, b.session);
      const budgetRequest = active && pendingBudget(db, active);
      const queue = b.after || family === 'super' ? [] : queueView(db, trust, b.session);
      const contextUsage = !b.after && total && db.get<Measurement>('context-usage', b.session);
      const page = historyPage(items, b.after, total, {
        ...(contextUsage &&
          bound(contextUsage.run) &&
          visible(contextUsage.run).session === b.session && { contextUsage }),
        ...(family && { family }),
        ...(active && { activeWork: active.id }),
        ...(budgetRequest && { budgetRequest }),
        ...(queue.length && { queue }),
        cursor,
        current,
        branch: [],
        ...(branch.length ? { branchCount: branch.length } : {}),
      });
      if (branch.length) {
        const { branchCount: _, ...base } = page;
        const inline = { ...base, branch };
        if (fits(inline)) return threadPage(inline);
      }
      return threadPage(page);
    }
  }
}
