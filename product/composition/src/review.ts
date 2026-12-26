import { type FileEntry, pathOf, textDigest, treeDigest } from '@omnioperator/cp-core';
import { type ChangeReview, type ProductRun, validate } from '@omnioperator/pd-contracts';
import { cleanText, requireThat } from '@omnioperator/product-core';
import { batchProgress, continuation, type ModuleUnit } from './module-progress.js';
import { readSteps } from './team-records.js';
import { roster } from './worker-directory.js';
import { digest, type Journal } from '@omnioperator/product-store';
import { creationRoots, maxBuildFileBytes, starterContent, withinRoots } from './build-files.js';
import {
  type BuildTarget,
  newTargets,
  plainName,
  requestedTarget,
  targetMismatch,
  textRows,
} from './build-target.js';

// The canonical protocol encoder accepts at most 256 entries per array.
export const evidencePageSize = 256;
type Suite = { operation: string; status: string; exit: number | null };
type Review = {
  create?: string;
  creates?: string[];
  decision: ChangeReview;
  // PD19 stays a single page. Every earlier page is part of the same
  // sealed payload, and is verified together with the final test receipt.
  priorEvidence?: string[][];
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
  const sourcePaths = new Set(source.map(([file]) => file));
  const explicit = Array.isArray(create) ? [...create] : create ? [create] : [];
  const discovered = result.filter(([file]) => !sourcePaths.has(file)).map(([file]) => file);
  const creates = [...explicit, ...discovered];
  const roots = createRoots ?? [];
  requireThat(new Set(creates).size === creates.length, 'DENIED');
  for (const file of creates) {
    pathOf(file);
    if (sourcePaths.has(file)) {
      requireThat(
        explicit.includes(file) && source.find(([name]) => name === file)?.[1] === starterContent(file),
        'REVIEW',
      );
    } else {
      requireThat(withinRoots(file, roots), 'DENIED');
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
    if (creates.includes(file)) {
      requireThat(old === starterContent(file), 'REVIEW');
      // A successful check of a placeholder is not a deliverable. Record
      // the evidence with no changes instead of requiring recovery.
      if (!updated.trim() || updated.trim() === old.trim()) return [];
    }
    if (updated === old) return [];
    requireThat(writable.includes(file) || creates.includes(file), 'DENIED');
    if (updated.length) cleanText(updated);
    const original = creates.includes(file) ? '' : old;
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
  let at = 0;
  while (evidence.length - at > evidencePageSize) {
    const page = validate('pd19', {
      id,
      project: db.project,
      base: treeDigest(source),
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
    base: treeDigest(source),
    candidate,
    evidence: evidence.slice(at),
    state: 'requested',
  });
  const units = db.get<{ spec?: { units?: ModuleUnit[] } }>('disclosure', id)?.spec?.units;
  const published = units
    ? creates.filter((file) => changes.some((change) => change.file === file))
    : creates;
  if (units)
    requireThat(
      creates.every((file) => published.includes(file) || files.get(file) === starterContent(file)),
      'REVIEW',
    );
  const payload: Review = {
    decision,
    ...(priorEvidence.length && { priorEvidence }),
    tests,
    changes,
    ...(published.length && { create: published[0], ...(published.length > 1 && { creates: published }) }),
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
      (expectedCreates.some((file) => !createdFiles.includes(file)) ||
      createdFiles.some((file) => !changed.includes(file))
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
  };
}

function completedReports(db: Journal, id: string, units: ModuleUnit[], changed: string[]) {
  const team = roster(db, db.need<{ trust: number }>('binding', id).trust, id);
  const steps = readSteps(db, id);
  return units.every((unit) => {
    const member = team?.members.find((m) => digest(m.files) === digest(unit.files));
    const step = member && steps.find((s) => s.role === 'worker' && s.workerId === member.workerId);
    return (
      step?.state === 'completed' &&
      changed
        .filter((file) => withinRoots(file, creationRoots(unit.files)))
        .every((file) => step.files.includes(file))
    );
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
