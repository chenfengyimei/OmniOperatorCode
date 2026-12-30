import type { Layout } from '@omnioperator/wb-contracts';
import type { Focus } from './board/data.js';
import type { Bookmark, LayoutPanel as Panel, ReviewPoint, Reference } from './channel.js';
import type { ComposerDraft } from './conversation-types.js';
import type { SourceItem as Item } from './channel.js';
import type { Page, View } from './navigation.js';
export type Destination =
  | Exclude<Page, 'events'>
  | View
  | 'settings'
  | 'details'
  | 'environment'
  | 'projects'
  | 'web';
export type Selection = { index: number; item: Item };
export type Place = {
  bookmark?: Bookmark | undefined;
  scroll?: number | undefined;
  reviewPoint?: ReviewPoint | undefined;
  id: number;
  page: Destination;
  source?: Focus;
  file?: Selection | undefined;
  editor?: number;
  workerSession?: string;
  restoredSession?: string;
  memberId?: string;
  feedbackDirty?: boolean;
  title?: string;
  drafts?: Map<string, ComposerDraft>;
  quote?: Reference | undefined;
  cleared?: true;
  refresh?: number;
};
export type InspectorTab = {
  id: number;
  name: string;
  query: string;
  shortcuts: Destination[];
  path: Place[];
  at: number;
};

export type Group = { id: string; tabs: InspectorTab[]; selected: number };
export type Split = Layout['splits'][number];
export type Desk = {
  root: string;
  groups: Group[];
  active: string;
  splits: Split[];
  automatic: boolean;
  zoom: string;
};
const shortcuts: Destination[] = [
  'files',
  'web',
  'changes',
  'tasks',
  'evidence',
  'chat',
  'activity',
  'results',
];
export function newTab(id: number): InspectorTab {
  return { id, name: '', query: '', shortcuts, path: [], at: -1 };
}
// Tab zero is the one existing main editor. Moving it never creates a second writer.
export function initialDesk(): Desk {
  return {
    root: 'primary',
    active: 'side',
    automatic: true,
    zoom: '',
    groups: [
      { id: 'primary', tabs: [newTab(0)], selected: 0 },
      { id: 'side', tabs: [newTab(1)], selected: 1 },
    ],
    splits: [{ parent: 'primary', id: 'side', axis: 'vertical', ratio: 57 }],
  };
}
export function choose(d: Desk, active: string, selected?: number): Desk {
  if (!d.groups.some((g) => g.id === active)) return d;
  const groups =
    selected === undefined
      ? d.groups
      : d.groups.map((g) =>
          g.id === active && g.tabs.some((t) => t.id === selected) ? { ...g, selected } : g,
        );
  return { ...d, groups, active, zoom: d.zoom && d.zoom !== active ? '' : d.zoom };
}
export function divide(
  d: Desk,
  parent: string,
  axis: Split['axis'],
  tab: InspectorTab,
  before = false,
): Desk {
  if (d.groups.length >= 8 || !d.groups.some((g) => g.id === parent)) return d;
  let n = 1;
  while (d.groups.some((g) => g.id === 'pane-' + n)) n++;
  const id = 'pane-' + n;
  // WB04 splits always keep the first child in the previous slot. For a
  // left/top insertion, rebase the slot, then return the original group
  // to the second child. No editor, tab or group changes its identity.
  const slot = (key: string) => (before && key === parent ? id : key);
  const previous = before
    ? d.splits.map((s) => ({ ...s, parent: slot(s.parent), id: slot(s.id) }))
    : d.splits;
  return {
    ...d,
    root: slot(d.root),
    active: id,
    zoom: '',
    automatic: d.automatic && d.splits.length > 0,
    groups: [...d.groups, { id, tabs: [tab], selected: tab.id }],
    splits: [...previous, { id: before ? parent : id, parent: slot(parent), axis, ratio: 50 }],
  };
}
export function neighbor(d: Desk, id: string) {
  const link = d.splits.findLast((s) => s.parent === id || s.id === id);
  return link?.id === id ? link.parent : link?.id;
}
// Undo only the last split involving this leaf. If the leaf was its first
// child, promote the second child's whole subtree into the old position.
function prune(d: Desk, id: string, active: string): Desk {
  const removed = d.splits.findLast((s) => s.parent === id || s.id === id);
  if (!removed) return d;
  const replace = (key: string) => (key === id ? removed.id : key);
  return {
    ...d,
    active,
    root: replace(d.root),
    zoom: '',
    automatic: d.automatic && removed !== d.splits[0],
    groups: d.groups.filter((g) => g.id !== id),
    splits: d.splits
      .filter((s) => s !== removed)
      .map((s) => ({ ...s, id: replace(s.id), parent: replace(s.parent) })),
  };
}
export function removeGroup(d: Desk, id: string, merge: boolean): Desk {
  const source = d.groups.find((g) => g.id === id),
    dest = d.groups.find((g) => g.id === neighbor(d, id));
  if (!source || !dest) return d;
  const tabs = merge ? source.tabs : source.tabs.filter((t) => !t.id);
  if (dest.tabs.length + tabs.length > 32) return d;
  const next = prune(d, id, dest.id);
  return {
    ...next,
    groups: next.groups.map((g) =>
      g !== dest ? g : { ...g, tabs: [...g.tabs, ...tabs], selected: merge ? source.selected : g.selected },
    ),
  };
}
export function removeTab(d: Desk, id: number): Desk {
  const g = d.groups.find((g) => g.tabs.some((t) => t.id === id));
  if (!g || !id) return d;
  if (g.tabs.length === 1) return removeGroup(d, g.id, false);
  const tabs = g.tabs.filter((t) => t.id !== id);
  const selected =
    g.selected === id ? ((tabs[g.tabs.findIndex((t) => t.id === id)] ?? tabs.at(-1))?.id ?? 0) : g.selected;
  return { ...d, groups: d.groups.map((item) => (item === g ? { ...g, tabs, selected } : item)) };
}
export function moveTab(d: Desk, id: number, to: string, before?: number): Desk {
  const from = d.groups.find((g) => g.tabs.some((t) => t.id === id)),
    dest = d.groups.find((g) => g.id === to);
  const tab = from?.tabs.find((t) => t.id === id);
  if (!from || !dest || !tab || before === id || (dest !== from && dest.tabs.length >= 32)) return d;
  const tabs = dest.tabs.filter((t) => t.id !== id);
  const index = before === undefined ? tabs.length : tabs.findIndex((t) => t.id === before);
  if (index < 0) return d;
  tabs.splice(index, 0, tab);
  const rest = from.tabs.filter((t) => t.id !== id);
  const next = from !== dest && !rest.length ? prune(d, from.id, to) : d;
  return choose(
    {
      ...next,
      groups: next.groups.map((g) =>
        g === dest
          ? { ...dest, tabs, selected: id }
          : g === from
            ? { ...g, tabs: rest, selected: from.selected === id ? (rest.at(-1)?.id ?? 0) : from.selected }
            : g,
      ),
    },
    to,
  );
}

