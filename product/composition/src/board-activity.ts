import type { Conversation, ProductEvent, ProductRun } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import type { ActivityPage, WebCommand } from '@omnioperator/wb-contracts';
import { interruptedBuild } from './build-recovery.js';
import { isMainQueryEvent } from './main-queries.js';
import { buildResult } from './review.js';
import { conversationMode } from './session-mode.js';
import { roster } from './worker-directory.js';

type Event = ActivityPage['items'][number];
type Query = Extract<WebCommand, { action: 'activity' }>;
type Scope = {
  trust: number;
  cursor: number;
  runs: ReadonlyMap<string, ProductRun>;
  sessions: ReadonlyMap<string, Conversation>;
  tasks: ReadonlyMap<string, { id: string; run: string; profile: string }>;
  recheck: (run: string) => string | null;
};

// A report or a summary in progress is not verification or delivery.
// Only allowlisted milestones cross WB07. Details stay in the source thread.
function coordination(
  kind: string,
  mode: Event['mode'],
): Pick<Event, 'agent' | 'state' | 'kind'> | undefined {
  if (mode === 'build') {
    if (kind === 'model.plan') return { kind: 'plan', agent: 'main', state: 'planned' };
    if (kind === 'main.reporting') return { kind: 'organization', agent: 'main', state: 'summarizing' };
    if (kind === 'model.assigned') return { kind: 'assignment', agent: 'main', state: 'delegated' };
  } else if (mode === 'work') {
    if (kind === 'model.dispatch') return { kind: 'run', agent: 'worker', state: 'started' };
  } else return;
  if (kind === 'model.reported') return { kind: 'organization', agent: 'worker', state: 'reported' };
  if (kind === 'model.step') return { kind: 'attempt', agent: 'worker', state: 'continuing' };
  return;
}

