import type { Conversation, ProductApproval, ProductProject, ProductRun } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { externalSearchFields, workbenchRequest } from '@omnioperator/wb-contracts';
import type { Vault } from './connections.js';
import { archiveReader } from './external-archive.js';
import { changeExternal, sources, subscriptions } from './external-events.js';
import { eventById, readExternalEvents } from './external-history.js';
import type { StartTask } from './external-task.js';
import { approvedTasks } from './external-task-records.js';
import {
  type ExternalAccess,
  type ExternalRecords,
  type ExternalWrite,
  type EventSearch,
  eventArguments,
  externalSnapshot,
  InvalidExternalArguments,
  receivedBy,
  type Source,
  type Subscription,
  sourceView,
  subscriptionView,
} from './external-records.js';

const states = externalSearchFields().events.progress.enum;

export function approvedExternal(
  db: Journal,
  trust: number,
  session: string,
  workerOnly: boolean,
): ExternalRecords {
  const recipients = subscriptions(db, trust);
  const head = db.get<number>('external-head', String(trust)) ?? 0;
  const worker = workerOnly
    ? { session, sources: recipients.filter((s) => s.session === session).map((s) => s.source) }
    : undefined;
  const progress: Record<string, NonNullable<EventSearch['progress']>> = Object.create(null);
  for (const [id, state] of db.deliveryProgress(trust, head, worker)) {
    requireThat(states.includes(state), 'DENIED');
    progress[id] = state as NonNullable<EventSearch['progress']>;
  }
  const snapshot = externalSnapshot(
    session,
    workerOnly,
    sources(db, trust),
    recipients,
    readExternalEvents(db, trust),
  );
  return {
    ...snapshot,
    ...(!workerOnly && { delegation: 'create-v1' as const }),
    archive: {
      project: db.project,
      trust,
      workerOnly,
      head,
      progress,
      tasks: approvedTasks(db, trust, snapshot.events, worker),
    },
  };
}

export function producerFor(db: Journal, run: ProductRun, trust: number) {
  const producer = db.get<{ source: string; revision: number; trust: number; attached: boolean }>(
    'external-producer',
    run.id,
  );
  if (!producer) return;
  const source = db.need<Source>('external-source', producer.source);
  requireThat(
    producer.trust === trust &&
      source.trust === trust &&
      source.state === 'active' &&
      source.revision === producer.revision &&
      source.producer === run.session,
    'DENIED',
  );
  return { attached: producer.attached };
}

