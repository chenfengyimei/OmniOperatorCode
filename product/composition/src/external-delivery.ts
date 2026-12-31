import type { ProductInput, ProductProject } from '@omnioperator/pd-contracts';
import {
  snapshotWebhookDelivery,
  type WebhookDelivery,
  type WebhookDispatchReceipt,
} from '@omnioperator/pd-contracts/webhook-v1';
import { fault, privateText, requireThat, safeText } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { communityEvent, type ExternalHistory } from '@omnioperator/wb-contracts';
import { sourceCategory, type Source, type Subscription } from './external-records.js';
import { routeKey, sourceRow, subscriptions, validateRecipient } from './external-events.js';
import type { Stored } from './external-history.js';

type Row = ExternalHistory['items'][number];
export type Enqueue = (input: ProductInput, worker: boolean) => string;

// Index references, not copies of message bodies. A new subscription starts
// with an empty window even when the same Worker had subscribed previously.
type Window = { revision: number; entries: { sequence: number; at: number }[] };
function reportWindow(db: Journal, sub: Subscription) {
  const saved = db.get<Window>('external-report-input', sub.id);
  return saved?.revision === sub.revision ? saved.entries : [];
}

export function reportInputs(db: Journal, source: Source) {
  // Attaching an existing development Worker does not authorize re-sharing
  // that Worker's other subscriptions or chat history with report readers.
  if (source.worker || !source.producer) return [];
  const session = source.producer;
  const cutoff = db.now() - 86400000;
  const entries = subscriptions(db, source.trust)
    .filter((s) => s.session === session && s.worker === session && s.source !== source.id)
    .flatMap((s) =>
      reportWindow(db, s)
        .filter((e) => e.at >= cutoff)
        .map((e) => ({ ...e, source: s.source })),
    )
    .sort((a, b) => b.sequence - a.sequence)
    .slice(0, 32);
  return entries.map(({ sequence, source: id, at }) => {
    const { item } = db.need<Stored>('external-page:' + source.trust, String(sequence));
    requireThat(
      item.source === id && item.targets.some((t) => t.session === session && t.worker === session && t.run),
      'DENIED',
    );
    return {
      at: new Date(at).toISOString(),
      name: item.name,
      ...(item.community && { community: item.community }),
      content: item.content,
      truncated: item.truncated,
    };
  });
}

// Normalize once for subscriber prompts, URL reads and the local inbox.
export function excerpt(value: string) {
  const clean = safeText(value).trim();
  if (!clean || privateText(clean) || sensitiveJson(clean))
    return { content: '[内容已脱敏]', truncated: false };
  const points = Array.from(clean);
  return { content: points.slice(0, 24000).join(''), truncated: points.length > 24000 };
}
function sensitiveJson(text: string) {
  if (!text.startsWith('{') && !text.startsWith('[')) return false;
  try {
    return sensitiveFields(JSON.parse(text));
  } catch {
    return /"(?:password|authorization|(?:access[_-]?|refresh[_-]?)?token|secret|app[_-]?secret|api[_-]?key|cookie)"\s*:/i.test(
      text,
    );
  }
}
function sensitiveFields(data: unknown): boolean {
  if (!data || typeof data !== 'object') return false;
  return Object.entries(data).some(
    ([k, v]) =>
      /^(?:password|authorization|(?:access[_-]?|refresh[_-]?)?token|secret|app[_-]?secret|api[_-]?key|cookie)$/i.test(
        k,
      ) || sensitiveFields(v),
  );
}
// Never treat a user-defined webhook with a provider-looking name as the
// built-in repository adapter. Validate even the trusted local IPC path.
export function communityOf({ kind, event }: WebhookDelivery) {
  if (
    (kind !== 'github' && kind !== 'gitee') ||
    !event ||
    typeof event !== 'object' ||
    Array.isArray(event) ||
    !event['community']
  )
    return;
  const details = communityEvent(event['community']);
  requireThat(!details.mergeSha || details.merged === true, 'INVALID');
  if (
    Object.values(details).some(
      (value) =>
        typeof value === 'string' &&
        (safeText(value) !== value || /[\n\t]/.test(value) || privateText(value)),
    )
  )
    return;
  return details;
}

function contentOf(event: WebhookDelivery['event'], community?: Row['community']) {
  let text = typeof event === 'string' ? event : JSON.stringify(event);
  if (event && typeof event === 'object' && !Array.isArray(event)) {
    const body = ['text', 'message', 'body', 'content']
      .map((k) => event[k])
      .find((v) => typeof v === 'string' && v.trim());
    const title = event['title'];
    // A repository prefix or title must not hide a nested JSON credential
    // from the check that normally runs on a standalone message.
    if ([title, body].some((v) => typeof v === 'string' && sensitiveJson(v.trim())))
      return { content: '[内容已脱敏]', truncated: false };
    const repo = event['repository'];
    const label =
      typeof repo === 'string'
        ? [
            repo,
            typeof event['number'] === 'number' || typeof event['number'] === 'string'
              ? '#' + event['number']
              : undefined,
            event['action'],
            event['sender'],
          ]
            .filter((v) => typeof v === 'string')
            .join(' ')
        : undefined;
    if (typeof body === 'string' || typeof title === 'string')
      text = [label, title, body].filter((v) => typeof v === 'string').join('\n');
    else if (community) text = label || community.repository;
  }
  const result = excerpt(text);
  if (event && typeof event === 'object' && !Array.isArray(event) && event['truncated'] === true)
    result.truncated = true;
  return result;
}

