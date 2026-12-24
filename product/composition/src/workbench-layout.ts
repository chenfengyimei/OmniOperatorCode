import { requireThat } from '@omnioperator/product-core';
import { type Journal } from '@omnioperator/product-store';
import {
  layout as validateLayout,
  type Layout,
  type LayoutView,
  type WebCommand,
} from '@omnioperator/wb-contracts';

type StoredLayout = {
  project: string;
  trust: number;
  revision: number;
  layout: Layout;
};

function checked(value: Layout, project: string) {
  const groups = new Set<string>();
  const panels = new Set<string>();
  requireThat(value.groups.length > 0 && value.groups.length <= 8, 'INVALID');
  requireThat(value.groups.some((group) => group.id === value.root), 'INVALID');
  for (const group of value.groups) {
    requireThat(!groups.has(group.id), 'INVALID');
    groups.add(group.id);
    const tabs = new Set<string>();
    for (const panel of group.tabs) {
      requireThat(!tabs.has(panel.id) && !panels.has(panel.id), 'INVALID');
      tabs.add(panel.id);
      panels.add(panel.id);
      if (panel.file) requireThat(!panel.file.startsWith('/') && !panel.file.includes('\\'), 'INVALID');
      if (panel.digest) requireThat(!!panel.file, 'INVALID');
    }
    if (group.active) requireThat(tabs.has(group.active), 'INVALID');
  }
  const splits = new Set<string>();
  for (const split of value.splits) {
    requireThat(!splits.has(split.id), 'INVALID');
    splits.add(split.id);
    requireThat(groups.has(split.id) || split.id === value.root, 'INVALID');
    requireThat(groups.has(split.parent), 'INVALID');
  }
  return validateLayout(value);
}

export function readWorkbenchLayout(
  db: Journal,
  project: string,
  trust: number,
  generation: number,
): LayoutView {
  const saved = db.get<StoredLayout>('workbench-layout', 'current');
  let valid: Layout | null = null;
  if (saved && saved.project === project && saved.trust === trust) {
    try {
      valid = validateLayout(saved.layout);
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
    revision: valid && saved ? saved.revision : 0,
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
  const previous = db.get<StoredLayout>('workbench-layout', 'current');
  const revision = previous && previous.project === project && previous.trust === trust ? previous.revision : 0;
  requireThat(command.revision === revision, 'CONFLICT');
  const layout = checked(command.layout, project);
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
