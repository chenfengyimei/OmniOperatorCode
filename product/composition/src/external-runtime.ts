import type { ProductProject, ProductRun } from '@omnioperator/pd-contracts';
import type { WebhookDelivery } from '@omnioperator/pd-contracts/webhook-v1';
import { fault, pending, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { externalRegistry, type ExternalRegistry } from '@omnioperator/wb-contracts';
import { sourceCategory, type Job, type Source } from './external-records.js';
import type { Vault } from './connections.js';
import { acceptVerified, deliverEvent, excerpt, reportInputs, type Enqueue } from './external-delivery.js';
import { outstanding, reportKey, reportRun } from './external-jobs.js';
import { committedDelivery } from './external-history.js';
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
  function readSecret(slot: string | undefined) {
    if (!slot || !vault) return;
    try {
      const value = vault.read(slot);
      if (
        typeof value !== 'string' ||
        value.trim() !== value ||
        !value.isWellFormed() ||
        Array.from(value).length < 16
      )
        return;
      return value;
    } catch {
      // A read failure cannot fall back to an earlier credential.
      return;
    }
  }
  function current(s: Source) {
    const p = project();
    const row = db.get<Source>('external-source', s.id);
    return (
      !stopped.signal.aborted &&
      p.trusted &&
      p.id === db.project &&
      p.revision === s.trust &&
      row?.id === s.id &&
      row.trust === s.trust &&
      row.slot === s.slot &&
      row.state === 'active' &&
      row.revision === s.revision
    );
  }
  function route(path: string) {
    const p = project();
    const s = sources(db, p.revision).find((s) => s.path === path && !scheduled(s));
    requireThat(s && current(s) && s.slot && vault, 'DENIED');
    const secret = readSecret(s.slot);
    requireThat(secret, 'UNAVAILABLE');
    return {
      adapter: s.adapter,
      source: s.source,
      kind: s.kind,
      secret,
      accept(d: WebhookDelivery) {
        // Adapter verification may yield. An in-place Vault rotation does not
        // necessarily change the source revision.
        requireThat(current(s) && readSecret(s.slot) === secret, 'DENIED');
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
    // A port is shared. Stop at the first usable route instead of calling
    // the system keyring for every configured source on every clock tick.
    const usable = (s: Source) => !scheduled(s) && !!readSecret(s.slot);
    for (const [key, ctrl] of pendingReads)
      if (!rows.some((s) => key === s.id + ':' + s.revision)) ctrl.abort();
    if (!rows.some(usable)) {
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
        if (stopped.signal.aborted || !rows.some((s) => s.slot && current(s) && usable(s))) {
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
      let run: ProductRun | undefined;
      let issueFromJob: string | undefined;
      if (job?.revision === s.revision) {
        try {
          requireThat(job.id === s.id, 'DENIED');
          if (job.run) run = reportRun(db, row, job);
          issueFromJob = job.issue;
        } catch (error) {
          issueFromJob = externalFault(error);
        }
      }
      const secretReady = !!readSecret(slot);
      const endpoint =
        state === 'active' && !scheduled(row) && secretReady && listener
          ? 'http://127.0.0.1:' + listener.port + s.path
          : undefined;
      const issue =
        (state === 'paused' && db.get('external-activation', s.id) ? 'ACTIVATION_REQUIRED' : undefined) ??
        issueFromJob ??
        (state === 'active' && !scheduled(row) && !endpoint
          ? slot
            ? secretReady
              ? 'LISTENER_UNAVAILABLE'
              : 'SECRET_UNAVAILABLE'
            : 'SECRET_REQUIRED'
          : undefined);
      visible.push({
        ...s,
        state,
        category: sourceCategory(row),
        secretConfigured: secretReady,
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
      const saved = outstanding(db, job);
      if (!saved) return;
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
    requireThat(current(s) && outstanding(db, job), 'DENIED');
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
    requireThat(current(s) && outstanding(db, job), 'DENIED');
    if (s.adapter === 'url') {
      requireThat(data, 'UNAVAILABLE');
      publish(s, job, data);
      return;
    }
    requireThat(!s.url || data, 'UNAVAILABLE');
    requireThat(s.task && s.producer, 'INVALID');
    if (s.worker) validateRecipient(db, s.trust, { session: s.producer, worker: s.worker });
    else {
      const owner = db.need<{ trust: number; source: string }>('external-worker', s.producer);
      requireThat(owner.source === s.id && owner.trust === s.trust, 'DENIED');
    }
    const producer = s.producer;
    const prompt = {
      name: s.name,
      task: s.task,
      ...(data && { document: excerpt(data) }),
      messages: reportInputs(db, s),
    };
    sync(s.trust);
    db.atomic(() => {
      requireThat(outstanding(db, job), 'DENIED');
      const run = enqueue(
        { project: db.project, session: producer, key: reportKey(job), mode: 'ask', prompt },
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
    if (job && job.id !== s.id) return;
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
        const run = reportRun(db, s, item);
        if (pending(run)) return;
        if (run.state !== 'completed' || !run.answer) {
          finish(item, run.state.toUpperCase());
          return;
        }
        publish(s, item, run.answer);
      } else if (!s.url) start(s, item);
      else if (!pendingReads.has(key)) {
        // Only a claimed read needs recovery. A committed delivery can be
        // reconciled without a network adapter, even in an offline host.
        if (item.issue === 'READING') {
          const id = 'url-' + digest([s.id, s.revision, item.slot]);
          finish(item, committedDelivery(db, s.trust, s.id, id) ? undefined : 'INTERRUPTED');
          return;
        }
        requireThat(port, 'UNAVAILABLE');
        db.atomic(() => db.put('external-job', s.id, { ...item, issue: 'READING' }));
        const ctrl = new AbortController();
        pendingReads.set(key, ctrl);
        const signal = AbortSignal.any([ctrl.signal, stopped.signal, AbortSignal.timeout(15000)]);
        void readDocument(port, s.url, signal)
          .then((value) => {
            signal.throwIfAborted();
            start(s, item, value);
          })
          .catch((e) => {
            if (!stopped.signal.aborted) finish(item, externalFault(e));
          })
          .finally(() => pendingReads.delete(key));
      }
    } catch (e) {
      finish(item, externalFault(e));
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
      await opening;
      await listener?.close();
    },
  };
}

// An adapter may ignore the abort request or throw synchronously. Release
// the scheduler slot in either case and ignore any later response.
async function readDocument(port: ExternalPort, url: string, signal: AbortSignal) {
  const aborted = Promise.withResolvers<never>();
  const cancel = () => aborted.reject(signal.reason);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    return await Promise.race([port.read(url, signal), aborted.promise]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

function externalFault(error: unknown) {
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError'))
    return 'TIMEOUT';
  return fault(error);
}