export function managedRoute(db: Journal, p: ProductProject, d: WebhookDelivery, rule?: string) {
  const id = db.get<string>('external-route', routeKey(d.kind, d.source));
  if (!id) {
    requireThat(!rule?.startsWith('external-'), 'DENIED');
    return;
  }
  const s = sourceRow(db, p, id);
  requireThat(
    s.state === 'active' &&
      s.kind === d.kind &&
      s.source === d.source &&
      s.adapter !== 'agent' &&
      s.adapter !== 'url',
    'DENIED',
  );
  // A live signed route pins its exact credential generation. A previously
  // verified envelope cannot be retargeted after a pause, edit or re-trust.
  if (s.slot || rule?.startsWith('external-'))
    requireThat(rule === 'external-' + s.id + '-' + s.revision, 'DENIED');
  return s;
}

function deliveryKey(db: Journal, trust: number, source: string, deliveryId: string) {
  return digest(['external-event.v1', db.project, trust, source, deliveryId]);
}

// Only the built-in HTTP listener has just verified the exact original
// bytes. Older PR/issue receipts omit community. On conflict require their
// full former digest, including the body-derived ID, without creating a
// receipt or repeating any enqueue. Never offer this path to SDK requests.
export function acceptVerified(
  db: Journal,
  p: ProductProject,
  s: Source,
  d: WebhookDelivery,
  enqueue: Enqueue,
) {
  try {
    return deliverEvent(db, p, s, d, enqueue);
  } catch (error) {
    if (
      fault(error) !== 'CONFLICT' ||
      !s.slot ||
      s.adapter !== d.kind ||
      !/^body-[0-9a-f]{64}$/.test(d.deliveryId) ||
      !communityOf(d) ||
      !d.event ||
      typeof d.event !== 'object' ||
      Array.isArray(d.event)
    )
      throw error;
    const { community: _, ...event } = d.event;
    const id = deliveryKey(db, p.revision, s.id, d.deliveryId);
    return db.command<WebhookDispatchReceipt>('external:' + id, { ...d, event, receivedAt: 0 }, () => {
      throw error;
    });
  }
}

// One command stores the content, original target set and all run IDs. The
// canonical digest omits transport time, never the signed payload or thread.
export function deliverEvent(
  db: Journal,
  p: ProductProject,
  s: Source,
  raw: WebhookDelivery,
  enqueue: Enqueue,
  producer?: string,
  document?: string,
): WebhookDispatchReceipt {
  const d = snapshotWebhookDelivery(raw);
  const trust = p.revision;
  const active = sourceRow(db, p, s.id);
  requireThat(
    active.state === 'active' && active.revision === s.revision && d.kind === s.kind && d.source === s.source,
    'DENIED',
  );
  const id = deliveryKey(db, trust, s.id, d.deliveryId);
  const stable = { ...d, receivedAt: 0 };
  return db.command('external:' + id, stable, () => {
    const community = s.adapter === d.kind ? communityOf(d) : undefined;
    const { content, truncated } = contentOf(d.event, community);
    const prompt = [
      '【外部事件 · ' + s.name + '】',
      s.kind + ' / ' + s.source,
      s.description,
      community ? '仓库回调（外部数据） ' + JSON.stringify(community) : '',
      truncated ? '内容摘录' : '',
      content,
    ]
      .filter(Boolean)
      .join('\n');
    const targets: Row['targets'] = [];
    const submissions = [];
    const reporters: Subscription[] = [];
    for (const sub of subscriptions(db, trust).filter((row) => row.source === s.id)) {
      const { session, worker } = sub;
      const target = { session, ...(worker && { worker }) };
      const key = digest([id, session]);
      try {
        const run = db.savepoint(() => {
          validateRecipient(db, trust, target);
          const run = enqueue({ project: db.project, session, key, mode: 'ask', text: prompt }, !!worker);
          db.put('webhook-source', run, {
            run,
            session,
            project: db.project,
            trust,
            requestKey: key,
            kind: d.kind,
            source: d.source,
            deliveryId: d.deliveryId,
            receivedAt: d.receivedAt,
          });
          db.event({ kind: 'webhook.accepted', subject: run, session, run, revision: 1 });
          return run;
        });
        targets.push({ ...target, run });
        if (worker === session) reporters.push(sub);
        submissions.push({ project: db.project, session, run });
      } catch (e) {
        const reason = fault(e);
        if (!['DENIED', 'CONFLICT', 'INVALID', 'BUDGET', 'UNAVAILABLE'].includes(reason)) throw e;
        targets.push({ ...target, reason });
      }
    }
    const item: Row = {
      id,
      source: s.id,
      category: sourceCategory(s),
      name: s.name,
      description: s.description,
      kind: d.kind,
      provider: d.source,
      deliveryId: d.deliveryId,
      receivedAt: d.receivedAt,
      content,
      truncated,
      ...(community && { community }),
      targets,
      ...(producer && { producer }),
      state: !targets.length
        ? 'received'
        : submissions.length === targets.length
          ? 'delivered'
          : submissions.length
            ? 'partial'
            : 'failed',
    };
    const previous = db.get<number>('external-head', String(trust)) ?? 0;
    const { sequence } = db.event({ kind: 'external.received', subject: id, revision: 1 });
    db.put('external-page:' + trust, String(sequence), { item, previous } satisfies Stored);
    db.put('external-head', String(trust), sequence);
    if (document) db.put('external-document', s.id, document);
    for (const sub of reporters) {
      db.put('external-report-input', sub.id, {
        revision: sub.revision,
        entries: [{ sequence, at: db.now() }, ...reportWindow(db, sub).slice(0, 31)],
      } satisfies Window);
    }
    return { accepted: true, matched: targets.length, deliveryId: d.deliveryId, submissions };
  });
}
