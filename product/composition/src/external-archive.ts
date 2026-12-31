import type { ProductProject, ProductRun } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import { eventRecord } from './external-event-page.js';
import { historicalRow, matchesEvent, matchesTargets, searchTerms } from './external-history.js';
import type { FitsPage } from './external-page.js';
import { receivedBy, type ExternalRecords, type EventSearch } from './external-records.js';

// Only the immutable delivery chain up to the approved head is in scope.
// Do not re-read a changed directory, subscription, or run to enrich an old
// approval. Older approvals have states for their recent snapshot only.
export function archiveReader(
  db: Journal,
  project: ProductProject,
  run: ProductRun,
  snapshot: ExternalRecords,
  workerOnly: boolean,
  check: () => void,
) {
  const scope = snapshot.archive;
  if (!scope) return;
  const allowed = new Set(
    snapshot.sources.filter((s) => s.subscriptions.some((t) => t.session === run.session)).map((s) => s.id),
  );
  const recent = new Map(snapshot.events.map((item) => [item.id, item]));
  return ({ offset, sequence, start, part, ...filter }: EventSearch, fits?: FitsPage) => {
    check();
    requireThat(
      project.trusted &&
        project.id === db.project &&
        project.id === scope.project &&
        project.revision === scope.trust &&
        run.project === project.id &&
        run.session === snapshot.session &&
        workerOnly === scope.workerOnly &&
        Number.isSafeInteger(scope.head) &&
        scope.head >= 0,
      'DENIED',
    );
    const terms = searchTerms(filter.query);
    const records: ReturnType<typeof eventRecord>[] = [];
    let unknownProgress = 0;
    let next = sequence ?? (offset || scope.head);
    const page = () => ({
      session: snapshot.session,
      records,
      next: next || null,
      olderEvents: !!next,
      ...(unknownProgress && { unknownProgress }),
    });
    requireThat(Number.isSafeInteger(next) && next >= 0 && next <= scope.head, 'DENIED');
    for (let i = 0; next && records.length < 4 && i < 128; i++) {
      const key = next;
      const { item: stored, previous } = historicalRow(db, scope.trust, key);
      const approved = recent.get(stored.id);
      const actions = approved?.actions ?? scope.tasks?.[stored.id];
      const original = actions?.length ? { ...stored, actions } : stored;
      next = sequence ? 0 : previous;
      if (workerOnly && !allowed.has(original.source)) continue;
      const item = workerOnly ? receivedBy(original, run.session) : original;
      if (!item || !matchesEvent(item, filter, terms)) continue;
      const observed = approved?.targets;
      const targets = observed
        ? observed.filter((t) => !workerOnly || (t.session === run.session && t.run))
        : item.targets.map((t) => {
            const state =
              t.run && scope.progress && Object.hasOwn(scope.progress, t.run) && scope.progress[t.run];
            return state ? { ...t, state } : t;
          });
      const matched = matchesTargets(targets, filter);
      if (matched === 'unknown') unknownProgress++;
      if (matched !== true) continue;
      const first =
        !records.length && fits ? (record: unknown) => fits({ ...page(), records: [record] }) : undefined;
      records.push(eventRecord({ ...item, targets }, key, !!sequence, start ?? 0, part, first));
      if (records.length > 1 && fits && !fits(page())) {
        // The first unreturned match must be examined on the next page.
        records.pop();
        next = key;
        break;
      }
    }
    return page();
  };
}
