import type { ProductProject, ProductRun } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import { historicalRow, matchesEvent } from './external-history.js';
import type { ExternalRecords, EventSearch } from './external-records.js';

// Only the immutable delivery chain up to the approved head is in scope.
// Do not re-read a changed directory, subscription, or run to enrich an old
// approval. Only the recent snapshot has observed execution states.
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
  const recent = new Map(snapshot.events.map((item) => [item.id, item.targets]));
  return ({ offset, query, source, sequence, start, topic }: EventSearch) => {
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
    const needle = query?.trim().toLowerCase() ?? '';
    const records = [];
    let next = sequence ?? (offset || scope.head);
    requireThat(Number.isSafeInteger(next) && next >= 0 && next <= scope.head, 'DENIED');
    for (let i = 0; next && records.length < 4 && i < 128; i++) {
      const key = next;
      const { item, previous } = historicalRow(db, scope.trust, key);
      next = sequence ? 0 : previous;
      if (
        workerOnly &&
        (!allowed.has(item.source) || !item.targets.some((t) => t.session === run.session && t.run))
      )
        continue;
      if (!matchesEvent(item, { ...(source && { source }), ...(topic && { topic }) }, needle)) continue;
      const text = Array.from(item.content);
      const from = start ?? 0;
      requireThat(from < text.length, 'INVALID');
      const end = Math.min(text.length, from + (sequence ? 6400 : 1600));
      const targets = recent.get(item.id) ?? item.targets;
      records.push({
        ...item,
        sequence: key,
        content: text.slice(from, end).join(''),
        truncated: item.truncated || end < text.length || from > 0,
        nextContent: end < text.length ? end : null,
        targets: workerOnly ? targets.filter((t) => t.session === run.session) : targets,
      });
    }
    return { session: snapshot.session, records, next: next || null, olderEvents: !!next };
  };
}
