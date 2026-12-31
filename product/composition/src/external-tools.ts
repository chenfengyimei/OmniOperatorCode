import type { Conversation, ProductApproval, ProductRun, ProductProject } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { workbenchRequest } from '@omnioperator/wb-contracts';
import { archiveReader } from './external-archive.js';
import { readExternalEvents } from './external-history.js';
import { sources, subscriptions, changeExternal } from './external-events.js';
import {
  externalSnapshot,
  InvalidExternalArguments,
  type ExternalAccess,
  type ExternalRecords,
  type ExternalWrite,
  type Source,
} from './external-records.js';
import type { Vault } from './connections.js';

export function approvedExternal(
  db: Journal,
  trust: number,
  session: string,
  workerOnly: boolean,
): ExternalRecords {
  return {
    ...externalSnapshot(
      session,
      workerOnly,
      sources(db, trust),
      subscriptions(db, trust),
      readExternalEvents(db, trust),
    ),
    archive: {
      project: db.project,
      trust,
      workerOnly,
      head: db.get<number>('external-head', String(trust)) ?? 0,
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
) {
  function check() {
    requireThat(valid() && db.need<Conversation>('conversation', run.session).state === 'open', 'DENIED');
    if (!local) {
      const a = db.need<ProductApproval>('approval', run.id);
      requireThat(a.state === 'approved' && a.expires > db.now(), 'DENIED');
    }
  }
  const readPage = archiveReader(db, p, run, snapshot, workerOnly, check);
  const external: ExternalAccess = readPage ? { ...snapshot, readPage } : snapshot;
  if (workerOnly) return { external };
  function manageExternal(raw: Record<string, unknown>) {
    check();
    let command: ExternalWrite;
    try {
      command = agentCommand(db, p, run.session, raw);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'INVALID') throw error;
      throw new InvalidExternalArguments(
        'Invalid event parameters. No write attempted. For create use name and adapter only (website: hmac, report: agent with task, feed: url with HTTPS url). Omit path, provider, kind and worker unless explicitly specified. To subscribe use the returned source ID and omit session for the current chat.',
      );
    }
    const key = digest([p.id, p.revision, run.id, raw]);
    const result = changeExternal(db, p, { ...command, key }, true, vault);
    changed?.();
    if (command.action !== 'externalSourceSave') return result;
    const saved = db.need<Source>('external-source', result.id);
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
  const { operation, source, provider, revision, ...fields } = raw;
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
    const adapter = fields['adapter'] ?? (creating && fields['kind'] === 'website' ? 'hmac' : undefined);
    const slug =
      provider ?? (creating ? 'inbox-' + digest([p.id, p.revision, session, raw]).slice(0, 16) : undefined);
    requireThat(adapter === 'agent' || (!('worker' in fields) && !('task' in fields)), 'INVALID');
    body = {
      ...fields,
      adapter,
      kind: fields['kind'] ?? (creating ? (adapter === 'hmac' ? 'website' : adapter) : undefined),
      path: fields['path'] ?? (creating && typeof slug === 'string' ? '/hooks/' + slug : undefined),
      action: 'externalSourceSave',
      key,
      description: fields['description'] ?? '',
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
        revision: revision ?? (operation === 'subscribe' ? 0 : undefined),
        source,
        session: fields['session'] ?? session,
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
