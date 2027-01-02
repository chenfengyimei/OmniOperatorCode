import type { Conversation, ProductProject } from '@omnioperator/pd-contracts';
import { cleanText, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { type Vault, VaultUnavailable } from './connections.js';
import type { ExternalWrite, Job, Save, Source, Subscription } from './external-records.js';
import { routeKey } from './external-history.js';
import { createConversation } from './history.js';
import { readDirectory } from './session-directory.js';
import { sessionFamily } from './session-mode.js';
import { workerPreference, workerRowId } from './worker-directory.js';
import { origin } from './worker-links.js';
import { linkedWorker, linkWorker } from './worker-thread.js';

export function sources(db: Journal, trust: number) {
  return db.list<Source>('external-source').filter((s) => s.trust === trust && s.state !== 'deleted');
}
export function subscriptions(db: Journal, trust: number) {
  return db.list<Subscription>('external-sub:' + trust);
}
export function sourceRow(db: Journal, p: ProductProject, id: string) {
  const s = db.need<Source>('external-source', id);
  requireThat(
    p.trusted && p.id === db.project && s.id === id && s.trust === p.revision && s.state !== 'deleted',
    'DENIED',
  );
  return s;
}
export const scheduled = (s: Pick<Source, 'adapter'>) => s.adapter === 'agent' || s.adapter === 'url';
export function nextTime(now: number, schedule: string) {
  if (schedule.startsWith('every:')) return now + 60000 * Number(schedule.slice(6));
  const date = new Date(now);
  date.setHours(Number(schedule.slice(0, 2)), Number(schedule.slice(3)), 0, 0);
  if (date.getTime() <= now) date.setDate(date.getDate() + 1);
  return date.getTime();
}
function sessionRow(db: Journal, id: string) {
  const c = db.need<Conversation>('conversation', id);
  requireThat(c.id === id && c.project === db.project && c.state === 'open', 'CONFLICT');
  return c;
}
// A directory Worker can exist before its first chat. Create its normal
// continuation once, in the same transaction as the new subscription.
export function workerSession(db: Journal, trust: number, id: string) {
  for (let after: number | null = 0; after !== null; ) {
    const page = readDirectory(db, trust, after, db.cursor());
    const w = page.workers.find((row) => row.id === id || row.workerId === id || row.linked === id);
    if (w) {
      requireThat(!w.recycled, 'DENIED');
      const linked = linkedWorker(db, trust, w);
      const session = linked.id ?? createConversation(db, trust, 'Worker · ' + w.id.slice(0, 8)).id;
      if (!linked.id) linkWorker(db, trust, w, session);
      sessionRow(db, session);
      return { worker: w.id, session };
    }
    after = page.next;
  }
  throw Error('DENIED');
}
// A dedicated reporter has a real conversation, but no engineering roster.
// Never resolve it from a title or treat an ordinary Work chat as a Worker.
function reporter(db: Journal, trust: number, session: string) {
  const owner = db.get<{ trust: number; source: string }>('external-worker', session);
  if (!owner || owner.trust !== trust) return;
  const row = db.need<Source>('external-source', owner.source);
  if (row.trust === trust && row.producer === session && !row.worker && row.state !== 'deleted') return row;
  return;
}
function detachReporter(db: Journal, row: Source) {
  if (!row.producer || row.worker) return;
  db.remove('external-worker', row.producer);
  for (const sub of subscriptions(db, row.trust))
    if (sub.session === row.producer) db.remove('external-sub:' + row.trust, sub.id);
}
export function validateRecipient(db: Journal, trust: number, target: { session: string; worker?: string }) {
  sessionRow(db, target.session);
  if (target.worker) {
    if (target.worker === target.session) {
      requireThat(reporter(db, trust, target.session)?.state === 'active', 'DENIED');
      return;
    }
    const link = origin(db, trust, target.session);
    requireThat(
      link &&
        workerRowId(db, trust, link.role, link.identity ?? link.run) === target.worker &&
        !workerPreference(db, target.worker).recycled &&
        db.need<Conversation>('conversation', link.session).state !== 'cleared' &&
        linkedWorker(db, trust, link).id === target.session,
      'DENIED',
    );
  } else requireThat(sessionFamily(db, target.session, trust) !== 'direct', 'CONFLICT');
}
function subscribe(
  db: Journal,
  p: ProductProject,
  b: Extract<ExternalWrite, { action: 'externalSubscribe' | 'externalUnsubscribe' }>,
) {
  const source = sourceRow(db, p, b.source);
  const kind = 'external-sub:' + p.revision;
  const old = subscriptions(db, p.revision).find(
    (s) => s.source === b.source && (s.session === b.session || s.worker === b.session),
  );
  if (b.action === 'externalUnsubscribe') {
    requireThat(old && old.revision === b.revision, 'CONFLICT');
    db.remove(kind, old.id);
    db.event({
      kind: 'external.unsubscribed',
      subject: old.id,
      session: old.session,
      revision: old.revision + 1,
    });
    return { id: old.id, revision: old.revision + 1 };
  }
  const dedicated = reporter(db, p.revision, b.session);
  const target: { worker?: string; session: string } = dedicated
    ? { session: b.session, worker: b.session }
    : db.get('conversation', b.session) && !db.get('worker-source', b.session)
      ? { session: b.session }
      : workerSession(db, p.revision, b.session);
  if (dedicated) sessionRow(db, target.session);
  else validateRecipient(db, p.revision, target);
  requireThat(
    source.producer !== target.session && (!source.worker || source.worker !== target.worker),
    'CONFLICT',
  );
  const id = digest([source.id, target.worker ?? target.session]);
  requireThat(b.revision === 0 && !old && !db.get(kind, id), 'CONFLICT');
  requireThat(subscriptions(db, p.revision).length < 16384, 'BUDGET');
  const revision = db.cursor() + 1;
  db.put(kind, id, { id, source: source.id, ...target, revision } satisfies Subscription);
  db.event({ kind: 'external.subscribed', subject: id, session: target.session, revision });
  return { id, revision };
}
function save(db: Journal, p: ProductProject, b: Save, agent: boolean, slot?: string) {
  const { key: _, action: __, secret: ___, id, revision, state, ...fields } = b;
  const old = id ? sourceRow(db, p, id) : undefined;
  requireThat(old ? old.revision === revision : revision === undefined, 'CONFLICT');
  const trust = p.revision;
  for (const v of [b.name, b.kind, b.source, b.path, b.description, b.task, b.url])
    if (v !== undefined && v !== '') cleanText(v);
  requireThat(!['github', 'gitee'].includes(b.adapter) || b.kind === b.adapter, 'INVALID');
  requireThat(
    !old || (old.adapter === b.adapter && old.kind === b.kind && old.source === b.source),
    'CONFLICT',
  );
  requireThat(b.adapter === 'agent' ? !!b.task : !b.worker && !b.task, 'INVALID');
  requireThat(scheduled(b) ? !slot : !b.schedule && !b.url, 'INVALID');
  requireThat(b.adapter !== 'url' || !!b.url, 'INVALID');
  if (b.url) {
    const url = URL.parse(b.url);
    requireThat(
      url &&
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        !url.hash &&
        !url.port &&
        ![...url.searchParams.keys()].some((k) => /key|secret|auth|password|token|signature/i.test(k)),
      'INVALID',
    );
  }
  const rows = sources(db, trust);
  requireThat(old || rows.length < 4096, 'BUDGET');
  requireThat(
    !rows.some(
      (s) =>
        s.id !== id &&
        ((!scheduled(b) && !scheduled(s) && s.path === b.path) ||
          (s.kind === b.kind && s.source === b.source)),
    ),
    'CONFLICT',
  );
  const key = routeKey(b.kind, b.source);
  const reserved = db.get<string>('external-route', key);
  const reservedSource = reserved ? db.get<Source>('external-source', reserved) : undefined;
  // A deleted source no longer owns its ingress route. Older versions left
  // the pointer behind, which made a route permanently unavailable even
  // though the listener had already stopped accepting it. Remove only an
  // exact same-trust tombstone, never a live route from another source.
  if (reserved && reservedSource?.trust === trust && reservedSource.state === 'deleted') {
    db.remove('external-route', key);
  }
  const currentRouteOwner = db.get<string>('external-route', key);
  const currentSource = currentRouteOwner ? db.get<Source>('external-source', currentRouteOwner) : undefined;
  requireThat(
    !currentRouteOwner ||
      currentRouteOwner === id ||
      (currentSource !== undefined && currentSource.trust !== trust),
    'CONFLICT',
  );
  const next: Source = {
    ...fields,
    id: id ?? db.id(),
    trust,
    revision: (revision ?? 0) + 1,
    state: state ?? old?.state ?? 'active',
  };
  const credential = slot ?? old?.slot;
  if (credential) next.slot = credential;
  // A model may prepare a network read but cannot address a new public host
  // or change a scheduled prompt under a user's prior activation.
  if (
    agent &&
    scheduled(b) &&
    (b.url !== old?.url || b.task !== old?.task || b.schedule !== old?.schedule || b.worker !== old?.worker)
  ) {
    next.state = 'paused';
    db.put('external-activation', next.id, true);
  }
  if (!agent) db.remove('external-activation', next.id);
  if (agent && db.get('external-activation', next.id)) next.state = 'paused';
  if (b.adapter === 'agent') {
    if (b.worker) {
      const target = workerSession(db, trust, b.worker);
      next.worker = target.worker;
      next.producer = target.session;
    } else {
      next.producer =
        old?.producer && !old.worker
          ? old.producer
          : createConversation(db, trust, 'Worker · ' + Array.from(b.name).slice(0, 64).join('')).id;
      db.put('external-worker', next.producer, { trust, source: next.id });
      db.put('session-family', next.producer, { trust, family: 'direct' });
    }
    requireThat(
      !subscriptions(db, trust).some(
        (s) =>
          s.source === next.id && (s.session === next.producer || (s.worker && s.worker === next.worker)),
      ),
      'CONFLICT',
    );
    if (old && old.producer !== next.producer) detachReporter(db, old);
  }
  if (next.schedule && next.state === 'active') next.nextAt = nextTime(db.now(), next.schedule);
  db.put('external-route', key, next.id);
  return persist(db, next, old ? 'updated' : 'created');
}
function persist(db: Journal, row: Source, action: string) {
  const { id, revision } = row;
  db.put('external-source', id, row);
  updateActivity(db, row.trust);
  db.event({ kind: 'external.' + action, subject: id, revision });
  return { id, revision };
}
// Dormant projects only need a child for a live callback, a clock, or
// unfinished work. A manual-only card must not occupy a host forever.
export function updateActivity(db: Journal, trust: number) {
  const active = sources(db, trust).some((s) => {
    if (s.state !== 'active') return false;
    if (s.slot || s.schedule) return true;
    const job = db.get<Job>('external-job', s.id);
    return job && job.revision === s.revision && !job.done;
  });
  db.put('external-runtime', 'active', active ? trust : 0);
}
export function reserveJob(db: Journal, s: Source, slot: string) {
  requireThat(scheduled(s) && s.state === 'active', 'CONFLICT');
  const prior = db.get<Job>('external-job', s.id);
  requireThat(!prior || prior.done || prior.revision !== s.revision, 'CONFLICT');
  const job: Job = { id: s.id, revision: s.revision, slot };
  db.put('external-job', s.id, job);
  db.put('external-runtime', 'active', s.trust);
  db.event({ kind: 'external.scheduled', subject: s.id, revision: s.revision });
  return { id: s.id, revision: s.revision };
}
// The DB intent contains no credential material. Rotate into a fresh slot,
// and retire the previous slot only after the new reference is durable.
export function changeExternal(
  db: Journal,
  p: ProductProject,
  b: ExternalWrite,
  agent = false,
  vault?: Vault,
  onCreate?: (row: Source) => void,
) {
  requireThat(p.id === db.project && p.trusted, 'DENIED');
  const secret = b.action === 'externalSourceSave' ? b.secret : undefined;
  requireThat(!onCreate || (agent && b.action === 'externalSourceSave' && !b.id), 'DENIED');
  const key = agent ? 'agent:' + b.key : b.key;
  const scoped = secret ? { action: b.action, key } : b;
  requireThat(!agent || !secret, 'DENIED');
  let retired: string | undefined;
  const result = db.command(key, [p.id, p.revision, scoped], () => {
    if (b.action === 'externalSubscribe' || b.action === 'externalUnsubscribe') return subscribe(db, p, b);
    const old = b.id ? sourceRow(db, p, b.id) : undefined;
    if (b.action === 'externalSourceSave') {
      const slot = secret ? 'external:' + db.id() : undefined;
      const result = save(db, p, b, agent, slot);
      if (onCreate) onCreate(sourceRow(db, p, result.id));
      if (slot && secret) {
        requireThat(!agent && vault, 'DENIED');
        try {
          vault.store(slot, secret);
        } catch {
          throw new VaultUnavailable('UNAVAILABLE');
        }
        retired = old?.slot;
      }
      return result;
    }
    requireThat(old && b.revision === old.revision, 'CONFLICT');
    if (b.action === 'externalRun') return reserveJob(db, old, 'manual-' + key);
    const next = { ...old, revision: old.revision + 1 };
    delete next.nextAt;
    if (b.state === 'delete') {
      next.state = 'deleted';
      detachReporter(db, old);
      retired = old.slot;
      delete next.slot;
      for (const s of subscriptions(db, p.revision))
        if (s.source === old.id) db.remove('external-sub:' + p.revision, s.id);
    } else {
      next.state = b.state === 'pause' ? 'paused' : 'active';
      if (next.state === 'active') {
        requireThat(!agent || !db.get('external-activation', old.id), 'DENIED');
        db.remove('external-activation', old.id);
        if (next.schedule) next.nextAt = nextTime(db.now(), next.schedule);
      }
    }
    return persist(db, next, next.state);
  });
  if (retired)
    try {
      vault?.remove(retired);
    } catch {
      /* An orphan cannot be reached from an active source. */
    }
  return result;
}
