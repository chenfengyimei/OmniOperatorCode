import type { ProductRun } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { externalHistory, type ExternalHistory, type WebCommand } from '@omnioperator/wb-contracts';
import { sourceCategory, type Source } from './external-records.js';
import { withEventTasks } from './external-task-records.js';

type Row = ExternalHistory['items'][number];
type Filter = NonNullable<Extract<WebCommand, { action: 'externalEvents' }>['filter']>;
export type Stored = { item: Row; previous: number };

// Parse once per page. A term may match a different field, but all terms
// must belong to the same source or event. Keep metadata-only scans cheap.
export function searchTerms(query = '') {
  return [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))];
}

export function matchesTerms(terms: string[], fields: string[]) {
  const values = fields.map((value) => value.toLowerCase());
  return terms.every((term) => values.some((value) => value.includes(term)));
}

export function matchesEvent(row: Row, filter: Filter, terms: string[]) {
  if (
    (filter.source && row.source !== filter.source) ||
    (filter.category && row.category !== filter.category) ||
    (filter.state && row.state !== filter.state) ||
    (filter.since && row.receivedAt < filter.since)
  )
    return false;
  const details = row.community;
  if (
    filter.topic &&
    (filter.topic === 'merged'
      ? details?.type !== 'pull_request' || !details.merged
      : filter.topic !== details?.type)
  )
    return false;
  return (
    !terms.length ||
    matchesTerms(terms, [
      row.name,
      row.description,
      row.provider,
      row.kind,
      row.content,
      row.deliveryId,
      row.source,
      row.id,
      ...(details ? Object.values(details).filter((v): v is string => typeof v === 'string') : []),
    ])
  );
}

// A failed delivery without a run never started. An old approval may
// instead lack the status of a run that really did start.
export function matchesTargets(targets: Row['targets'], { recipient, progress }: Filter) {
  if (!recipient && !progress) return true;
  let unknown = false;
  for (const target of targets) {
    if (recipient && recipient !== target.session && recipient !== target.worker) continue;
    if (!progress || progress === target.state) return true;
    if (target.run && !target.state) unknown = true;
  }
  return unknown ? 'unknown' : false;
}

function resolveTargets(db: Journal, trust: number, item: Row, filter: Filter) {
  for (const target of item.targets) {
    if (target.run) {
      const run = db.need<ProductRun>('run', target.run);
      requireThat(
        run.project === db.project &&
          run.session === target.session &&
          db.need<{ trust: number }>('binding', run.id).trust === trust,
        'DENIED',
      );
      target.state = run.state;
      if (run.reason && /^[A-Z_]{1,128}$/.test(run.reason)) target.reason = run.reason;
    }
  }
  return matchesTargets(item.targets, filter) === true;
}

// Old immutable deliveries predate the category field. Tombstones retain the
// adapter and kind. This read never reopens an inactive route or writes data.
export function historicalRow(db: Journal, trust: number, sequence: number) {
  const { item, previous } = db.need<Stored>('external-page:' + trust, String(sequence));
  requireThat(item && previous >= 0 && previous < sequence, 'REVIEW');
  if (!item.category) {
    const source = db.need<Source>('external-source', item.source);
    requireThat(
      source.id === item.source &&
        source.trust === trust &&
        source.kind === item.kind &&
        source.source === item.provider,
      'DENIED',
    );
    item.category = sourceCategory(source);
  }
  return { item, previous };
}

export const routeKey = (kind: string, source: string) => digest([kind, source]);

export function deliveryKey(db: Journal, trust: number, source: string, deliveryId: string) {
  return digest(['external-event.v1', db.project, trust, source, deliveryId]);
}

// A delivery and its external-job completion are committed in separate
// transactions. On a process exit between them, the next scheduler pass must
// recognize the already committed event and finish the original job instead
// of marking a successful delivery as interrupted. This remains a read-only
// check against the immutable page and delivery key.
export function committedDelivery(db: Journal, trust: number, source: string, deliveryId: string) {
  const id = deliveryKey(db, trust, source, deliveryId);
  const sequence = db.deliverySequence(trust, id);
  const head = db.get<number>('external-head', String(trust)) ?? 0;
  if (!Number.isSafeInteger(sequence) || sequence <= 0 || sequence > head) return false;
  const stored = db.get<Stored>('external-page:' + trust, String(sequence));
  return stored?.item?.id === id && stored.item.source === source && stored.item.deliveryId === deliveryId;
}

export function eventById(
  db: Journal,
  trust: number,
  id: string,
  head = db.get<number>('external-head', String(trust)) ?? 0,
) {
  const sequence = db.deliverySequence(trust, id);
  requireThat(Number.isSafeInteger(sequence) && sequence > 0 && sequence <= head, 'DENIED');
  const { item } = historicalRow(db, trust, sequence);
  requireThat(item.id === id && deliveryKey(db, trust, item.source, item.deliveryId) === id, 'DENIED');
  return item;
}

