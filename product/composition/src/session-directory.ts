import type { Conversation } from '@omnioperator/pd-contracts';
import { cleanText, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { sessionDirectory, type SessionDirectory, type WebCommand } from '@omnioperator/wb-contracts';
import { createConversation, webConversation } from './history.js';
import { sessionFamily } from './session-mode.js';
import { indexMerge, mergeHead } from './session-merge.js';
import { roster, workerPreference, workerRowId } from './worker-directory.js';

type Worker = SessionDirectory['workers'][number];
type Session = SessionDirectory['sessions'][number];
type Layout = {
  revision: number;
  order: string[];
  collapsed: string[];
  workers: string[];
  groups: Record<string, string | null>;
};
function layout(db: Journal, trust: number): Layout {
  return (
    db.get<Layout>('session-order', String(trust)) ?? {
      revision: 0,
      order: [],
      collapsed: [],
      workers: [],
      groups: {},
    }
  );
}
function sortRows<T extends { id: string }>(rows: T[], order: string[]) {
  if (!order.length) return rows;
  const positions = new Map(order.map((id, i) => [id, i]));
  // Newly created entries stay above the manual order until moved.
  return rows.sort((a, b) => (positions.get(a.id) ?? -1) - (positions.get(b.id) ?? -1));
}

function collect(db: Journal, trust: number, view: Layout) {
  const rows = db.list<Conversation>('conversation').reverse();
  const open = new Set<string>();
  const collapsed = new Set(view.collapsed);
  const sources = new Map<string, string>();
  const sessions: Session[] = [];
  for (const c of rows) {
    if (c.state === 'cleared') continue;
    const origin = db.get<{ trust: number; session: string; role: string; run: string; identity?: string }>(
      'worker-source',
      c.id,
    );
    if (origin) {
      if (origin.trust === trust)
        sources.set(
          digest([db.project, trust, origin.session, origin.identity ?? origin.run, origin.role]),
          c.id,
        );
      continue;
    }
    const family = sessionFamily(db, c.id, trust) ?? 'new';
    if (c.state === 'open' && family === 'super') open.add(c.id);
    sessions.push({
      ...webConversation(db, c, trust),
      state: c.state,
      family,
      merged: !!mergeHead(db, c.id, trust),
      pinned: db.get<{ trust: number }>('session-pin', c.id)?.trust === trust,
      collapsed: collapsed.has(c.id),
    });
  }
  sortRows(sessions, view.order).sort((a, b) => Number(b.pinned) - Number(a.pinned));
  const alive = new Set(sessions.map((s) => s.id));
  const workers = new Map<string, Worker>();
  for (const source of db.workerSources(trust)) {
    const { run, session } = source;
    if (!alive.has(session)) continue;
    const team = source.roster ? roster(db, trust, run) : undefined;
    requireThat(!team || team.session === session, 'DENIED');
    function add(role: Worker['role'], title: string, workerId?: string) {
      const identity = workerId ?? run;
      const id = workerRowId(db, trust, role, identity);
      const key = digest([db.project, trust, session, identity, role]);
      const linked = sources.get(key) ?? null;
      const previous = workers.get(id);
      if (previous) {
        // Sources arrive newest first. The earliest assignment owns the initial
        // folder, while opening a row follows the current session or continuation.
        if (!Object.hasOwn(view.groups, id)) previous.group = open.has(session) ? session : null;
        // A continuation remains reachable even after reuse by a different Main.
        if (!previous.linked && linked) {
          previous.session = session;
          previous.run = run;
          previous.linked = linked;
        }
        return;
      }
      const group = Object.hasOwn(view.groups, id) ? view.groups[id] : session;
      const pref = workerPreference(db, id);
      workers.set(id, {
        id,
        session,
        run,
        role,
        title,
        ...(workerId && { workerId }),
        linked,
        group: group && open.has(group) ? group : null,
        recycled: pref.recycled,
        lifetime: pref.lifetime,
      });
    }
    if (team) for (const member of team.members) add('developer', member.module, member.workerId);
    else add('developer', 'Worker');
    if (source.reviewer) add('reviewer', 'Reviewer');
  }
  return { sessions, workers: sortRows([...workers.values()], view.workers) };
}
type Directory = ReturnType<typeof collect>;
const cache = new WeakMap<Journal, { trust: number; cursor: number; revision: number; rows: Directory }>();
export function readDirectory(db: Journal, trust: number, after: number, cursor: number) {
  const view = layout(db, trust);
  let prior = cache.get(db);
  if (!prior || prior.cursor !== cursor || prior.trust !== trust || prior.revision !== view.revision) {
    prior = { trust, cursor, revision: view.revision, rows: collect(db, trust, view) };
    cache.set(db, prior);
  }
  const { sessions, workers } = prior.rows;
  const total = sessions.length + workers.length;
  requireThat(after <= total, 'CONFLICT');
  const end = Math.min(total, after + 128);
  return sessionDirectory({
    project: db.project,
    trust,
    generation: db.generation,
    cursor,
    total,
    next: end < total ? end : null,
    revision: view.revision,
    sessions: sessions.slice(after, end),
    workers: workers.slice(Math.max(0, after - sessions.length), Math.max(0, end - sessions.length)),
  });
}
function move(order: string[], id: string, before: string | null) {
  requireThat(id !== before && (!before || order.includes(before)), 'CONFLICT');
  const next = order.filter((x) => x !== id);
  next.splice(before ? next.indexOf(before) : next.length, 0, id);
  return next;
}
function save(db: Journal, trust: number, view: Layout, subject: string) {
  view.revision++;
  db.put('session-order', String(trust), view);
  db.event({ kind: 'conversation.organized', subject, revision: view.revision });
  return { id: subject, revision: view.revision };
}
export function organize(db: Journal, trust: number, b: Extract<WebCommand, { action: 'organizeSessions' }>) {
  const view = layout(db, trust);
  requireThat(view.revision === b.revision, 'CONFLICT');
  const { sessions, workers } = collect(db, trust, view);
  const u = b.update;
  const active = sessions.filter((c) => c.state === 'open');
  if ('session' in u) {
    const row = active.find((c) => c.id === u.session);
    requireThat(row, 'DENIED');
    if (u.kind === 'collapse') {
      requireThat(row.family === 'super', 'DENIED');
      view.collapsed = view.collapsed.filter((id) => id !== row.id);
      if (u.collapsed) view.collapsed.push(row.id);
    } else {
      requireThat(!u.before || active.find((c) => c.id === u.before)?.pinned === row.pinned, 'CONFLICT');
      view.order = move(
        sessions.map((c) => c.id),
        row.id,
        u.before,
      );
    }
    return save(db, trust, view, row.id);
  }
  const worker = workers.find((w) => w.id === u.worker);
  requireThat(worker, 'DENIED');
  if (u.kind === 'group') {
    requireThat(
      !worker.recycled && (!u.group || active.some((c) => c.id === u.group && c.family === 'super')),
      'DENIED',
    );
    requireThat(
      !u.before || workers.some((w) => w.id === u.before && !w.recycled && w.group === u.group),
      'CONFLICT',
    );
    view.groups[worker.id] = u.group;
    view.workers = move(
      workers.map((w) => w.id),
      worker.id,
      u.before,
    );
    if (u.group) view.collapsed = view.collapsed.filter((id) => id !== u.group);
  } else {
    const pref = workerPreference(db, worker.id);
    if (u.kind === 'recycle') pref.recycled = u.recycled;
    else pref.lifetime = u.lifetime;
    db.put('worker-preference', worker.id, pref);
  }
  return save(db, trust, view, worker.id);
}
export function mergeSessions(
  db: Journal,
  trust: number,
  b: Extract<WebCommand, { action: 'mergeSessions' }>,
) {
  requireThat(b.session !== b.other && b.title.trim() && !/[\r\n\u2028\u2029]/u.test(b.title), 'INVALID');
  const view = layout(db, trust);
  const { workers } = collect(db, trust, view);
  const originals = [b.session, b.other].map((id, i) => {
    const c = db.need<Conversation>('conversation', id);
    requireThat(
      c.project === db.project && c.id === id && sessionFamily(db, id, trust) === 'super',
      'DENIED',
    );
    requireThat(
      c.state === 'open' &&
        c.revision === (i ? b.otherRevision : b.revision) &&
        !db.pendingRuns(id, trust).length,
      'CONFLICT',
    );
    return c;
  });
  const merged = createConversation(db, trust, cleanText(b.title.trim()));
  db.put('session-family', merged.id, { trust, family: 'super' });
  indexMerge(db, trust, merged.id, b.session, b.other);
  for (const c of originals) {
    db.put('conversation', c.id, { ...c, state: 'archived', revision: c.revision + 1 });
    db.event({ kind: 'conversation.archived', subject: c.id, session: c.id, revision: c.revision + 1 });
  }
  for (const worker of workers)
    if (worker.group === b.session || worker.group === b.other) view.groups[worker.id] = merged.id;
  save(db, trust, view, merged.id);
  return merged.id;
}
