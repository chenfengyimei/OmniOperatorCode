import { requireThat } from '@omnioperator/product-core';
import { externalEventFilter, externalSearchFields } from '@omnioperator/wb-contracts';
import { eventParts, isEventPart } from './external-event-page.js';
import { matchesEvent, matchesTargets, matchesTerms, searchTerms } from './external-history.js';
import type { FitsPage } from './external-page.js';
import { type ExternalAccess, sourceAdapters } from './external-records.js';
import { sourcePage, sourceCursor } from './external-source-page.js';

const { events, sourceState } = externalSearchFields();
const shared = {
  query: { ...events.query, minLength: 0 },
  source: events.source,
  category: events.category,
  recipient: events.recipient,
};
const subscriptions = ['mine', 'subscribed', 'none'];
const eventFields = {
  ...events,
  ...shared,
  sequence: { type: 'integer', minimum: 1 },
  start: { type: 'integer', minimum: 0 },
  part: { type: 'string', enum: eventParts },
};
const sourceFields = {
  ...shared,
  adapter: { type: 'string', enum: sourceAdapters },
  state: sourceState,
  cursor: sourceCursor,
  summary: { type: 'boolean' },
  subscription: { type: 'string', enum: subscriptions },
};

export function externalQueryFields(name: string) {
  if (name === 'list_external_events') return eventFields;
  if (name === 'list_external_sources') return sourceFields;
  return {};
}

// WB owns the shared filters. Keep the established empty query spelling
// and the agent's separate record/Unicode cursors outside the WB envelope.
function checkedFilter(raw: Record<string, unknown>) {
  if (raw['query'] === '') delete raw['query'];
  try {
    return externalEventFilter(raw);
  } catch {
    throw Error('DENIED');
  }
}

function searchSources(external: ExternalAccess, args: Record<string, unknown>) {
  const { state, adapter, subscription, ...raw } = args;
  requireThat(
    (state === undefined || (typeof state === 'string' && sourceState.enum.includes(state))) &&
      (adapter === undefined || (typeof adapter === 'string' && sourceAdapters.includes(adapter))) &&
      (subscription === undefined ||
        (typeof subscription === 'string' && subscriptions.includes(subscription))),
    'DENIED',
  );
  const { category, source, recipient, query } = checkedFilter(raw);
  const terms = searchTerms(query);
  return external.sources.filter((row) => {
    const links = row.subscriptions;
    const has = (id: string) => links.some((s) => s.session === id || s.worker === id);
    if (
      (source && row.id !== source) ||
      (category && row.category !== category) ||
      (state && row.state !== state) ||
      (adapter && row.adapter !== adapter) ||
      (recipient && !has(recipient)) ||
      (subscription === 'mine' && !has(external.session)) ||
      (subscription === 'subscribed' && !links.length) ||
      (subscription === 'none' && links.length)
    )
      return false;
    return (
      !terms.length ||
      matchesTerms(terms, [
        row.name,
        row.kind,
        row.description,
        row.provider,
        row.adapter,
        row.id,
        row.path,
        row.task ?? '',
        row.url ?? '',
        ...links.flatMap((s) => [s.session, s.worker ?? '']),
      ])
    );
  });
}

export function externalQuery(
  external: ExternalAccess | undefined,
  name: 'list_external_sources' | 'list_external_events',
  input: Record<string, unknown>,
  fits?: FitsPage,
) {
  requireThat(external, 'DENIED');
  external.check?.();
  const { offset = 0, ...args } = input;
  const fields = externalQueryFields(name);
  requireThat(
    typeof offset === 'number' &&
      Number.isSafeInteger(offset) &&
      offset >= 0 &&
      Object.keys(args).every((k) => Object.hasOwn(fields, k)),
    'DENIED',
  );
  if (name === 'list_external_sources') {
    const { cursor, summary = false, ...filter } = args;
    requireThat(typeof summary === 'boolean' && !(summary && cursor !== undefined), 'DENIED');
    requireThat(cursor === undefined || (typeof filter['source'] === 'string' && offset === 0), 'DENIED');
    return sourcePage(external, searchSources(external, filter), offset, cursor, summary, fits);
  }
  const page = (rows: ExternalAccess['events']) => ({
    session: external.session,
    records: rows.slice(offset, offset + 4),
    total: rows.length,
    next: offset + 4 < rows.length ? offset + 4 : null,
    olderEvents: external.older,
  });
  const { sequence, start, part, ...raw } = args;
  requireThat(
    (sequence === undefined ||
      (typeof sequence === 'number' && Number.isSafeInteger(sequence) && sequence > 0 && !offset)) &&
      (part === undefined || (sequence && isEventPart(part))) &&
      (start === undefined ||
        (sequence && typeof start === 'number' && Number.isSafeInteger(start) && start >= 0)),
    'DENIED',
  );
  const filter = checkedFilter(raw);
  if (external.readPage)
    return external.readPage(
      {
        offset,
        ...filter,
        ...(sequence && { sequence }),
        ...(start !== undefined && { start }),
        ...(part !== undefined && { part }),
      },
      fits,
    );
  requireThat(!sequence, 'DENIED');
  const terms = searchTerms(filter.query);
  let unknownProgress = 0;
  const rows = external.events.filter((row) => {
    if (!matchesEvent(row, filter, terms)) return false;
    const match = matchesTargets(row.targets, filter);
    if (match === 'unknown') unknownProgress++;
    return match === true;
  });
  return { ...page(rows), ...(unknownProgress && { unknownProgress }) };
}
