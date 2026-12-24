import { type FileEntry, textDigest, treeDigest } from '@omnioperator/cp-core';
import type { ProductProject, WorkspaceItem } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import type { WebCommand } from '@omnioperator/wb-contracts';
import { creationTarget, starterBase } from './build-files.js';
import type { Plan } from './engineering.js';
import { changedRange, recentReviews } from './review.js';
import { readItem } from './workspace.js';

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
  const file = review.changes.find((c) => c.file === a.file);
  requireThat(
    spec.project === p.id &&
      spec.workspaceRevision === db.need('workspace', 'revision') &&
      spec.base === review.decision.base &&
      a.base === spec.base &&
      a.candidate === review.decision.candidate &&
      spec.writable.includes(a.file) &&
      file &&
      (a.side === 'base' ? file.from : file.to) === a.digest,
    'CONFLICT',
  );
  const updated = db.need<{ files: FileEntry[] }>('candidate', run).files;
  requireThat(treeDigest(updated) === a.candidate, 'REVIEW');
  const items = db.need<WorkspaceItem[]>('workspace', 'index');
  const identities = db.need<string[]>('workspace', 'identities');
  const source: FileEntry[] = spec.files.map((name) => {
    if (creationTarget(spec) === name) return starterBase(p.path, name, items);
    const i = items.findIndex((item) => item.file === name);
    const entry = items[i];
    requireThat(entry && identities[i], 'CONFLICT');
    return [name, readItem(p.path, entry, identities[i]).text];
  });
  requireThat(treeDigest(source) === a.base, 'CONFLICT');
  const left = creationTarget(spec) === a.file ? '' : new Map(source).get(a.file),
    right = new Map(updated).get(a.file);
  requireThat(
    left !== undefined &&
      right !== undefined &&
      textDigest(left) === file.from &&
      textDigest(right) === file.to,
    'REVIEW',
  );
  const { first, old, next } = changedRange(left, right);
  const lines = a.side === 'base' ? old : next;
  requireThat(
    a.line > first && a.end >= a.line && a.end <= first + lines.length && a.end - a.line < 32,
    'CONFLICT',
  );
  return (
    '\n\n[Diff reference ' +
    JSON.stringify({ run, ...a }) +
    ']\n' +
    lines.slice(a.line - first - 1, a.end - first).join('')
  );
}
