import { type FileEntry, textDigest, treeDigest } from '@omnioperator/cp-core';
import type { ProductProject, WorkspaceItem } from '@omnioperator/pd-contracts';
import { cleanText, requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import type { WebCommand } from '@omnioperator/wb-contracts';
import { creationTargets, starterBase, starterContent } from './build-files.js';
import { hasTurnReference } from './build-target.js';
import { appliedOriginals } from './control.js';
import type { Plan } from './engineering.js';
import { changedRange, recentReviews } from './review.js';
import { readSteps, reportedMembers } from './team-records.js';
import { roster } from './worker-directory.js';
import { readSource } from './workspace.js';
import { occupiedPaths } from './workspace-paths.js';

// Resolve a browser selection against both original inputs and the sealed, verified output.
// Never use a browser path to open a file, or recover text by parsing the displayed patch.
export function diffReference(
  db: Journal,
  p: ProductProject,
  command: Extract<WebCommand, { action: 'feedback' }>,
) {
  const { run, change: a } = command;
  const review = recentReviews(db, p.revision, run)[0];
  requireThat(review && !db.get('recheck', run), 'DENIED');
  const spec = db.need<{ spec: Plan['spec'] }>('disclosure', run).spec;
  const { base, candidate, additional, ...firstChange } = a;
  requireThat(
    spec.project === p.id &&
      spec.base === review.decision.base &&
      base === spec.base &&
      candidate === review.decision.candidate,
    'CONFLICT',
  );
  const updated = db.need<{ files: FileEntry[] }>('candidate', run).files;
  requireThat(treeDigest(updated) === candidate, 'REVIEW');
  const output = new Map(updated);
  const creates = review.creates ?? (review.create ? [review.create] : creationTargets(spec));
  const originals = appliedOriginals(db, p, run, candidate);
  if (!originals) requireThat(spec.workspaceRevision === db.need('workspace', 'revision'), 'CONFLICT');
  const items = db.need<WorkspaceItem[]>('workspace', 'index');
  const identities = db.need<string[]>('workspace', 'identities');
  const starters = new Set(creationTargets(spec));
  const positions = new Map(items.map((item, i) => [item.file, i]));
  const occupied = occupiedPaths(items);
  const source: FileEntry[] = spec.files.map((name) => {
    if (starters.has(name))
      return originals ? [name, starterContent(name)] : starterBase(p.path, name, occupied);
    if (originals) {
      const original = originals.get(name) ?? output.get(name);
      requireThat(original !== undefined, 'REVIEW');
      return [name, original];
    }
    const i = positions.get(name) ?? -1;
    const entry = items[i];
    requireThat(entry && identities[i], 'CONFLICT');
    return [name, readSource(p.path, entry, identities[i]).text];
  });
  requireThat(treeDigest(source) === base, 'CONFLICT');
  const before = new Map(source);
  const team = a.note !== undefined ? roster(db, p.revision, run) : undefined;
  requireThat(!team || team.session === command.session, 'DENIED');
  const members = team ? reportedMembers(team, readSteps(db, run)) : [];
  const seen = new Set<string>();
  const notes: string[] = [];
  const references: string[] = [];
  for (const point of [firstChange, ...(additional ?? [])]) {
    const { file: name, side, line, end, digest, note, workerId } = point;
    const file = review.changes.find((c) => c.file === name);
    requireThat(
      (spec.writable.includes(name) || creates.includes(name)) &&
        file &&
        (side === 'base' ? file.from : file.to) === digest,
      'CONFLICT',
    );
    const left = creates.includes(name) ? '' : before.get(name),
      right = output.get(name);
    requireThat(
      left !== undefined &&
        right !== undefined &&
        textDigest(left) === file.from &&
        textDigest(right) === file.to,
      'REVIEW',
    );
    const { first, old, next } = changedRange(left, right);
    const lines = side === 'base' ? old : next;
    const id = JSON.stringify([name, side, line, end]);
    requireThat(
      !seen.has(id) && line > first && end >= line && end <= first + lines.length && end - line < 32,
      'CONFLICT',
    );
    seen.add(id);
    const owners = members.filter((m) => m.files.includes(name));
    const owner = owners.length === 1 ? owners[0] : undefined;
    requireThat(!workerId || owner?.workerId === workerId, 'DENIED');
    if (note !== undefined) {
      requireThat(note.trim() && !hasTurnReference(note), 'INVALID');
      // "Worker <id>" is an explicit dispatch directive. An attribution
      // must not collapse a multi-file review into a single assignment.
      const who = owner ? ' · Worker · ' + owner.workerId.slice(0, 8) : '';
      notes.push(
        notes.length +
          1 +
          '. ' +
          name +
          ' (' +
          (side === 'base' ? '−' : '+') +
          'L' +
          line +
          (end > line ? '–' + end : '') +
          who +
          ') ' +
          cleanText(note.trim()),
      );
    }
    const meta = {
      run,
      file: name,
      base,
      candidate,
      side,
      digest,
      line,
      end,
      ...(owner && { workerId: owner.workerId }),
    };
    references.push(
      '\n\n[Diff reference ' +
        JSON.stringify(a.note === undefined ? { run, ...a } : meta) +
        ']\n' +
        lines.slice(line - first - 1, end - first).join(''),
    );
  }
  return (notes.length ? '\n\n' + notes.join('\n') : '') + references.join('');
}