export function encodeDesk(
  d: Desk,
  session: string,
  visible: boolean,
  collapsed: boolean,
  bookmark?: Bookmark,
  reading = true,
): Layout {
  const key = (id: number) => 't' + id;
  const places = new Map<number, string>();
  for (const g of d.groups)
    for (const t of g.tabs) {
      const p = t.path[t.at];
      if (p) places.set(p.id, key(t.id));
    }
  function encode(t: InspectorTab): Panel {
    const id = key(t.id);
    if (!t.id)
      return {
        id,
        kind: 'primary',
        page: 'chat',
        ...(session && { session }),
        ...(session && reading && bookmark && { bookmark }),
      };
    const p = t.path[t.at];
    const editor = p?.editor && (places.get(p.editor) ?? 'closed');
    const source = p?.source;
    return {
      id,
      page: p?.page ?? 'board',
      ...(!p && { kind: 'start' as const }),
      ...(p?.cleared && { kind: 'unavailable' as const }),
      ...(source?.session && { session: source.session }),
      ...(source?.run && { run: source.run }),
      ...(source?.workerId && { workerId: source.workerId }),
      ...(source?.reviewer && { role: 'reviewer' as const }),
      ...(source?.task && { task: source.task }),
      ...(source?.tab !== undefined && { tab: source.tab }),
      ...((p?.workerSession ?? p?.restoredSession) && {
        workerSession: p?.workerSession ?? p?.restoredSession,
      }),
      ...(p?.file && { index: p.file.index, file: p.file.item.file, digest: p.file.item.digest }),
      ...(reading && p?.bookmark && { bookmark: p.bookmark }),
      ...(reading && p?.file?.item.line && { line: p.file.item.line }),
      ...(reading && p?.file && p.scroll !== undefined && { scroll: p.scroll }),
      ...(reading && p?.reviewPoint && { reviewPoint: p.reviewPoint }),
      ...(editor && { editor }),
      ...(t.name && { name: t.name.slice(0, 120) }),
      ...(t.query && { query: t.query.slice(0, 256) }),
      ...(t.shortcuts !== shortcuts && { shortcuts: t.shortcuts }),
    };
  }
  return {
    root: d.root,
    active: d.active,
    automatic: d.automatic,
    visible,
    collapsed,
    groups: d.groups.map((g) => ({ id: g.id, active: key(g.selected), tabs: g.tabs.map(encode) })),
    splits: d.splits,
  };
}
export function decodeDesk(layout: Layout) {
  let serial = 0,
    sequence = 0;
  const places = new Map<string, number>();
  const refs = new Map<Place, string>();
  let main: Panel | undefined;
  let groups = layout.groups.map((g) => {
    let selected: number | undefined;
    const tabs = g.tabs.map((panel) => {
      const primary = panel.kind === 'primary';
      if (primary) main = panel;
      const tab = newTab(primary ? 0 : ++serial);
      if (panel.id === g.active) selected = tab.id;
      tab.name = panel.name ?? '';
      tab.query = panel.query ?? '';
      if (panel.shortcuts) tab.shortcuts = panel.shortcuts.filter((v) => v !== 'health');
      if (primary || panel.kind === 'start') return tab;
      const p: Place = {
        id: ++sequence,
        page: panel.page === 'health' ? 'environment' : panel.page,
        ...(panel.bookmark && { bookmark: panel.bookmark }),
        ...(panel.scroll !== undefined && { scroll: panel.scroll }),
        ...(panel.reviewPoint && { reviewPoint: panel.reviewPoint }),
        ...(panel.kind === 'unavailable' && { cleared: true }),
        ...((panel.session || panel.run || panel.task) && {
          source: {
            session: panel.session ?? '',
            run: panel.run ?? '',
            ...(panel.workerId && { workerId: panel.workerId }),
            ...(panel.role === 'reviewer' && { reviewer: true }),
            ...(panel.task && { task: panel.task }),
            ...(panel.tab !== undefined && { tab: panel.tab }),
          },
        }),
        ...(panel.workerSession && { restoredSession: panel.workerSession }),
        ...(panel.file &&
          panel.digest && {
            file: {
              index: panel.index ?? 0,
              item: { file: panel.file, digest: panel.digest, ...(panel.line && { line: panel.line }) },
            },
          }),
        ...((panel.page === 'chat' || panel.page === 'worker') && { drafts: new Map() }),
      };
      places.set(panel.id, p.id);
      if (panel.editor) refs.set(p, panel.editor);
      tab.path = [p];
      tab.at = 0;
      return tab;
    });
    return { id: g.id, tabs, selected: selected ?? tabs[0]?.id ?? 0 };
  });
  for (const [p, editor] of refs) p.editor = places.get(editor) ?? -1;
  let root = layout.root,
    splits = layout.splits;
  // WB 1.31 saved inspector tabs only. Keep them and put Main beside them.
  if (!main) {
    if (groups.length < 8) {
      let id = 'primary';
      while (groups.some((g) => g.id === id)) id += '0';
      groups = [{ id, tabs: [newTab(0)], selected: 0 }, ...groups];
      splits = [{ id: root, parent: id, axis: 'vertical', ratio: 57 }, ...splits];
      root = id;
    } else {
      const slot = groups.find((g) => g.tabs.length < 32);
      if (!slot) throw Error('BUDGET');
      slot.tabs.unshift(newTab(0));
    }
  }
  const desk: Desk = {
    root,
    groups,
    splits,
    active: layout.active ?? layout.root,
    automatic: layout.automatic ?? true,
    zoom: '',
  };
  return { desk, serial, sequence, primary: main };
}