export function externalCapabilities(
  db: Journal,
  p: ProductProject,
  run: ProductRun,
  snapshot: ExternalRecords,
  workerOnly: boolean,
  local: boolean,
  valid: () => boolean,
  vault?: Vault,
  changed?: () => void,
  taskExternal?: StartTask,
) {
  function check() {
    requireThat(
      p.trusted &&
        db.project === p.id &&
        run.project === p.id &&
        run.session === snapshot.session &&
        (!snapshot.archive ||
          (snapshot.archive.project === p.id &&
            snapshot.archive.trust === p.revision &&
            snapshot.archive.workerOnly === workerOnly)) &&
        valid() &&
        db.need<Conversation>('conversation', run.session).state === 'open',
      'DENIED',
    );
    if (!local) {
      const a = db.need<ProductApproval>('approval', run.id);
      requireThat(a.state === 'approved' && a.expires > db.now(), 'DENIED');
    }
  }
  const readPage = archiveReader(db, p, run, snapshot, workerOnly, check);
  // Never replace an approval with a fresh registry. Overlay only this
  // turn's own receipts on a detached list. The archive head stays frozen.
  const external: ExternalAccess = {
    ...snapshot,
    sources: snapshot.sources.slice(),
    // Preserve the approved bytes. Project older previews to the same
    // recipient-only view as archive reads before filtering.
    ...(workerOnly && { events: snapshot.events.flatMap((row) => receivedBy(row, run.session) ?? []) }),
    check,
    ...(readPage && { readPage }),
  };
  if (workerOnly) return { external };
  const detached = new Map<string, number>();
  function manageExternal(raw: Record<string, unknown>, onCreate?: (row: Source) => void) {
    check();
    if (raw['operation'] === 'task') {
      requireThat(!workerOnly && taskExternal, 'DENIED');
      requireThat(
        Object.keys(raw).every((key) =>
          ['operation', 'event', 'session', 'worker', 'taskOperation'].includes(key),
        ) &&
          typeof raw['event'] === 'string' &&
          (raw['session'] === undefined || typeof raw['session'] === 'string') &&
          (raw['worker'] === undefined || typeof raw['worker'] === 'string') &&
          (raw['taskOperation'] === 'review' ||
            raw['taskOperation'] === 'test' ||
            raw['taskOperation'] === 'merge-plan'),
        'INVALID',
      );
      const archive = snapshot.archive;
      // Earlier approvals do not include the task capability. Resolve older
      // immutable rows against this approval's original high-water mark.
      requireThat(archive?.tasks && !onCreate, 'DENIED');
      const event = raw['event'];
      requireThat(/^[a-f0-9]{64}$/.test(event), 'DENIED');
      const approved = eventById(db, p.revision, event, archive.head);
      const recipient = raw['session'] ?? raw['worker'] ?? run.session;
      const target = approved.targets.find(
        (t) => t.run && (t.session === recipient || t.worker === recipient),
      );
      requireThat(target && (raw['worker'] === undefined || raw['worker'] === target.worker), 'DENIED');
      const { session, worker } = target;
      const operation = raw['taskOperation'];
      const key = db.id();
      const checked = workbenchRequest({
        jsonrpc: '2.0',
        method: 'workbench.v1',
        id: key,
        params: {
          project: p.id,
          trust: p.revision,
          generation: db.generation,
          body: {
            action: 'externalTask',
            key,
            event,
            session,
            ...(worker !== undefined && { worker }),
            operation,
          },
        },
      }).params.body;
      requireThat(checked.action === 'externalTask', 'DENIED');
      return taskExternal({
        ...checked,
        key: digest([p.id, p.revision, run.id, event, session, worker, operation]),
      });
    }
    let decoded: ExternalWrite;
    try {
      decoded = agentCommand(db, p, run.session, raw);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'INVALID') throw error;
      throw new InvalidExternalArguments(
        'Invalid event parameters. No write attempted. For create use name and adapter only (website: hmac, report: agent with task, feed: url with HTTPS url). Omit path, provider, kind and worker unless explicitly specified. To subscribe use the returned source ID and omit session for the current chat.',
      );
    }
    const command = decoded;
    const link = command.action === 'externalSubscribe' || command.action === 'externalUnsubscribe';
    const id = link ? command.source : command.id;
    const prior = external.sources.find((s) => s.id === id);
    requireThat(!id || prior, 'DENIED');
    const { key: _, ...effect } = command;
    const target = link ? digest([command.source, command.session]) : '';
    const key = digest([
      p.id,
      p.revision,
      run.id,
      effect,
      command.action === 'externalSubscribe' ? (detached.get(target) ?? 0) : 0,
    ]);
    const before = db.cursor();
    const result = changeExternal(db, p, { ...command, key }, true, vault, onCreate);
    const wrote = db.cursor() !== before;
    if (wrote) changed?.();
    if (link) {
      if (wrote && prior) {
        const subscriptions = prior.subscriptions.slice();
        if (command.action === 'externalSubscribe') {
          const sub = db.need<Subscription>('external-sub:' + p.revision, result.id);
          subscriptions.push(subscriptionView(sub));
        } else {
          detached.set(target, result.revision);
          const index = subscriptions.findIndex((s) => s.revision === command.revision);
          if (index >= 0) {
            const old = subscriptions.splice(index, 1)[0];
            if (old)
              for (const recipient of [old.session, old.worker])
                if (recipient) detached.set(digest([command.source, recipient]), result.revision);
          }
        }
        external.sources[external.sources.indexOf(prior)] = { ...prior, subscriptions };
      }
      return result;
    }
    if (command.action === 'externalRun') return result;
    const saved = db.need<Source>('external-source', result.id);
    if (wrote) {
      // Detaching a dedicated reporter also removes it from every input.
      // Mirror only those removals, never another client's new subscribers.
      const reporter = prior?.producer;
      if (reporter && !prior.worker && (saved.state === 'deleted' || saved.producer !== reporter)) {
        for (const [i, row] of external.sources.entries()) {
          if (row === prior || !row.subscriptions.some((s) => s.session === reporter)) continue;
          external.sources[i] = {
            ...row,
            subscriptions: row.subscriptions.filter((s) => s.session !== reporter),
          };
        }
      }
      const position = prior ? external.sources.indexOf(prior) : external.sources.length;
      if (saved.state === 'deleted') external.sources.splice(position, 1);
      else external.sources[position] = sourceView(saved, prior?.subscriptions ?? []);
    }
    if (command.action !== 'externalSourceSave') return result;
    return {
      ...result,
      source: result.id,
      state: saved.state,
      ...(saved.producer && { producer: saved.producer }),
      secretConfigured: !!saved.slot,
      requiresActivation: !!db.get('external-activation', result.id),
    };
  }
  return { external, manageExternal };
}

export function agentCommand(
  db: Journal,
  p: ProductProject,
  session: string,
  raw: Record<string, unknown>,
): ExternalWrite {
  const args = eventArguments(raw, session);
  const { operation, source, provider, revision, ...fields } = args;
  const key = db.id();
  let body: unknown;
  if (operation === 'create' || operation === 'update') {
    requireThat(
      operation === 'create'
        ? source === undefined && revision === undefined
        : typeof source === 'string' && typeof revision === 'number',
      'INVALID',
    );
    const creating = operation === 'create';
    const adapter = fields['adapter'];
    const slug =
      provider === undefined && creating
        ? 'inbox-' + digest([p.id, p.revision, session, args]).slice(0, 16)
        : provider;
    requireThat(adapter === 'agent' || (!('worker' in fields) && !('task' in fields)), 'INVALID');
    body = {
      ...fields,
      ...(fields['path'] === undefined && creating && typeof slug === 'string' && { path: '/hooks/' + slug }),
      action: 'externalSourceSave',
      key,
      source: slug,
      ...(operation === 'update' && { id: source, revision }),
    };
  } else {
    requireThat(provider === undefined, 'INVALID');
    if (operation === 'run') {
      body = { ...fields, action: 'externalRun', key, id: source, revision };
    } else if (operation === 'subscribe' || operation === 'unsubscribe') {
      body = {
        ...fields,
        action: operation === 'subscribe' ? 'externalSubscribe' : 'externalUnsubscribe',
        key,
        revision,
        source,
      };
    } else {
      requireThat(operation === 'pause' || operation === 'resume' || operation === 'delete', 'INVALID');
      body = { ...fields, action: 'externalSourceChange', key, id: source, state: operation, revision };
    }
  }
  const checked = workbenchRequest({
    jsonrpc: '2.0',
    method: 'workbench.v1',
    id: key,
    params: { project: p.id, trust: p.revision, generation: db.generation, body },
  }).params.body;
  requireThat(
    checked.action === 'externalRun' ||
      checked.action === 'externalSourceChange' ||
      checked.action === 'externalSubscribe' ||
      checked.action === 'externalUnsubscribe' ||
      (checked.action === 'externalSourceSave' && !checked.secret),
    'DENIED',
  );
  return checked;
}
