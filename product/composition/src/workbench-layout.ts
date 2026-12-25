import { requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import {
  type Layout,
  type LayoutView,
  layout as validateLayout,
  type WebCommand,
} from '@omnioperator/wb-contracts';

type StoredLayout = {
  project: string;
  trust: number;
  revision: number;
  layout: Layout;
};

function checked(raw: Layout) {
  const value = validateLayout(raw);
  let primary = 0;
  const writers = new Set<string>();
  const groups = new Set<string>();
  const panels = new Set<string>();
  requireThat(value.groups.length > 0 && value.groups.length <= 8, 'INVALID');
  requireThat(
    value.groups.some((group) => group.id === value.root),
    'INVALID',
  );
  for (const group of value.groups) {
    requireThat(!groups.has(group.id), 'INVALID');
    groups.add(group.id);
    const tabs = new Set<string>();
    for (const panel of group.tabs) {
      requireThat(!tabs.has(panel.id) && !panels.has(panel.id), 'INVALID');
      tabs.add(panel.id);
      panels.add(panel.id);
      if (panel.file) {
        requireThat(
          !/^[a-z]:/i.test(panel.file) &&
            !/[\\\p{Cc}]/u.test(panel.file) &&
            panel.file.split('/').every((part) => part && part !== '.' && part !== '..'),
          'INVALID',
        );
      }
      if (panel.kind === 'primary') requireThat(panel.page === 'chat' && ++primary === 1, 'INVALID');
      if (!panel.kind && (panel.page === 'worker' || panel.page === 'chat')) {
        const target = panel.page === 'worker' ? panel.workerSession : panel.session;
        if (target) {
          requireThat(!writers.has(target), 'INVALID');
          writers.add(target);
        }
      }
      if (panel.digest) requireThat(!!panel.file, 'INVALID');
      if (panel.line)
        requireThat(
          !!panel.file && !!panel.digest && (panel.page === 'files' || panel.page === 'web'),
          'INVALID',
        );
      if (panel.bookmark) {
        requireThat(
          !!panel.session &&
            (panel.page === 'chat' ||
              (panel.page === 'worker' &&
                !!panel.run &&
                (!!panel.workerSession || panel.bookmark.id === panel.run))),
          'INVALID',
        );
      }
      const review = panel.reviewPoint;
      if (review)
        requireThat(
          (panel.page === 'changes' || panel.page === 'results') &&
            !!panel.session &&
            review.run === panel.run &&
            !!review.side === !!review.line,
          'INVALID',
        );
    }
    if (group.active) requireThat(tabs.has(group.active), 'INVALID');
  }
  // Each step divides one live leaf, preserving its id for the first child.
  const reached = new Set([value.root]);
  for (const split of value.splits) {
    requireThat(reached.has(split.parent) && groups.has(split.id) && !reached.has(split.id), 'INVALID');
    reached.add(split.id);
  }
  requireThat(reached.size === groups.size && (!value.active || reached.has(value.active)), 'INVALID');
  return value;
}

export function readWorkbenchLayout(
  db: Journal,
  project: string,
  trust: number,
  generation: number,
): LayoutView {
  const saved = db.get<StoredLayout>('workbench-layout', 'current');
  let valid: Layout | null = null;
  let revision = 0;
  if (saved && saved.project === project && saved.trust === trust) {
    try {
      requireThat(Number.isSafeInteger(saved.revision) && saved.revision >= 0, 'INVALID');
      revision = saved.revision;
      valid = checked(saved.layout);
    } catch {
      // A damaged presentation record must fall back to the default layout.
      // It never becomes a source of project or execution state.
      valid = null;
    }
  }
  return {
    project,
    trust,
    generation,
    cursor: db.cursor(),
    revision,
    layout: valid,
  };
}

export function saveWorkbenchLayout(
  db: Journal,
  project: string,
  trust: number,
  generation: number,
  command: Extract<WebCommand, { action: 'setLayout' }>,
) {
  const { revision } = readWorkbenchLayout(db, project, trust, generation);
  requireThat(command.revision === revision, 'CONFLICT');
  const layout = checked(command.layout);
  const next: StoredLayout = { project, trust, revision: revision + 1, layout };
  db.atomic(() => db.put('workbench-layout', 'current', next));
  return {
    project,
    trust,
    generation,
    cursor: db.cursor(),
    revision: next.revision,
    layout,
  } satisfies LayoutView;
}
