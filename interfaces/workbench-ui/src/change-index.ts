import { type Change, changePositions, visible } from './change-lines.ts';

type ReviewFiles = { changes: Change[]; create?: string; creates?: string[] };

export function createdFiles({ create, creates }: Pick<ReviewFiles, 'create' | 'creates'>) {
  return new Set(creates ?? (create ? [create] : []));
}

export function indexChanges(review: ReviewFiles) {
  const created = createdFiles(review);
  let added = 0,
    removed = 0,
    complete = true;
  const files = review.changes.map((change) => {
    const info = changePositions(change.patch);
    if (info) {
      added += info.counts.added;
      removed += info.counts.removed;
    } else complete = false;
    return { ...change, info, created: created.has(change.file) };
  });
  return { files, total: complete ? { added, removed } : undefined };
}

export type IndexedChange = ReturnType<typeof indexChanges>['files'][number];

export function changeSummary(review: ReviewFiles) {
  const { files, total } = indexChanges(review);
  return {
    total,
    files: files.map(({ file, info }) => ({ path: visible(file, false), counts: info?.counts })),
  };
}
