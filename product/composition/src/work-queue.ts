import type { Conversation, ProductApproval, ProductInput, ProductRun } from '@omnioperator/pd-contracts';
import { cleanText, pending, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import type { ThreadPage, WebCommand } from '@omnioperator/wb-contracts';
import { hasTurnReference, requestedTarget, targetFiles } from './build-target.js';
import { runModel } from './connections.js';
import { objectiveLimit as limit } from './model-context.js';
import { saveInstruction } from './project-save.js';
import { conversationMode } from './session-mode.js';
import { readSteps, reportedMembers } from './team-records.js';
import type { Guidance, Update } from './team-tasks.js';
import { acceptedIntent } from './web-intent.js';
import { moduleSelector, ownsNewPath, type Roster, roster } from './worker-directory.js';
import { createdByDeveloper } from './worker-steps.js';
import { linkedId } from './worker-thread.js';

export type FollowUp = Extract<WebCommand, { action: 'submit' }>['followUp'];
type Route = Extract<WebCommand, { action: 'routeMessage' | 'moveMessage' }>;
type Row = NonNullable<ThreadPage['queue']>[number];
// The dependency and the live destination differ when more than one message waits.
type Waiting = Omit<Row, 'text' | 'canSteer'> & {
  run: string;
  session: string;
  trust: number;
  choice?: string;
  auto?: true;
};
type Cancel = (run: ProductRun) => string;
// Insertion order is not execution order after a move. The PD predecessor
// links are the only source of truth for display, delivery and append.
function waiting(db: Journal) {
  const links = db.list<Waiting>('run-after');
  const byId = new Map(links.map((item) => [item.id, item]));
  // Resolve each predecessor once, including after a drag has changed the
  // chain. Walking to the head on every sort comparison stalls long queues.
  const depths = new Map<Waiting, number>();
  const depth = (item: Waiting) => {
    if (depths.has(item)) return depths.get(item) ?? 0;
    const path: Waiting[] = [];
    let prior: Waiting | undefined = item;
    while (prior && !depths.has(prior)) {
      requireThat(path.length < links.length, 'CONFLICT');
      path.push(prior);
      prior = byId.get(prior.run);
    }
    let n = prior ? (depths.get(prior) ?? 0) : 0;
    for (const row of path.reverse()) depths.set(row, ++n);
    return n;
  };
  return links.filter((item) => !!item.mode).sort((a, b) => depth(a) - depth(b));
}
export function queueTail(db: Journal, parents: ProductRun[]) {
  const ids = new Set(parents.map((r) => r.id));
  for (const id of Array.from(ids)) {
    const before = db.get<{ run: string }>('run-after', id);
    if (before) ids.delete(before.run);
  }
  requireThat(ids.size === 1, 'CONFLICT');
  return Array.from(ids)[0];
}

export function activeWork(db: Journal, trust: number, session: string) {
  for (const id of db.pendingRuns(session, trust)) {
    const row = db.need<ProductRun>('run', id);
    if (row.session !== session || row.mode !== 'build' || !pending(row) || db.get('run-after', row.id))
      continue;
    const source = db.get<{ run: string }>('recheck', row.id);
    const job = source ? db.need<ProductRun>('run', source.run) : row;
    if (
      job.session === session &&
      saveInstruction(db, job.id)?.trust === trust &&
      db.get<{ trust: number }>('binding', job.id)?.trust === trust
    )
      return job;
  }
  return undefined;
}

type Dispatch = ThreadPage['items'][number]['dispatch'];
export function dispatchView(db: Journal, trust: number, job: ProductRun): Dispatch {
  if (job.mode !== 'build' || conversationMode(db, job) !== 'build') return;
  if (job.state === 'cancelled') {
    const retired = db.get<{ byMain?: boolean; reason: string; target: string; workerId?: string }>(
      'message-route',
      job.id,
    );
    if (retired?.reason === 'guided' && retired.byMain !== false)
      return {
        target: retired.target,
        state: 'included',
        ...(retired.workerId && { workerId: retired.workerId }),
      };
  }
  if (job.state !== 'queued') return;
  const item = db.get<Waiting>('run-after', job.id);
  if (!item?.byMain || item.session !== job.session || item.trust !== trust) return;
  const parent = db.get<ProductRun>('run', item.target);
  const member = parent && matching(db, trust, job, parent);
  return {
    target: item.target,
    state: item.mode === 'steer' && member ? 'updating' : 'scheduled',
    ...(member && { workerId: member.workerId }),
  };
}

const nextTask =
  /(?:做完|完成|结束|处理完|改完)(?:后|之后|再)|下一(?:个|项|步|条)|继续(?:修改|开发|完成)|等.{0,24}再|另外|另一个|顺便|排队|稍后|接下来|新任务|\b(?:next task|after (?:that|this)|once done|queue|separately|later)\b/i;
const correction =
  /纠正|更正|我说错了|刚才说错|改一下方向|调整方向|当前任务|现在就|正在做|先别|先不要|不要再|别再|不对|改成|改为|换成|换为|取消刚才|补充(?:一下|要求)|注意[，,:：]|应该是|\b(?:instead|actually|correction|i meant|please stop|change direction|current task|rather than)\b/i;

// Main routes within the approved roster only. An ambiguous module, an
// unrelated target or an explicit request to wait stays a separate job.
function destination(db: Journal, text: string, team: Roster, linked?: string) {
  const ids = Array.from(
    text.matchAll(/(?:@worker[:：]|worker\s+)([a-f0-9]{8}(?:-[a-f0-9-]{27})?)(?![a-z0-9-])/gi),
    (m) => m[1]?.toLowerCase(),
  );
  const explicit = ids[0];
  if (ids.length > 1 || (!explicit && /@worker[:：]/i.test(text))) return;
  let files: string[] = [];
  let members = team.members;
  try {
    const spec = db.get<{
      spec?: { project: string; expires: number; files: string[]; createRoots?: string[] };
    }>('disclosure', team.run)?.spec;
    if (spec && (spec.project !== db.project || spec.expires <= db.now())) return;
    // These files exist only in the current candidate. Keep the sealed
    // assignment and workspace index unchanged, including on a failed save.
    if (spec?.createRoots?.length && members.length > 1) {
      const reported = reportedMembers(team, readSteps(db, team.run));
      members = members.map((m, i) => ({
        ...m,
        files: (reported[i]?.files ?? m.files).filter(
          (path) =>
            m.files.includes(path) ||
            (ownsNewPath(path, m, team.members, spec) &&
              !reported.some((peer) => peer.workerId !== m.workerId && peer.files.includes(path))),
        ),
      }));
    }
    const target = requestedTarget(text, () => [
      ...(db.get<{ file: string }[]>('workspace', 'index') ?? []),
      ...members.flatMap((m) => m.files.map((file) => ({ file }))),
    ]);
    if (target?.create || target?.newFiles?.length) return;
    if (target) files = targetFiles(target);
    const solo = members.length === 1 && members[0];
    if (solo && spec?.createRoots?.length) {
      const additions = files.filter((file) => ownsNewPath(file, solo, members, spec));
      if (additions.length)
        members = [{ ...solo, files: [...solo.files, ...createdByDeveloper(db, team.run, additions)] }];
    }
  } catch {
    return;
  }
  const eligible = members.filter(
    (m) =>
      (!linked || linked === m.workerId) &&
      (!explicit || m.workerId.startsWith(explicit)) &&
      files.every((file) => m.files.includes(file)),
  );
  if (explicit || files.length) return eligible.length === 1 ? eligible[0] : undefined;
  // Reuse the same module vocabulary as the initial Worker assignment.
  // A named module must belong to the selected Worker, even in a side chat.
  const matches = moduleSelector(text);
  const named = members.filter((m) => m.files.some((f) => text.includes(f)) || matches(m.module));
  if (named.length)
    return named.length === 1 && named[0] && eligible.includes(named[0]) ? named[0] : undefined;
  return eligible.length === 1 ? eligible[0] : undefined;
}

function matching(db: Journal, trust: number, queued: ProductRun, target: ProductRun) {
  if (
    target.state !== 'running' ||
    target.mode !== 'build' ||
    queued.state !== 'queued' ||
    queued.mode !== 'build' ||
    target.project !== db.project ||
    queued.project !== db.project ||
    db.get('recheck', target.id) ||
    db.get('mandate', queued.id) ||
    queued.revision !== 1
  )
    return;
  // Check the original PD input for every projection, route and consumption.
  // A later click or a restored queue row cannot transfer an excerpt to an
  // execution whose approval never included it.
  const input = db.need<ProductInput>('input', queued.id);
  if (
    input.session !== queued.session ||
    input.key !== queued.key ||
    input.project !== db.project ||
    input.mode !== queued.mode ||
    hasTurnReference(input.text) ||
    Array.from(input.text).length > limit
  )
    return;
  for (const r of [queued, target]) {
    const req = saveInstruction(db, r.id);
    if (
      !req ||
      req.trust !== trust ||
      req.key !== r.key ||
      req.generation !== db.generation ||
      db.get<{ trust: number }>('binding', r.id)?.trust !== trust ||
      req.permission !== (db.get<{ revision: number }>('session-permission', r.session)?.revision ?? 0) ||
      db.get<Conversation>('conversation', r.session)?.state !== 'open'
    )
      return;
  }
  const model = runModel(db, target.id),
    incoming = runModel(db, queued.id);
  const ticket = db.get<ProductApproval>('approval', target.id);
  if (
    ticket?.state !== 'approved' ||
    ticket.run !== target.id ||
    ticket.project !== db.project ||
    ticket.action !== 'execute' ||
    ticket.expires <= db.now() ||
    ticket.digest !== saveInstruction(db, target.id)?.approved ||
    !model ||
    !incoming ||
    digest(model) !== digest(incoming) ||
    digest(db.get('turn-tuning', target.id) ?? null) !== digest(db.get('turn-tuning', queued.id) ?? null) ||
    digest(db.get('turn-connection', target.id) ?? null) !==
      digest(db.get('turn-connection', queued.id) ?? null)
  )
    return;
  const team = roster(db, trust, target.id);
  if (!team || team.session !== target.session) return;
  const other = queued.session !== target.session;
  const linked = other ? linkedId(db, trust, queued.session) : undefined;
  if (
    other &&
    (!linked || db.get<{ session: string }>('worker-source', queued.session)?.session !== target.session)
  )
    return;
  return destination(db, input.text.trim(), team, linked);
}

export function registerFollowUp(db: Journal, job: ProductRun, trust: number, follow: NonNullable<FollowUp>) {
  const after = db.get<{ run: string }>('run-after', job.id);
  if (!after) return; // The prior task finished before the submission was received.
  const target = db.need<ProductRun>('run', follow.target);
  const byMain = conversationMode(db, job) === 'build';
  requireThat(byMain || follow.mode !== 'auto', 'DENIED');
  requireThat(
    target.project === db.project &&
      saveInstruction(db, target.id)?.trust === trust &&
      (target.session === job.session ||
        (linkedId(db, trust, job.session) &&
          db.get<{ session: string }>('worker-source', job.session)?.session === target.session)),
    'DENIED',
  );
  const member = matching(db, trust, job, target);
  const text = db.need<ProductInput>('input', job.id).text;
  const steer =
    member &&
    (follow.mode === 'steer' || (follow.mode === 'auto' && correction.test(text))) &&
    (!byMain || !nextTask.test(text));
  const item: Waiting = {
    run: after.run,
    id: job.id,
    session: job.session,
    trust,
    target: target.id,
    revision: 1,
    byMain,
    ...(byMain && follow.mode === 'auto' && { auto: true }),
    mode: steer ? 'steer' : 'queue',
    ...(member && { workerId: member.workerId }),
  };
  db.put('run-after', job.id, item);
}

// A missed instruction cannot silently steer another turn. Rebind only
// pending Work rows in the same conversation, with a fresh revision and
// an explicit click required to change direction again.
export function startedWork(db: Journal, trust: number, job: ProductRun) {
  for (const item of waiting(db)) {
    if (item.trust !== trust || item.session !== job.session) continue;
    if (item.target === job.id) {
      if (item.byMain && item.auto && item.mode === 'queue')
        registerFollowUp(db, db.need<ProductRun>('run', item.id), trust, { target: job.id, mode: 'auto' });
      continue;
    }
    if (item.byMain) continue;
    const { choice: _, workerId: _worker, ...prior } = item;
    db.put('run-after', item.id, { ...prior, target: job.id, mode: 'queue', revision: item.revision + 1 });
  }
}

export function queueView(db: Journal, trust: number, session: string) {
  const result: Row[] = [];
  const rows = waiting(db).filter((item) => !item.byMain && item.trust === trust && item.session === session);
  // Reserve space for the complete newest turn, metadata and JSON escaping
  // within the thread frame. Preserve all identities for optimistic moves.
  const width = Math.min(512, Math.floor(131072 / Math.max(1, rows.length)));
  for (const item of rows) {
    const job = db.need<ProductRun>('run', item.id);
    if (
      job.session !== session ||
      job.state !== 'queued' ||
      db.get<{ trust: number }>('binding', job.id)?.trust !== trust
    )
      continue;
    const parent = db.get<ProductRun>('run', item.target);
    const input = db.need<ProductInput>('input', item.id);
    requireThat(input.session === session && input.key === job.key && input.project === db.project, 'DENIED');
    const member = parent && matching(db, trust, job, parent);
    const text = Array.from(cleanText(input.text).slice(0, 2 * width))
      .slice(0, width)
      .join('');
    result.push({
      id: item.id,
      target: item.target,
      revision: item.revision,
      byMain: item.byMain,
      mode: member ? item.mode : 'queue',
      canSteer: !!member,
      ...(member && { workerId: member.workerId }),
      text,
      ...(width < 512 && text.length < input.text.length && { truncated: true as const }),
    });
  }
  return result;
}

// Never release the next job ahead of an earlier unsaved change when the
// middle of a queue is removed or consumed as a live instruction.
export function unlink(db: Journal, job: ProductRun) {
  const after = db.get<{ run: string }>('run-after', job.id);
  if (!after) return;
  for (const child of db.list<{ id?: string; run: string }>('run-after')) {
    if (child.run !== job.id) continue;
    if (child.id) db.put('run-after', child.id, { ...child, run: after.run });
    else {
      // Earlier submissions stored only the predecessor.
      for (const { id } of db.list<ProductRun>('run'))
        if (db.get<{ run: string }>('run-after', id)?.run === job.id)
          db.put('run-after', id, { id, run: after.run });
    }
  }
  db.remove('run-after', job.id);
}

function retire(db: Journal, job: ProductRun, item: Waiting, reason: 'guided' | 'removed', cancel: Cancel) {
  cancel(job);
  db.put('message-route', job.id, {
    target: item.target,
    workerId: item.workerId,
    byMain: item.byMain,
    reason,
  });
  db.remove('save-request', job.id);
}

function move(db: Journal, trust: number, command: Extract<Route, { action: 'moveMessage' }>) {
  const { session, run, revision, over, order } = command;
  const rows = queueView(db, trust, session);
  requireThat(digest(rows.map(({ id, revision }) => ({ id, revision }))) === digest(order), 'CONFLICT');
  const from = rows.findIndex((r) => r.id === run && r.revision === revision);
  const to = rows.findIndex((r) => r.id === over);
  requireThat(from >= 0 && to >= 0 && from !== to, 'CONFLICT');
  const first = Math.min(from, to),
    last = Math.max(from, to);
  const chain = rows.slice(first, last + 1).map((row) => db.need<Waiting>('run-after', row.id));
  const start = chain[0],
    end = chain.at(-1);
  requireThat(start && end, 'CONFLICT');
  // Do not move a user's message across a different conversation or a
  // Main assignment that was never part of the displayed order.
  for (const [index, item] of chain.entries()) {
    requireThat(
      (!index || chain[index - 1]?.id === item.run) && saveInstruction(db, item.id)?.trust === trust,
      'CONFLICT',
    );
  }
  const children = db.list<{ id: string; run: string }>('run-after').filter((item) => item.run === end.id);
  const [moving] = chain.splice(from - first, 1);
  requireThat(moving, 'CONFLICT');
  chain.splice(to - first, 0, moving);
  let previous = start.run;
  for (const item of chain) {
    db.put('run-after', item.id, { ...item, run: previous, revision: item.revision + 1 });
    previous = item.id;
  }
  for (const child of children) {
    requireThat(child.id, 'CONFLICT');
    db.put('run-after', child.id, { ...child, run: previous });
  }
  db.event({ kind: 'message.moved', subject: run, session, run, revision: revision + 1 });
  return { id: run, revision: revision + 1 };
}

export function routeMessage(db: Journal, trust: number, command: Route, cancel: Cancel) {
  return db.command(command.key, command, () => {
    if (command.action === 'moveMessage') return move(db, trust, command);
    const { run, session, target, revision, mode } = command;
    const item = db.need<Waiting>('run-after', run);
    const job = db.need<ProductRun>('run', run);
    requireThat(
      !item.byMain &&
        item.id === run &&
        item.session === session &&
        item.target === target &&
        item.trust === trust &&
        job.session === session &&
        job.project === db.project &&
        saveInstruction(db, job.id)?.trust === trust,
      'DENIED',
    );
    requireThat(job.state === 'queued' && item.revision === revision, 'CONFLICT');
    if (mode === 'remove') retire(db, job, item, 'removed', cancel);
    else {
      const member = matching(db, trust, job, db.need<ProductRun>('run', target));
      requireThat(
        item.mode !== mode &&
          (mode === 'queue' || (member && (!item.workerId || member.workerId === item.workerId))),
        'CONFLICT',
      );
      db.put('run-after', run, {
        ...item,
        mode,
        revision: revision + 1,
        choice: command.key,
        ...(member && { workerId: member.workerId }),
      });
      db.event({ kind: 'message.' + mode, subject: run, session, run, revision: revision + 1 });
    }
    return { id: run, revision: revision + 1 };
  });
}

export function liveGuidance(
  db: Journal,
  trust: number,
  run: ProductRun,
  cancel: Cancel,
  valid: () => boolean,
): Guidance {
  // Apply the input limit per accepted message. The exact model request,
  // including earlier directions, determines which ordered prefix fits.
  function* candidates(workerId?: string) {
    if (!valid()) return;
    const target = db.need<ProductRun>('run', run.id);
    for (const item of waiting(db)) {
      if (
        item.trust !== trust ||
        item.target !== run.id ||
        item.mode !== 'steer' ||
        (workerId && item.workerId !== workerId)
      )
        continue;
      const job = db.need<ProductRun>('run', item.id);
      const member = matching(db, trust, job, target);
      if (!member || member.workerId !== item.workerId || item.session !== job.session) continue;
      const accepted = (key: string, action: string) => acceptedIntent(db, key, trust, job.id, [action]);
      if (!accepted(job.key, 'submit') || (item.choice && !accepted(item.choice, 'routeMessage'))) continue;
      const text = cleanText(db.need<ProductInput>('input', item.id).text);
      yield { item, job, member, text };
    }
  }
  return {
    pending(file) {
      for (const { member } of candidates()) if (!file || member.files.includes(file)) return true;
      return false;
    },
    take(workerId, fits) {
      if (!waiting(db).some((item) => item.mode === 'steer' && item.target === run.id)) return [];
      // Fitting a correction can extend the model hold in its own transaction.
      // Check the same ordered messages again under the write transaction.
      const updates: Update[] = [];
      const ids: string[] = [];
      for (const { job, member, text } of candidates(workerId)) {
        const update = { workerId: member.workerId, files: member.files, text };
        if (fits && !fits([...updates, update])) break;
        ids.push(job.id);
        updates.push(update);
      }
      if (!ids.length) return [];
      db.atomic(() => {
        const current = [...candidates(workerId)].slice(0, ids.length);
        requireThat(current.length === ids.length, 'CONFLICT');
        for (const [i, { item, job, member, text }] of current.entries()) {
          requireThat(
            job.id === ids[i] &&
              text === updates[i]?.text &&
              member.workerId === updates[i]?.workerId &&
              JSON.stringify(member.files) === JSON.stringify(updates[i]?.files),
            'CONFLICT',
          );
          retire(db, job, item, 'guided', cancel);
          // Attach the user's correction to its own answer only when both
          // turns are visible in the same conversation.
          if (!item.byMain && job.session === run.session)
            db.event({
              kind: 'message.included',
              subject: run.id,
              session: job.session,
              run: job.id,
              revision: job.revision + 1,
            });
          db.event({
            kind: item.byMain ? 'main.guided' : 'message.guided',
            subject: member.workerId,
            session: run.session,
            run: run.id,
            revision: db.need<ProductRun>('run', run.id).revision,
          });
        }
      });
      return updates;
    },
  };
}