type Receipt = Pick<Row, 'kind' | 'deliveryId' | 'receivedAt'> & {
  run: string;
  session: string;
  project: string;
  trust: number;
  requestKey: string;
  source: string;
  // Managed external deliveries keep the immutable source identity here.
  // The provider/source text can be reused after a source is deleted, so a
  // live route is not sufficient to resolve an old conversation link.
  sourceId?: string;
};

// Shared by the read-only link and task admission. A legacy webhook uses
// a different key, even if a managed source now owns the same route.
export function verifyDelivery(
  db: Journal,
  trust: number,
  row: Row,
  run: ProductRun,
  receipt = db.need<Receipt>('webhook-source', run.id),
) {
  requireThat(
    run.mode === 'ask' &&
      run.project === db.project &&
      run.key === digest([row.id, run.session]) &&
      db.need<{ trust: number }>('binding', run.id).trust === trust &&
      receipt.trust === trust &&
      receipt.project === db.project &&
      receipt.run === run.id &&
      receipt.session === run.session &&
      receipt.requestKey === run.key &&
      receipt.kind === row.kind &&
      receipt.source === row.provider &&
      (receipt.sourceId === undefined || receipt.sourceId === row.source) &&
      receipt.deliveryId === row.deliveryId &&
      receipt.receivedAt === row.receivedAt &&
      Array.isArray(row.targets) &&
      row.targets.some((t) => t?.session === run.session && t.run === run.id),
    'DENIED',
  );
}

// Only resolve the bounded, visible turns. Renames, unsubscribes and source
// deletion do not change the original name or the set of delivery targets.
export function linkedEvent(db: Journal, trust: number, run: ProductRun) {
  if (run.mode !== 'ask') return;
  const receipt = db.get<Receipt>('webhook-source', run.id);
  if (
    !receipt ||
    typeof receipt.kind !== 'string' ||
    typeof receipt.source !== 'string' ||
    typeof receipt.deliveryId !== 'string' ||
    (receipt.sourceId !== undefined && typeof receipt.sourceId !== 'string')
  )
    return;
  try {
    // A pre-sourceId receipt is identified by its original run key, never by
    // who currently owns this path. The target list is still checked below.
    const id =
      receipt.sourceId === undefined
        ? db
            .deliveryOrigins(trust, receipt.kind, receipt.source, receipt.deliveryId)
            .find((record) => run.key === digest([record.id, run.session]))?.id
        : deliveryKey(db, trust, receipt.sourceId, receipt.deliveryId);
    if (!id || run.key !== digest([id, run.session])) return;
    const row = eventById(db, trust, id);
    verifyDelivery(db, trust, row, run, receipt);
    externalHistory({
      project: db.project,
      generation: db.generation,
      trust,
      cursor: db.cursor(),
      items: [row],
      next: null,
    });
    const text = Array.from(row.content.replace(/\s+/gu, ' ').trim());
    const preview = text.slice(0, 140).join('') + (text.length > 140 || row.truncated ? '…' : '');
    return { id, name: row.name, kind: row.kind, preview };
  } catch (error) {
    // A broken optional link must not hide an otherwise readable message.
    if (error instanceof Error && ['DENIED', 'REVIEW', 'INVALID'].includes(error.message)) return;
    throw error;
  }
}

export function readExternalEvents(db: Journal, trust: number, after = 0, filter?: Filter, event?: string) {
  if (event !== undefined) {
    requireThat(!after && filter === undefined, 'INVALID');
    const row = eventById(db, trust, event);
    resolveTargets(db, trust, row, {});
    return externalHistory({
      project: db.project,
      trust,
      generation: db.generation,
      cursor: db.cursor(),
      items: [withEventTasks(db, trust, row)],
      next: null,
    });
  }
  filter ??= {};
  const items: Row[] = [];
  const terms = searchTerms(filter.query);
  let next = after || db.get<number>('external-head', String(trust)) || 0;
  let bytes = 0;
  // Bound synchronous journal work even for a search with no matches.
  // The next cursor always points at the first unexamined record.
  for (let n = 0; next && items.length < 16 && n < 128; n++) {
    const { item: original, previous } = historicalRow(db, trust, next);
    if (matchesEvent(original, filter, terms) && resolveTargets(db, trust, original, filter)) {
      const item = withEventTasks(db, trust, original);
      bytes += Buffer.byteLength(JSON.stringify(item));
      if (items.length && bytes > 1024 * 1024) break;
      items.push(item);
    }
    next = previous;
  }
  return externalHistory({
    project: db.project,
    trust,
    generation: db.generation,
    cursor: db.cursor(),
    items,
    next: next || null,
  });
}
