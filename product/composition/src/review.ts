import { type FileEntry, pathOf, textDigest, treeDigest } from '@omnioperator/cp-core';
import { type ChangeReview, type ProductRun, validate } from '@omnioperator/pd-contracts';
import { cleanText, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import {
  candidateBytes,
  creationRoots,
  insideDirectories,
  maxBuildFileBytes,
  starterContent,
} from './build-files.js';
import {
  type BuildTarget,
  newTargets,
  plainName,
  requestedTarget,
  targetMismatch,
  textRows,
} from './build-target.js';
import { batchProgress, continuation, type ModuleUnit } from './module-progress.js';
import { singleNumberChange } from './change-summary.js';
import { readSteps } from './team-records.js';
import { roster } from './worker-directory.js';

// The canonical protocol encoder accepts at most 256 entries per array.
export const evidencePageSize = 256;
export type Suite = { operation: string; status: string; exit: number | null };
type Review = {
  create?: string;
  creates?: string[];
  decision: ChangeReview;
  // PD19 stays a single page. Every earlier page is part of the same
  // sealed payload, and is verified together with the final test receipt.
  priorEvidence?: string[][];
  tests: Suite[];
  changes: { file: string; from: string; to: string; patch: string }[];
  patchPages?: { change: number; digest: string }[];
};

// Patches are display data. Keep the review seal small even when a single
// changed line spans an entire file. A page may span several small changes.
type Pieces = [number, string][];
const pageUnits = 128 * 1024;
function pagePatches(db: Journal, run: string, changes: Review['changes']) {
  const pages: NonNullable<Review['patchPages']> = [];
  let pieces: Pieces = [];
  let room = pageUnits;
  function flush() {
    const first = pieces[0];
    if (!first) return;
    const page = pages.length;
    const hash = digest([run, page, pieces]);
    db.put('review-pages:' + run, String(page), pieces);
    pages.push({ change: first[0], digest: hash });
    pieces = [];
    room = pageUnits;
  }
  if (changes.reduce((n, c) => n + c.patch.length, 0) <= pageUnits) return;
  for (const [index, change] of changes.entries()) {
    const patch = change.patch;
    for (let at = 0; at < patch.length; ) {
      if (room < 2) flush();
      let end = Math.min(patch.length, at + room);
      if (end < patch.length && /[\uDC00-\uDFFF]/.test(patch[end] ?? '')) end--;
      pieces.push([index, patch.slice(at, end)]);
      room -= end - at;
      at = end;
    }
    change.patch = '';
  }
  flush();
  return pages;
}

export function reviewPart(
  db: Journal,
  review: Review,
  part: { change: number; page: number; digest: string },
) {
  const run = review.decision.id;
  const expected = review.patchPages?.[part.page];
  requireThat(expected && expected.change === part.change && expected.digest === part.digest, 'CONFLICT');
  const pieces = db.need<Pieces>('review-pages:' + run, String(part.page));
  requireThat(digest([run, part.page, pieces]) === expected.digest, 'REVIEW');
  return { run, ...part, pieces };
}

// A Worker detail only needs one file. The preceding page may contain
// the beginning of this change, and the last may also start the next one.
export function reviewChange(db: Journal, review: Review, file: string) {
  const i = review.changes.findIndex((c) => c.file === file);
  const change = review.changes[i];
  if (!change || !review.patchPages) return change;
  let patch = '';
  for (const [page, part] of review.patchPages.entries()) {
    if (part.change > i) break;
    const next = review.patchPages[page + 1];
    if (next && next.change < i) continue;
    for (const [index, text] of reviewPart(db, review, { ...part, page }).pieces)
      if (index === i) patch += text;
  }
  requireThat(patch, 'REVIEW');
  return { ...change, patch };
}

// Legacy WB reads still request an inline display. Resolve it only after
// the seal and each part have been verified, outside status queries.
export function completeReview(db: Journal, review: Review) {
  const { patchPages, ...full } = review;
  if (!patchPages) return full;
  const changes = full.changes.map((c) => ({ ...c }));
  for (const [page, part] of patchPages.entries()) {
    for (const [i, text] of reviewPart(db, review, { ...part, page }).pieces) {
      const change = changes[i];
      requireThat(change, 'REVIEW');
      change.patch += text;
    }
  }
  requireThat(
    changes.every((c) => c.patch.length),
    'REVIEW',
  );
  return { ...full, changes };
}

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
  createRoots?: readonly string[],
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
  const sourcePaths = new Map(source);
  const writablePaths = new Set(writable);
  const explicit = Array.isArray(create) ? [...create] : create ? [create] : [];
  const discovered = result.filter(([file]) => !sourcePaths.has(file)).map(([file]) => file);
  const creates = [...explicit, ...discovered];
  const allowed = insideDirectories(createRoots);
  const created = new Set(creates);
  const starters = new Set(explicit);
  requireThat(
    created.size === creates.length && sourcePaths.size === source.length && files.size === result.length,
    'DENIED',
  );
  for (const file of creates) {
    pathOf(file);
    if (sourcePaths.has(file)) {
      requireThat(starters.has(file) && sourcePaths.get(file) === starterContent(file), 'REVIEW');
    } else {
      requireThat(allowed(file), 'DENIED');
      const text = files.get(file);
      requireThat(
        typeof text === 'string' && text.trim() && Buffer.byteLength(text) <= maxBuildFileBytes,
        'BUDGET',
      );
    }
  }
  requireThat(
    files.size >= source.length && tests.at(-1)?.status === 'passed' && tests.at(-1)?.exit === 0,
    'REVIEW',
  );
  const changes = source.flatMap(([file, old]) => {
    const updated = files.get(file);
    requireThat(updated !== undefined, 'REVIEW');
    if (created.has(file)) {
      requireThat(old === starterContent(file), 'REVIEW');
      // A successful check of a placeholder is not a deliverable. Record
      // the evidence with no changes instead of requiring recovery.
      if (!updated.trim() || updated.trim() === old.trim()) return [];
    }
    if (updated === old) return [];
    requireThat(writablePaths.has(file) || created.has(file), 'DENIED');
    if (updated.length) cleanText(updated);
    const original = created.has(file) ? '' : old;
    return [{ file, from: textDigest(original), to: textDigest(updated), patch: hunk(original, updated) }];
  });
  for (const file of creates.filter((name) => !sourcePaths.has(name))) {
    const updated = files.get(file);
    requireThat(updated !== undefined, 'REVIEW');
    cleanText(updated);
    changes.push({ file, from: textDigest(''), to: textDigest(updated), patch: hunk('', updated) });
  }
  const priorEvidence: string[][] = [];
  requireThat(new Set(evidence).size === evidence.length, 'REVIEW');
  const base = treeDigest(source);
  let at = 0;
  while (evidence.length - at > evidencePageSize) {
    const page = validate('pd19', {
      id,
      project: db.project,
      base,
      candidate,
      evidence: evidence.slice(at, at + evidencePageSize),
      state: 'requested',
    });
    priorEvidence.push(page.evidence);
    at += evidencePageSize;
  }
  const decision = validate('pd19', {
    id,
    project: db.project,
    base,
    candidate,
    evidence: evidence.slice(at),
    state: 'requested',
  });
  const units = db.get<{ spec?: { units?: ModuleUnit[] } }>('disclosure', id)?.spec?.units;
  const changed = new Set(changes.map((change) => change.file));
  const published = units ? creates.filter((file) => changed.has(file)) : creates;
  if (units)
    requireThat(
      creates.every((file) => changed.has(file) || files.get(file) === starterContent(file)),
      'REVIEW',
    );
  const patchPages = pagePatches(db, id, changes);
  const payload: Review = {
    ...(patchPages && { patchPages }),
    decision,
    ...(priorEvidence.length && { priorEvidence }),
    tests,
    changes,
    ...(published.length && { create: published[0], ...(published.length > 1 && { creates: published }) }),
  };
  requireThat(Buffer.byteLength(JSON.stringify(payload)) <= candidateBytes, 'BUDGET');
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
  const spec = db.need<{
    spec: {
      target?: BuildTarget;
      mainReport?: true;
      direct?: true;
      units?: ModuleUnit[];
      supporting?: string[];
    };
  }>('disclosure', id).spec;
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
  const createdFiles = payload.creates ?? (payload.create ? [payload.create] : []);
  const expectedCreates = target ? newTargets(target) : [];
  const createdPaths = new Set(createdFiles);
  const changedPaths = new Set(changed);
  const batch = batchProgress(spec.units, changed);
  // Only a whole, reported owner may be saved ahead of its peers. If the
  // tree also contains an incomplete module we cannot remove those bytes
  // after testing, so reject the entire candidate instead.
  const accepted = batch && (!batch.pending.length || completedReports(db, id, batch.completed, changed));
  const mismatch = spec.units
    ? accepted
      ? undefined
      : ('TARGET_MISMATCH' as const)
    : (targetMismatch(target, changed, content, [...createdFiles, ...(spec.supporting ?? [])]) ??
      (expectedCreates.some((file) => !createdPaths.has(file)) ||
      createdFiles.some((file) => !changedPaths.has(file))
        ? ('TARGET_MISMATCH' as const)
        : undefined));
  const lines = target && plainName(target.file) && content !== undefined ? textRows(content) : undefined;
  return {
    changed,
    remaining: accepted ? batch.pending : [],
    created: payload.create,
    createdFiles,
    lines,
    target,
    mismatch,
    candidate: d.candidate,
    tests: payload.tests.length,
    numberChange: singleNumberChange(payload),
  };
}