export function boardActivity(
  db: Journal,
  { trust, cursor, runs, sessions, tasks, recheck }: Scope,
  q?: Query,
) {
  const owners = new Map<string, Set<string>>();
  function member(run: ProductRun, id: string) {
    let known = owners.get(run.id);
    if (!known) {
      known = new Set();
      try {
        const team = roster(db, trust, run.id);
        if (team?.session === run.session) for (const m of team.members) known.add(m.workerId);
      } catch {
        // A damaged roster must not link an unverified Worker or hide other events.
      }
      owners.set(run.id, known);
    }
    return known.has(id);
  }
  const at = new Map<string, number>(),
    observed = new Map<string, number>();
  const end = q ? cursor - q.after : cursor;
  requireThat(end >= 0, 'CONFLICT');
  const events = end ? db.page(Math.max(0, end - 128), Math.min(128, end)).events.reverse() : [];
  const eventRows: Event[] = [];
  let next = end > 128 ? cursor - end + 128 : null;
  function activity(e: ProductEvent): Event | undefined {
    if (e.project !== db.project) return;
    const run = e.run ? runs.get(e.run) : undefined;
    if (e.run && (!run || (e.session && run.session !== e.session))) return;
    const session = run?.session ?? e.session ?? null;
    const item: Event = {
      sequence: e.sequence,
      at: e.at,
      run: run?.id ?? null,
      session,
      task: null,
      mode: run ? conversationMode(db, run) : null,
      kind: 'run',
      agent: 'host',
      state: 'observed',
      proof: 'missing',
      reference: null,
      count: 1,
    };
    if (!run) {
      if (e.kind.startsWith('collaboration.') && e.revision === trust && e.subject === db.project && !session)
        return {
          ...item,
          kind: e.kind === 'collaboration.intervene' ? 'intervention' : 'collaboration',
          agent: 'user',
        };
      const c = session && sessions.get(session);
      if (
        !c ||
        e.subject !== session ||
        !/^conversation\.(created|archived|open)$/.test(e.kind) ||
        db.get('title-scope', session) !== digest([db.project, session, trust, c.title])
      )
        return;
      return { ...item, kind: 'conversation', agent: 'user', state: e.kind.slice(13) };
    }
    if (
      e.session === run.session &&
      (e.kind === 'main.guided' || e.kind === 'message.guided' || e.kind === 'main.repair')
    ) {
      if (
        (item.mode !== 'build' && !(e.kind === 'message.guided' && item.mode === 'work')) ||
        !member(run, e.subject)
      )
        return;
      return {
        ...item,
        kind: 'organization',
        agent: e.kind === 'message.guided' ? 'user' : 'main',
        state: e.kind === 'main.repair' ? 'repair' : 'guided',
        reference: e.subject,
        proof: 'observed',
      };
    }
    if (
      e.kind === 'main.external-assigned' &&
      e.session === run.session &&
      item.mode === 'ask' &&
      db.get<{ discussion?: true }>('binding', run.id)?.discussion &&
      sessions.has(e.subject)
    )
      return {
        ...item,
        kind: 'assignment',
        agent: 'main',
        state: 'delegated',
        reference: e.subject,
        proof: 'observed',
      };
    if (e.session === run.session && e.subject === run.id) {
      if (
        item.mode === 'ask' &&
        isMainQueryEvent(e.kind) &&
        db.get<{ discussion?: true }>('binding', run.id)?.discussion
      )
        return {
          ...item,
          kind: 'organization',
          agent: 'main',
          state: e.kind,
          reference: run.id,
          proof: 'observed',
        };
      const milestone = coordination(e.kind, item.mode);
      if (milestone) return { ...item, ...milestone, reference: run.id, proof: 'observed' };
    }
    const state = e.kind.split('.')[1] ?? '';
    if (/^run\.(queued|approval|running|paused|failed|cancelled|review|completed|text)$/.test(e.kind)) {
      const source = run.mode === 'build' ? recheck(run.id) : null;
      if (source)
        return {
          ...item,
          kind: 'verification',
          agent: 'tool',
          state,
          reference: source,
          proof: state === 'failed' ? 'failed' : state === 'review' ? 'unknown' : 'observed',
        };
      if (state === 'approval')
        return { ...item, kind: 'approval', agent: 'approval', state: 'pending', reference: run.id };
      if (state === 'review' && interruptedBuild(db, run))
        return { ...item, kind: 'run', state: 'failed', proof: 'failed' };
      if (state === 'review') return { ...item, kind: 'recovery', state, proof: 'unknown' };
      if (state === 'completed' && run.mode === 'build') {
        const outcome = buildResult(db, run);
        if (outcome === 'empty') return { ...item, agent: 'worker', state: 'failed', proof: 'failed' };
        if (outcome === 'candidate')
          return { ...item, kind: 'candidate', agent: 'worker', state, proof: 'observed', reference: run.id };
      }
      return {
        ...item,
        agent: db.get<{ sourceParent?: string }>('binding', run.id)?.sourceParent
          ? state === 'queued'
            ? 'main'
            : 'worker'
          : e.revision === 1 && state === 'queued'
            ? 'user'
            : item.mode === 'work'
              ? 'worker'
              : 'main',
        kind:
          e.revision === 1 && state === 'queued'
            ? 'request'
            : run.mode === 'plan' && state === 'completed'
              ? 'plan'
              : 'run',
        state,
      };
    }
    if (/^approval\.(approved|expired|rejected)$/.test(e.kind))
      return { ...item, kind: 'approval', agent: 'approval', state, reference: run.id };
    if (/^delivery\.(pending|writing|review|applied|restored|rejected|committed)$/.test(e.kind)) {
      const t = db.get<{ trust: number; run: string }>('ticket', e.subject);
      if (t?.trust === trust && t.run === run.id)
        return {
          ...item,
          agent: 'delivery',
          kind: 'delivery',
          state,
          reference: e.subject,
          proof: ['writing', 'review'].includes(state) ? 'unknown' : 'observed',
        };
    }
    if (e.kind === 'organization.changed') return { ...item, kind: 'organization', agent: 'worker' };
    if (e.kind === 'tool.observed')
      return { ...item, kind: 'tool', agent: 'tool', reference: run.id, proof: 'observed' };
    if (/^(task|assignment|attempt)\.[a-z-]{1,32}$/.test(e.kind)) {
      const t = tasks.get(e.subject);
      if (t?.run !== run.id) return;
      if (!observed.has(t.id)) observed.set(t.id, e.at);
      return {
        ...item,
        task: t.id,
        state,
        kind: e.kind.startsWith('task.') ? 'task' : e.kind.startsWith('attempt.') ? 'attempt' : 'assignment',
        agent: 'worker',
        reference: t.id,
      };
    }
    return;
  }
  for (const e of events) {
    const item = activity(e);
    if (!item) continue;
    if (item.run && !at.has(item.run)) at.set(item.run, e.at);
    if (q) {
      if (
        (q.session && q.session !== item.session) ||
        (q.run && q.run !== item.run) ||
        (q.task && q.task !== item.task) ||
        (q.agent && q.agent !== item.agent && (!item.task || tasks.get(item.task)?.profile !== q.agent)) ||
        (q.state && item.state !== q.state) ||
        (q.since !== undefined && item.at < q.since) ||
        (q.before !== undefined && item.at >= q.before)
      )
        continue;
      const last = eventRows.at(-1);
      if (
        last &&
        item.state === 'text' &&
        last.state === 'text' &&
        last.run === item.run &&
        last.sequence - last.count === item.sequence
      ) {
        last.count++;
        continue;
      }
      if (eventRows.length >= 64) {
        next = cursor - e.sequence;
        break;
      }
    }
    eventRows.push(item);
  }
  return { eventRows, next, at, observed };
}
