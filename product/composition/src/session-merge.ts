import type { Conversation, ProductRun } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';

type Ref = { session: string; run: string; at: number; sequence: number; role: 'user' | 'assistant' };
type Head = { trust: number; total: number };
type Block = { items: Ref[]; seal: string };
const size = 256;

export function mergeHead(db: Journal, session: string, trust: number) {
  const head = db.get<Head>('merged-index', session);
  return head?.trust === trust ? head : undefined;
}

// A page stores only immutable pointers. Every use checks the live source,
// including after clearing an original or changing the project trust epoch.
export function* mergedRefs(db: Journal, session: string, trust: number, after = 0) {
  const total = mergeHead(db, session, trust)?.total ?? 0;
  requireThat(after <= total, 'CONFLICT');
  let offset = after;
  while (offset < total) {
    const page = Math.floor(offset / size);
    const { items, seal } = db.need<Block>('merged-pages:' + session, String(page));
    requireThat(
      items.length === Math.min(size, total - page * size) &&
        seal === digest([db.project, trust, session, page, items]),
      'REVIEW',
    );
    for (const ref of items.slice(offset % size)) {
      offset++;
      const source = db.need<Conversation>('conversation', ref.session);
      requireThat(source.project === db.project && source.id === ref.session, 'DENIED');
      if (source.state === 'cleared') continue;
      const run = db.need<ProductRun>('run', ref.run);
      requireThat(
        run.id === ref.run &&
          run.project === db.project &&
          run.session === ref.session &&
          db.get<{ trust: number }>('binding', run.id)?.trust === trust &&
          !db.get('recheck', run.id),
        'DENIED',
      );
      yield { ref, run, offset };
    }
  }
}

export function indexMerge(db: Journal, trust: number, target: string, left: string, right: string) {
  const entries = new Map<string, Ref>();
  const append = (r: Ref) => entries.set(r.run + ':' + r.role, r);
  // Flatten nested merges and deduplicate a restored original. Never index
  // later messages in a resumed source until it is explicitly merged again.
  for (const id of [left, right]) {
    const head = mergeHead(db, id, trust);
    if (!head) continue;
    for (let i = 0; i * size < head.total; i++) {
      const { items, seal } = db.need<Block>('merged-pages:' + id, String(i));
      requireThat(seal === digest([db.project, trust, id, i, items]), 'REVIEW');
      for (const ref of items) append(ref);
    }
  }
  for (const row of db.mergeTurns(left, right, trust)) {
    const { session, run } = row;
    if (!row.batch) append({ session, run, role: 'user', at: row.created, sequence: row.first });
    append({ session, run, role: 'assistant', at: row.finished, sequence: row.last });
  }
  const sorted = [...entries.values()].sort(
    (a, b) =>
      b.at - a.at ||
      b.sequence - a.sequence ||
      b.run.localeCompare(a.run) ||
      Number(b.role === 'assistant') - Number(a.role === 'assistant'),
  );
  db.put('merged-index', target, { trust, total: sorted.length });
  for (let offset = 0; offset < sorted.length; offset += size) {
    const items = sorted.slice(offset, offset + size),
      page = offset / size;
    db.put('merged-pages:' + target, String(page), {
      items,
      seal: digest([db.project, trust, target, page, items]),
    });
  }
}