function completedReports(db: Journal, id: string, units: ModuleUnit[], changed: string[]) {
  const team = roster(db, db.need<{ trust: number }>('binding', id).trust, id);
  const steps = readSteps(db, id);
  return units.every((unit) => {
    const member = team?.members.find((m) => digest(m.files) === digest(unit.files));
    const step = member && steps.find((s) => s.role === 'worker' && s.workerId === member.workerId);
    if (step?.state !== 'completed') return false;
    const reported = new Set(step.files);
    const belongs = insideDirectories(creationRoots(unit.files));
    return changed.every((file) => !belongs(file) || reported.has(file));
  });
}

// Old guests could pass the unmodified baseline. Keep the original receipt
// untouched and use one interpretation across all workbench read models.
export function buildResult(db: Journal, run: ProductRun) {
  if (run.mode !== 'build' || run.state !== 'completed' || db.get('recheck', run.id)) return;
  const changes = db.get<{ payload?: { changes?: unknown[] } }>('review', run.id)?.payload?.changes;
  return Array.isArray(changes) ? (changes.length ? 'candidate' : 'empty') : undefined;
}

// Rechecks have their own receipts and stay visible to native inspection.
// Count a user's build once. Splitting it into more than four deliveries
// must not evict its earliest modules before reverse undo is possible.
export function recentBuilds(db: Journal, revision: number) {
  return readReviews(db, revision, undefined, true);
}
export function recentReviews(db: Journal, revision: number, selected?: string) {
  return readReviews(db, revision, selected, false);
}
function readReviews(db: Journal, revision: number, selected: string | undefined, originals: boolean) {
  const visible: Review[] = [];
  const roots = new Set<string>();
  const ids = selected === undefined ? db.reviewIds(revision) : [selected];
  for (const id of ids) {
    const run = db.get<ProductRun>('run', id);
    if (!run) continue;
    if (
      run.id !== id ||
      run.mode !== 'build' ||
      run.state !== 'completed' ||
      (originals && db.get('recheck', run.id)) ||
      db.get<{ trust: number }>('binding', run.id)?.trust !== revision
    )
      continue;
    const entry = db.get<{ payload: Review; seal: string }>('review', run.id);
    if (!entry) continue;
    if (originals && entry.payload.changes.length === 0) continue;
    if (originals) {
      let root: string;
      try {
        root = continuation(db, run, revision)?.root ?? run.id;
      } catch {
        // A damaged handoff is ineligible, but another task can still be inspected.
        continue;
      }
      if (roots.size === 4 && !roots.has(root)) break;
      roots.add(root);
    }
    const d = validate('pd19', entry.payload.decision);
    requireThat(
      entry.seal === digest(entry.payload) &&
        d.id === run.id &&
        d.project === db.project &&
        run.answer === 'Verified isolated candidate ' + d.candidate,
      'REVIEW',
    );
    visible.push(entry.payload);
    if (!originals && visible.length === 4) break;
  }
  return visible;
}
