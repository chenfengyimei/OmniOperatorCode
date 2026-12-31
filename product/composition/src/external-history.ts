import type { ProductRun } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import { externalHistory, type ExternalHistory, type WebCommand } from '@omnioperator/wb-contracts';
import { sourceCategory, type Source } from './external-records.js';

type Row = ExternalHistory['items'][number];
type Filter = NonNullable<Extract<WebCommand, { action: 'externalEvents' }>['filter']>;
export type Stored = { item: Row; previous: number };

export function matchesEvent(row: Row, filter: Filter, query: string) {
  const details = row.community;
  if (
    filter.topic &&
    (filter.topic === 'merged'
      ? details?.type !== 'pull_request' || !details.merged
      : filter.topic !== details?.type)
  )
    return false;
  return (
    (!filter.source || row.source === filter.source) &&
    (!filter.category || row.category === filter.category) &&
    (!filter.state || row.state === filter.state) &&
    (!filter.since || row.receivedAt >= filter.since) &&
    (!query ||
      [
        row.name,
        row.description,
        row.provider,
        row.kind,
        row.content,
        row.deliveryId,
        row.source,
        row.id,
        ...(details ? Object.values(details).filter((v): v is string => typeof v === 'string') : []),
      ].some((v) => v.toLowerCase().includes(query)))
  );
}

function resolveTargets(db: Journal, trust: number, item: Row, { recipient, progress }: Filter) {
  let found = !recipient && !progress;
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
    // Both predicates must belong to one delivery, even on a partial fan-out.
    if (
      (!recipient || recipient === target.session || recipient === target.worker) &&
      (!progress || progress === target.state)
    )
      found = true;
  }
  return found;
}

// Old immutable deliveries predate the category field. Tombstones retain the
// adapter and kind. This read never reopens an inactive route or writes data.
export function historicalRow(db: Journal, trust: number, sequence: number) {
  const { item, previous } = db.need<Stored>('external-page:' + trust, String(sequence));
  requireThat(previous >= 0 && previous < sequence, 'REVIEW');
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

export function readExternalEvents(db: Journal, trust: number, after = 0, filter: Filter = {}) {
  const items: Row[] = [];
  const query = filter.query?.trim().toLowerCase() ?? '';
  let next = after || db.get<number>('external-head', String(trust)) || 0;
  let bytes = 0;
  // Bound synchronous journal work even for a search with no matches.
  // The next cursor always points at the first unexamined record.
  for (let n = 0; next && items.length < 16 && n < 128; n++) {
    const { item, previous } = historicalRow(db, trust, next);
    if (matchesEvent(item, filter, query) && resolveTargets(db, trust, item, filter)) {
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
