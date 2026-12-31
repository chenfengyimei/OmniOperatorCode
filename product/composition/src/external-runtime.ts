import type { ProductProject, ProductRun } from '@omnioperator/pd-contracts';
import type { WebhookDelivery } from '@omnioperator/pd-contracts/webhook-v1';
import { fault, pending, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { externalRegistry, type ExternalRegistry } from '@omnioperator/wb-contracts';
import { sourceCategory, type Job, type Source } from './external-records.js';
import type { Vault } from './connections.js';
import { acceptVerified, deliverEvent, excerpt, reportInputs, type Enqueue } from './external-delivery.js';
import {
  nextTime,
  updateActivity,
  reserveJob,
  scheduled,
  sources,
  subscriptions,
  validateRecipient,
} from './external-events.js';

type Listener = { port: number; close: () => Promise<void> };
export type ExternalPort = {
  listen: (
    port: number,
    route: (path: string) => {
      adapter: Source['adapter'];
      kind: string;
      source: string;
      secret: string;
      accept: (delivery: WebhookDelivery) => void;
    },
  ) => Promise<Listener>;
  read: (url: string, signal: AbortSignal) => Promise<string>;
};
export function externalRuntime(
  db: Journal,
  project: () => ProductProject,
  enqueue: Enqueue,
  sync: (trust: number) => unknown,
  wake: () => void,
  vault?: Vault,
  port?: ExternalPort,
) {
  let listener: Listener | undefined;
  let opening: Promise<void> | undefined;
  let retryAt = 0;
  const stopped = new AbortController();
  const pendingReads = new Map<string, AbortController>();
  const secrets = new Map<string, string>();
  function current(s: Source) {
    const p = project();
    const row = db.get<Source>('external-source', s.id);
    return (
      !stopped.signal.aborted &&
      p.trusted &&
      p.revision === s.trust &&
      row?.state === 'active' &&
      row.revision === s.revision
    );
  }
  function route(path: string) {
    const p = project();
    const s = sources(db, p.revision).find((s) => s.path === path && !scheduled(s));
    requireThat(s && current(s) && s.slot && vault, 'DENIED');
    const secret = secrets.get(s.slot) ?? vault.read(s.slot);
    requireThat(secret, 'UNAVAILABLE');
    secrets.set(s.slot, secret);
    return {
      adapter: s.adapter,
      source: s.source,
      kind: s.kind,
      secret,
      accept(d: WebhookDelivery) {
        requireThat(current(s), 'DENIED');
        sync(s.trust);
        acceptVerified(db, p, s, d, enqueue);
        wake();
      },
    };
  }
  async function reconcile() {
    if (stopped.signal.aborted) return;
    let rows: Source[] = [];
    try {
      const p = project();
      if (p.trusted) rows = sources(db, p.revision).filter((s) => s.state === 'active');
    } catch {
      // Missing or moved project roots cannot keep a listener alive.
    }
    const slots = new Set(rows.map((s) => s.slot).filter(Boolean));
    for (const slot of secrets.keys()) if (!slots.has(slot)) secrets.delete(slot);
    for (const [key, ctrl] of pendingReads)
      if (!rows.some((s) => key === s.id + ':' + s.revision)) ctrl.abort();
    if (!slots.size) {
      const old = listener;
      listener = undefined;
      await old?.close();
      return;
    }
    if (opening) return opening;
    if (listener || !port || retryAt > db.now()) return;
    opening = (async () => {
      let next: Listener | undefined;
      try {
        next = await port.listen(db.get<number>('external-runtime', 'port') ?? 0, route);
        if (stopped.signal.aborted || !rows.some((s) => s.slot && current(s))) {
          await next.close();
          return;
        }
        const { port: boundPort } = next;
        db.atomic(() => db.put('external-runtime', 'port', boundPort));
        listener = next;
      } catch {
        retryAt = db.now() + 30000;
        await next?.close();
      } finally {
        opening = undefined;
      }
    })();
    return opening;
  }
  function registry(trust: number) {
    const visible: ExternalRegistry['sources'] = [];
    for (const row of sources(db, trust)) {
      const { slot, trust: _, state, ...s } = row;
      if (state === 'deleted') continue;
      const job = db.get<Job>('external-job', s.id);
      const run = job?.run && job.revision === s.revision ? db.get<ProductRun>('run', job.run) : undefined;
      const endpoint =
        state === 'active' && slot && listener ? 'http://127.0.0.1:' + listener.port + s.path : undefined;
      const issue =
        (state === 'paused' && db.get('external-activation', s.id) ? 'ACTIVATION_REQUIRED' : undefined) ??
        (job?.revision === s.revision ? job.issue : undefined) ??
        (state === 'active' && !scheduled(row) && !endpoint
          ? slot
            ? 'LISTENER_UNAVAILABLE'
            : 'SECRET_REQUIRED'
          : undefined);
      visible.push({
        ...s,
        state,
        category: sourceCategory(row),
        secretConfigured: !!slot,
        ...(endpoint && { endpoint }),
        ...(issue && { issue }),
        ...(run && { lastRun: run.id, lastState: run.state }),
      });
    }
    return externalRegistry({
      project: db.project,
      trust,
      generation: db.generation,
      sources: visible,
      subscriptions: subscriptions(db, trust),
    });
  }
  function finish(job: Job, issue?: string) {
    db.atomic(() => {
      const saved = db.need<Job>('external-job', job.id);
      if (saved.slot !== job.slot || saved.done) return;
      const { issue: _, ...completed } = saved;
      db.put('external-job', job.id, { ...completed, done: true, ...(issue && { issue }) });
      const source = db.need<Source>('external-source', job.id);
      if (db.get('external-runtime', 'active') === source.trust) updateActivity(db, source.trust);
      db.event({
        kind: issue ? 'external.stopped' : 'external.finished',
        subject: job.id,
        revision: job.revision,
      });
    });
  }
  function publish(s: Source, job: Job, text: string) {
    requireThat(current(s), 'DENIED');
    sync(s.trust);
    // Compare only to the last committed document. A -> B -> A is a real
    // change. The slot, rather than the content, identifies a delivery.
    const document = job.run ? undefined : digest([s.url, text]);
    if (document && db.get('external-document', s.id) === document) {
      finish(job);
      return;
    }
    const deliveryId = job.run ?? 'url-' + digest([s.id, s.revision, job.slot]);
    const { content, truncated } = excerpt(text);
    deliverEvent(
      db,
      project(),
      s,
      {
        kind: s.kind,
        source: s.source,
        deliveryId,
        receivedAt: db.now(),
        event: { text: content, truncated },
      },
      enqueue,
      job.run,
      document,
    );
    finish(job);
    wake();
  }
  function start(s: Source, job: Job, data?: string) {
    requireThat(current(s), 'DENIED');
    if (s.adapter === 'url') {
      requireThat(data, 'UNAVAILABLE');
      publish(s, job, data);
      return;
    }
    requireThat(s.task && s.producer, 'INVALID');
    if (s.worker) validateRecipient(db, s.trust, { session: s.producer, worker: s.worker });
    else {
      const owner = db.need<{ trust: number; source: string }>('external-worker', s.producer);
      requireThat(owner.source === s.id && owner.trust === s.trust, 'DENIED');
    }
    const producer = s.producer;
    const input = reportInputs(db, s);
    const read = data ? excerpt(data) : undefined;
    const readLimit = input.length ? 11000 : 24000;
    const document = read && Array.from(read.content).slice(0, readLimit).join('');
    // Leave room in the PD message for the assignment and 32 source labels.
    const limit = Math.floor((document ? 11000 : 22000) / (input.length || 1));
    const messages = input.map(({ at, name, community, content, truncated }) => {
      // Include the reported result and revision inside the existing per-row allowance.
      const entry = community
        ? [
            community.type,
            community.merged ? 'merged' : community.status,
            community.review,
            community.conclusion,
            community.reviewSha ?? community.mergeSha ?? community.sha,
            content,
          ]
            .filter(Boolean)
            .join(' ')
        : content;
      const text = Array.from(entry).slice(0, limit).join('');
      return [at, name, truncated || text !== entry ? '（摘录）' : '', text].filter(Boolean).join(' ');
    });
    const text = [
      '【Worker · ' + s.name + '】',
      s.task,
      ...(document && read
        ? ['网页内容' + (read.truncated || document !== read.content ? '（摘录）' : ''), document]
        : []),
      ...(messages.length ? ['过去 24 小时内最近的订阅消息（最多 32 条）', ...messages] : []),
    ].join('\n');
    sync(s.trust);
    db.atomic(() => {
      const run = enqueue(
        { project: db.project, session: producer, key: digest([job.id, job.slot]), mode: 'ask', text },
        true,
      );
      db.put('external-producer', run, {
        source: s.id,
        revision: s.revision,
        trust: s.trust,
        attached: !!data,
      });
      db.put('external-job', job.id, { ...job, run });
    });
    wake();
  }
  function tickSource(s: Source) {
    const key = s.id + ':' + s.revision;
    let job = db.get<Job>('external-job', s.id);
    if (job && !job.done && job.revision !== s.revision) {
      finish(job, 'STALE');
      return;
    }
    if (!job || job.done) {
      if (!s.schedule || !s.nextAt || s.nextAt > db.now()) return;
      const schedule = s.schedule;
      db.atomic(() => {
        reserveJob(db, s, 'slot-' + s.nextAt);
        db.put('external-source', s.id, { ...s, nextAt: nextTime(db.now(), schedule) });
      });
      job = db.need<Job>('external-job', s.id);
    }
    const item = job;
    try {
      if (item.run) {
        const run = db.need<ProductRun>('run', item.run);
        if (pending(run)) return;
        requireThat(
          run.session === s.producer &&
            db.need<{ source: string }>('external-producer', run.id).source === s.id,
          'DENIED',
        );
        if (run.state !== 'completed' || !run.answer) {
          finish(item, run.state.toUpperCase());
          return;
        }
        publish(s, item, run.answer);
      } else if (!s.url) start(s, item);
      else if (!pendingReads.has(key)) {
        requireThat(port, 'UNAVAILABLE');
        // Claim the read durably. A lost response never automatically repeats a
        // fetch or a charged model request in the same schedule slot.
        if (item.issue === 'READING') {
          finish(item, 'INTERRUPTED');
          return;
        }
        db.atomic(() => db.put('external-job', s.id, { ...item, issue: 'READING' }));
        const ctrl = new AbortController();
        pendingReads.set(key, ctrl);
        void port
          .read(s.url, AbortSignal.any([ctrl.signal, stopped.signal, AbortSignal.timeout(15000)]))
          .then((value) => {
            if (!stopped.signal.aborted) start(s, item, value);
          })
          .catch((e) => {
            if (!stopped.signal.aborted) finish(item, fault(e));
          })
          .finally(() => pendingReads.delete(key));
      }
    } catch (e) {
      finish(item, fault(e));
    }
  }
  function tick() {
    if (stopped.signal.aborted) return;
    try {
      if (!db.get('external-runtime', 'active') && !listener && !opening && !pendingReads.size) return;
      const p = project();
      if (p.trusted)
        for (const s of sources(db, p.revision)) if (s.state === 'active' && scheduled(s)) tickSource(s);
    } catch {
      /* Reconcile also closes the listener if the project is no longer trusted. */
    }
    void reconcile().catch(() => {});
  }
  const timer = setInterval(tick, 2000);
  timer.unref();
  tick();
  return {
    registry,
    reconcile,
    tick,
    async close() {
      stopped.abort();
      clearInterval(timer);
      secrets.clear();
      await opening;
      await listener?.close();
    },
  };
}