// One writable conversation per Worker within a Main session. A later
// assignment changes the inspected run, never the owner of the draft.
export function sameWorker(p: Place, source: Focus) {
  const prior = p.source;
  return (
    p.page === 'worker' &&
    prior?.session === source.session &&
    !!prior.reviewer === !!source.reviewer &&
    ((prior.workerId === source.workerId && prior.run === source.run) ||
      (!!source.workerId && (prior.workerId ?? p.memberId) === source.workerId))
  );
}

// A tab's Back stack can contain more than one requested Worker. Move the
// other places to distinct tabs; copying their editor state would create
// duplicate writers. Keep the displayed place and unrelated history together.
export function teamLayout(
  desk: Desk,
  session: string,
  run: string,
  members: { workerId: string; module: string }[],
  nextTab: () => number,
  nextPlace: () => number,
) {
  const tabs = desk.groups.flatMap((g) => g.tabs);
  const used = new Set<string>();
  const targets = members.map(({ workerId, module }) => {
    const source = { session, run, workerId };
    for (const tab of tabs) {
      const found = tab.path.find((p) => sameWorker(p, source));
      if (found) return { source, module, tab, found };
    }
    return { source, module, tab: undefined, found: undefined };
  });
  const keep = new Map<number, Place>();
  const selected = new Set<Place>();
  for (const { source, tab, found } of targets) {
    if (used.has(source.workerId)) return;
    used.add(source.workerId);
    if (!tab || !found) continue;
    if (selected.has(found)) return;
    selected.add(found);
    if (!keep.has(tab.id) || tab.path[tab.at] === found) keep.set(tab.id, found);
  }
  const wanted = targets.map(({ source, module, tab, found }): InspectorTab => {
    const place: Place = {
      ...(found ?? { id: nextPlace(), page: 'worker', drafts: new Map() }),
      source,
      title: module,
      ...(found?.source?.run !== run && { bookmark: undefined }),
    };
    if (!tab || !found || keep.get(tab.id) !== found) return { ...newTab(nextTab()), at: 0, path: [place] };
    const path = tab.path.filter((p) => p === found || !selected.has(p));
    const at = path.indexOf(found);
    path[at] = place;
    return { ...tab, path, at };
  });
  return tileWorkers(desk, wanted);
}

