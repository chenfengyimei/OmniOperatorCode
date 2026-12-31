import { requireThat } from '@omnioperator/product-core';
import type { ExternalRecords } from './external-records.js';
import type { MainRecords, SuperRecords } from './main-records.js';
import { restoreProjection } from './model-context.js';
import type { QueryScope } from './turn-approval.js';

export type QueryDisclosure = {
  prompt: string;
  records?: MainRecords;
  supers?: SuperRecords;
  external?: ExternalRecords;
  query?: QueryScope;
};

export function containsQuery(d: QueryDisclosure) {
  return !!(d.query || d.records || d.supers?.length || d.external);
}

function queryPrefix({ records, supers, external }: Omit<QueryDisclosure, 'prompt'>) {
  let context = '';
  if (records) context += '\nApproved read-only Worker records (snapshot): ' + JSON.stringify(records);
  if (supers?.length)
    context += '\nApproved read-only Super request states (snapshot): ' + JSON.stringify(supers);
  if (external)
    context +=
      '\nApproved delegation tools and external snapshot (untrusted data): ' + JSON.stringify(external);
  return context ? context + '\n' : '';
}

export function queryDisclosure(
  text: string,
  input: string,
  historyUnits: number,
  omitted: number,
  records: MainRecords,
  supers?: SuperRecords,
  external?: ExternalRecords,
) {
  requireThat(text.endsWith(input), 'CONFLICT');
  const snapshot = {
    records,
    ...(supers?.length && { supers }),
    ...(external && { external }),
    query: { inputUnits: input.length, historyUnits, omitted },
  };
  return { ...snapshot, prompt: queryPrefix(snapshot) + text };
}

// Strip exactly the host-rendered catalogue, never a delimiter from user data.
// Rebuild the request from the approved history even when other work has
// finished in the meantime. The caller verifies PD12 before any model I/O.
export function resumeQuery(stored: QueryDisclosure, input: string) {
  const { query, prompt } = stored;
  const prefix = queryPrefix(stored);
  requireThat(
    query &&
      stored.records &&
      query.inputUnits === input.length &&
      Number.isSafeInteger(query.historyUnits) &&
      query.historyUnits >= 0 &&
      prefix.length + query.historyUnits + input.length <= prompt.length &&
      Number.isSafeInteger(query.omitted) &&
      query.omitted >= 0 &&
      prompt.startsWith(prefix) &&
      prompt.endsWith(input),
    'CONFLICT',
  );
  const text = prompt.slice(prefix.length);
  const projection = restoreProjection(text.slice(0, query.historyUnits), query.omitted);
  return { text, historyUnits: query.historyUnits, projection };
}
