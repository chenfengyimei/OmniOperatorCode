import { type FileEntry, textDigest, treeDigest } from '@omnioperator/cp-core';
import { type ChangeReview, type ProductRun, validate } from '@omnioperator/pd-contracts';
import { cleanText, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import {
  type BuildTarget,
  plainName,
  requestedTarget,
  targetFiles,
  targetMismatch,
  textRows,
} from './build-target.js';
import { starterContent } from './build-files.js';

type Suite = { operation: string; status: string; exit: number | null };
type Review = {
  create?: string;
  creates?: string[];
  decision: ChangeReview;
  tests: Suite[];
  changes: { file: string; from: string; to: string; patch: string }[];
};

// One minimal changed line range per edited file. This is a display projection only.
export function changedRange(left: string, right: string) {
  const lines = (s: string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const a = lines(left),
    b = lines(right);
  let first = 0,
    last = 0;
  while (first < a.length && a[first] === b[first]) first++;
  while (last < Math.min(a.length, b.length) - first && a[a.length - last - 1] === b[b.length - last - 1])
    last++;
  const old = a.slice(first, a.length - last),
    next = b.slice(first, b.length - last);
  return { first, old, next };
}

export function hunk(left: string, right: string) {
  const { first, old, next } = changedRange(left, right);
  const side = (prefix: string, v: string[]) =>
    v.map((s) => prefix + (s.endsWith('\n') ? s : s + '\n\\ No newline at end of file\n')).join('');
  return (
    '@@ -' +
    (first + Number(old.length > 0)) +
    ',' +
    old.length +
    ' +' +
    (first + Number(next.length > 0)) +
    ',' +
    next.length +
    ' @@\n' +
    side('-', old) +
    side('+', next)
  );
}

export function recordReview(
  db: Journal,
  id: string,
  source: FileEntry[],
  result: readonly FileEntry[],
  writable: string[],
  candidate: string,
  evidence: string[],
  tests: Suite[],
  create?: string | readonly string[],
) {
  const run = db.need<ProductRun>('run', id);
  requireThat(
    run.project === db.project &&
      run.state === 'running' &&
      run.mode === 'build' &&
      treeDigest(result) === candidate,
    'REVIEW',
  );
  const files = new Map(result);
  const creates = Array.isArray(create) ? [...create] : create ? [create] : [];
  if (creates.length) {
    requireThat(
      new Set(creates).size === creates.length && creates.every((file) => writable.includes(file)),
      'DENIED',
    );
    requireThat(
      source.length === creates.length &&
        source.every(([file, old]) => creates.includes(file) && old === starterContent(file)),
      'REVIEW',
    );
  }
  requireThat(
    files.size === source.length && tests.at(-1)?.status === 'passed' && tests.at(-1)?.exit === 0,
    'REVIEW',
  );
  const changes = source.flatMap(([file, old]) => {
    const updated = files.get(file);
    requireThat(updated !== undefined, 'REVIEW');
    if (creates.includes(file)) {
      requireThat(old === starterContent(file), 'REVIEW');
      // A successful check of a placeholder is not a deliverable. Record
      // the evidence with no changes instead of requiring recovery.
      if (!updated.trim() || updated.trim() === old.trim()) return [];
    }
    if (updated === old) return [];
    requireThat(writable.includes(file), 'DENIED');
    if (updated.length) cleanText(updated);
    const original = creates.includes(file) ? '' : old;
    return [{ file, from: textDigest(original), to: textDigest(updated), patch: hunk(original, updated) }];
  });
  const decision = validate('pd19', {
    id,
    project: db.project,
    base: treeDigest(source),
    candidate,
    evidence,
    state: 'requested',
  });
  const payload: Review = {
    decision,
    tests,
    changes,
    ...(creates.length && { create: creates[0], ...(creates.length > 1 && { creates }) }),
  };
  // A display hunk can include both complete trees and a prefix per line.
  // Each encoded tree is bounded independently by the 4 MiB candidate vault.
  requireThat(Buffer.byteLength(JSON.stringify(payload)) <= 16 * 1024 * 1024, 'BUDGET');
  db.put('review', id, { payload, seal: digest(payload) });
  if (evidence.length) db.event({ kind: 'tool.observed', subject: id, run: id, revision: db.generation });
  return changes.length;
}

// A passing suite only covers its declared scope. Verify the user's
// explicit target against the immutable bytes, independently of model prose.
export function candidateFacts(db: Journal, id: string) {
  const { payload, seal } = db.need<{ payload: Review; seal: string }>('review', id);
  const { files } = db.need<{ files: FileEntry[] }>('candidate', id);
  const d = payload.decision;
  const last = payload.tests.at(-1);
  requireThat(
    seal === digest(payload) &&
      d.project === db.project &&
      d.id === id &&
      treeDigest(files) === d.candidate &&
      payload.changes.length &&
      last?.status === 'passed' &&
      last.exit === 0,
    'REVIEW',
  );
  const changed = payload.changes.map((c) => cleanText(c.file));
  const spec = db.need<{ spec: { target?: BuildTarget; mainReport?: true; direct?: true } }>(
    'disclosure',
    id,
  ).spec;
  let target = spec.target;
  // Legacy tasks did not bind an explicit target. Only flag an unambiguous
  // named text request, never infer a new creation permission from it.
  if (!target && !spec.mainReport) {
    try {
      const previous = requestedTarget(db.need<{ text: string }>('input', id).text);
      if (previous?.create && plainName(previous.file)) target = previous;
    } catch {
      /* No definite historical target. */
    }
  }
  const content = target && new Map(files).get(target.file);
  const mismatch: 'TARGET_MISMATCH' | 'TARGET_CONTENT' | undefined =
    targetMismatch(target, changed, content) ??
    (target?.create &&
    (!payload.create || !payload.creates
      ? payload.create !== target.file
      : targetFiles(target).some((file) => !payload.creates?.includes(file)))
      ? 'TARGET_MISMATCH'
      : undefined);
  const lines = target && plainName(target.file) && content !== undefined ? textRows(content) : undefined;
  return {
    changed,
    created: payload.create,
    createdFiles: payload.creates ?? (payload.create ? [payload.create] : []),
    lines,
    target,
    mismatch,
    candidate: d.candidate,
    tests: payload.tests.length,
  };
}

// Old guests could pass the unmodified baseline. Keep the original receipt
// untouched and use one interpretation across all workbench read models.
export function buildResult(db: Journal, run: ProductRun) {
  if (run.mode !== 'build' || run.state !== 'completed' || db.get('recheck', run.id)) return;
  const changes = db.get<{ payload?: { changes?: unknown[] } }>('review', run.id)?.payload?.changes;
  return Array.isArray(changes) ? (changes.length ? 'candidate' : 'empty') : undefined;
}

// Rechecks have their own receipts and stay visible to native inspection.
// Only original builds occupy the four candidate slots used by delivery.
export function recentBuilds(db: Journal, revision: number) {
  return readReviews(db, revision, undefined, true);
}
export function recentReviews(db: Journal, revision: number, selected?: string) {
  return readReviews(db, revision, selected, false);
}
function readReviews(db: Journal, revision: number, selected: string | undefined, originals: boolean) {
  const visible: Review[] = [];
  const rows =
    selected === undefined ? db.list<ProductRun>('run').reverse() : [db.get<ProductRun>('run', selected)];
  for (const run of rows) {
    if (!run) continue;
    if (
      (selected !== undefined && run.id !== selected) ||
      run.mode !== 'build' ||
      run.state !== 'completed' ||
      (originals && db.get('recheck', run.id)) ||
      db.get<{ trust: number }>('binding', run.id)?.trust !== revision
    )
      continue;
    const entry = db.get<{ payload: Review; seal: string }>('review', run.id);
    if (!entry) continue;
    if (originals && entry.payload.changes.length === 0) continue;
    const d = validate('pd19', entry.payload.decision);
    requireThat(
      entry.seal === digest(entry.payload) &&
        d.id === run.id &&
        d.project === db.project &&
        run.answer === 'Verified isolated candidate ' + d.candidate,
      'REVIEW',
    );
    visible.push(entry.payload);
    if (visible.length === 4) break;
  }
  return visible;
}