// Reuse visible space first, then split the least subdivided Worker pane.
// Preserve other tabs and never discard a draft just to open a team.
export function tileWorkers(desk: Desk, wanted: InspectorTab[]) {
  if (new Set(wanted.map((t) => t.id)).size !== wanted.length) return;
  let next = { ...desk, zoom: '' };
  const occupied = new Set<string>();
  for (const tab of wanted) {
    const group = next.groups.find((g) => g.tabs.some((t) => t.id === tab.id));
    const spare = (g: Group) => !occupied.has(g.id) && g.selected !== 0;
    const free = next.groups.find(
      (g) => spare(g) && g.tabs.length < 32 && g.tabs.every((t) => !t.path.length && !t.name && !t.query),
    );
    let dest = group && spare(group) ? group : free;
    if (!dest && next.groups.length < 8) {
      const choices = next.groups.filter((g) => occupied.has(g.id));
      const parent =
        choices.sort((a, b) => depth(next, a.id) - depth(next, b.id))[0] ??
        next.groups.find(spare) ??
        next.groups[0];
      if (!parent) return;
      const axis = choices.length === 1 ? 'horizontal' : 'vertical';
      if (group)
        next = {
          ...next,
          groups: next.groups.map((g) =>
            g === group
              ? {
                  ...g,
                  tabs: g.tabs.filter((t) => t.id !== tab.id),
                  selected:
                    g.selected === tab.id ? (g.tabs.find((t) => t.id !== tab.id)?.id ?? 0) : g.selected,
                }
              : g,
          ),
        };
      next = divide(next, parent.id, axis, tab);
      occupied.add(next.active);
      continue;
    }
    dest ??=
      next.groups.find((g) => spare(g) && g.tabs.length < 32) ??
      next.groups.find((g) => g.selected === 0 && g.tabs.length < 32);
    if (!dest) {
      // The pane limit is independent of team size. Keep the visible
      // Workers selected and put the rest in reachable background tabs.
      const slot =
        group ??
        next.groups.filter((g) => g.tabs.length < 32).sort((a, b) => a.tabs.length - b.tabs.length)[0];
      if (!slot) return;
      next = {
        ...next,
        groups: next.groups.map((g) =>
          g === slot
            ? { ...g, tabs: group ? g.tabs.map((t) => (t.id === tab.id ? tab : t)) : [...g.tabs, tab] }
            : g,
        ),
      };
      continue;
    }
    if (group && group !== dest) next = moveTab(next, tab.id, dest.id);
    const to = dest.id;
    next = choose(
      {
        ...next,
        groups: next.groups.map((g) =>
          g.id !== to
            ? g
            : {
                ...g,
                tabs: group ? g.tabs.map((t) => (t.id === tab.id ? tab : t)) : [...g.tabs, tab],
              },
        ),
      },
      to,
      tab.id,
    );
    occupied.add(to);
  }
  return next;
}
function depth(desk: Desk, id: string) {
  let leaf = id,
    n = 0;
  for (const split of [...desk.splits].reverse()) {
    if (split.id !== leaf && split.parent !== leaf) continue;
    leaf = split.parent;
    n++;
  }
  return n;
}
