import { requireThat } from '@omnioperator/product-core';
import { digest } from '@omnioperator/product-store';
import { largest, type FitsPage } from './external-page.js';
import type { ExternalAccess } from './external-records.js';

type SourceView = ExternalAccess['sources'][number];
export const sourceCursor = { type: 'string', maxLength: 96 };

// A cursor names a position within a visible row. The source revision alone
// cannot detect an intervening subscription change. Never resolve against
// the live registry or carry fields from a different session's snapshot.
function sourcePart(session: string, row: SourceView, cursor: unknown, fits: FitsPage | undefined) {
  const { subscriptions, ...metadata } = row;
  const { id, revision, name, state, adapter } = metadata;
  const version = digest([session, row]);
  const resume = (part: string, start = 0) => ({ source: id, cursor: part + ':' + start + ':' + version });
  if (cursor !== undefined) {
    requireThat(typeof cursor === 'string' && cursor.length <= sourceCursor.maxLength, 'DENIED');
    const [part, position] = cursor.split(':');
    const start = Number(position);
    requireThat(
      (part === 'metadata' || part === 'subscriptions') &&
        Number.isSafeInteger(start) &&
        start >= 0 &&
        resume(part, start).cursor === cursor,
      'DENIED',
    );
    const values = part === 'metadata' ? Array.from(JSON.stringify(metadata)) : subscriptions;
    requireThat(start < values.length, 'INVALID');
    const detail = (size: number) => ({
      id,
      revision,
      start,
      total: values.length,
      ...(part === 'metadata'
        ? { metadataJSON: values.slice(start, start + size).join('') }
        : { subscriptions: values.slice(start, start + size) }),
      ...(start + size < values.length && { more: [resume(part, start + size)] }),
    });
    const remaining = values.length - start;
    return (
      (fits && largest(remaining, detail, fits, part === 'subscriptions' ? 16 : remaining)) ??
      detail(remaining)
    );
  }
  const more = subscriptions.length ? [resume('subscriptions')] : [];
  const summary = { id, revision, name, state, adapter, subscriptionCount: subscriptions.length };
  if (more.length && fits?.({ ...metadata, ...summary, more })) return { ...metadata, ...summary, more };
  more.push(resume('metadata'));
  return { ...summary, more };
}

export function sourcePage(
  external: ExternalAccess,
  rows: SourceView[],
  offset: number,
  cursor: unknown,
  summary: boolean,
  fits?: FitsPage,
) {
  const page = (records: unknown[]) => ({
    session: external.session,
    records,
    total: rows.length,
    next: offset + records.length < rows.length ? offset + records.length : null,
    olderEvents: external.older,
  });
  const first = rows[offset];
  if (cursor === undefined) {
    const list = (n: number) => {
      const selected = rows.slice(offset, offset + n);
      if (!summary) return page(selected);
      return page(
        selected.map(({ id, name, revision, state, adapter, category, subscriptions }) => ({
          id,
          name,
          revision,
          state,
          adapter,
          category,
          subscriptionCount: subscriptions.length,
          mine: subscriptions.some((link) => link.session === external.session),
        })),
      );
    };
    if (!fits || !first) return list(4);
    const complete = largest(rows.length - offset, list, fits, 4);
    if (complete) return complete;
    if (summary) return list(1);
  }
  requireThat(first, 'DENIED');
  const fitRow = fits && ((record: unknown) => fits(page([record])));
  return page([sourcePart(external.session, first, cursor, fitRow)]);
}
