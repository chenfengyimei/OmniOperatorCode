import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { Layout } from '@omnioperator/wb-contracts';
import type { Focus } from './board/data.js';
import type { Project, Reference, Snapshot } from './channel.js';
import type { ComposerDraft } from './conversation.js';
import type { Item } from './inspect.js';
import type { Page, View } from './navigation.js';
import { conversationName } from './request-text.js';
import { Icon, type IconName, Modal } from './ui.js';

export type Destination = Page | View | 'settings' | 'details' | 'environment' | 'projects' | 'web';
type Selection = { index: number; item: Item };
export type Place = {
  id: number;
  page: Destination;
  source?: Focus;
  file?: Selection | undefined;
  editor?: number;
  workerSession?: string;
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

const layoutPages = new Set<Destination>([
  'board',
  'activity',
  'execution',
  'tree',
  'agents',
  'results',
  'team',
  'chat',
  'files',
  'approval',
  'collaboration',
  'recovery',
  'health',
  'intervention',
  'changes',
  'tasks',
  'evidence',
  'worker',
  'settings',
  'details',
  'environment',
  'projects',
  'web',
]);
function stableId(value: string) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return 'p' + (hash >>> 0).toString(16).padStart(8, '0');
}
function panelKey(tab: InspectorTab, place: Place | undefined, index: number) {
  return stableId(
    JSON.stringify({
      index,
      name: tab.name,
      page: place?.page ?? 'board',
      session: place?.source?.session,
      run: place?.source?.run,
      workerId: place?.source?.workerId,
      reviewer: place?.source?.reviewer,
      workerSession: place?.workerSession,
      file: place?.file?.item.file,
      digest: place?.file?.item.digest,
    }),
  );
}

export function serializeInspectorLayout(tabs: InspectorTab[], selected: number): Layout {
  const rows = tabs.map((tab, index) => {
    const place = tab.path[tab.at];
    const id = panelKey(tab, place, index);
    const page = place?.page ?? 'board';
    const panel: Layout['groups'][number]['tabs'][number] = {
      id,
      page,
      ...(place?.source?.session && { session: place.source.session }),
      ...(place?.source?.run && { run: place.source.run }),
      ...(place?.source?.workerId && { workerId: place.source.workerId }),
      ...(place?.source?.reviewer && { role: 'reviewer' as const }),
      ...(place?.workerSession && { workerSession: place.workerSession }),
      ...(place?.file && {
        index: place.file.index,
        file: place.file.item.file,
        digest: place.file.item.digest,
      }),
      ...(place?.title && { title: place.title }),
      ...(tab.name && { name: tab.name }),
      ...(tab.query && { query: tab.query }),
    };
    return { id, panel };
  });
  const active = rows.find((_, index) => tabs[index]?.id === selected)?.id ?? rows[0]?.id;
  return {
    root: 'main',
    groups: [
      {
        id: 'main',
        tabs: rows.map((row) => row.panel),
        ...(active && { active }),
      },
    ],
    splits: [],
  };
}

export function restoreInspectorLayout(layout: Layout): { tabs: InspectorTab[]; selected: number } {
  const group = layout.groups.find((item) => item.id === layout.root) ?? layout.groups[0];
  if (!group) return { tabs: [newTab(1)], selected: 1 };
  let sequence = 0;
  const tabs = group.tabs.map((panel, index) => {
    const tab = newTab(index + 1);
    tab.name = panel.name ?? '';
    tab.query = panel.query ?? '';
    const source =
      panel.session
        ? {
            session: panel.session,
            run: panel.run ?? '',
            ...(panel.workerId && { workerId: panel.workerId }),
            ...(panel.role === 'reviewer' && { reviewer: true }),
          }
        : undefined;
    const place: Place = {
      id: ++sequence,
      page: layoutPages.has(panel.page) ? panel.page : 'board',
      ...(source && { source }),
      ...(panel.workerSession && { workerSession: panel.workerSession }),
      ...(panel.title && { title: panel.title }),
      ...(panel.file && panel.digest && {
        file: { index: panel.index ?? 0, item: { file: panel.file, digest: panel.digest } },
      }),
      ...((panel.page === 'chat' || panel.page === 'worker') && { drafts: new Map() }),
    };
    tab.path = [place];
    tab.at = 0;
    return tab;
  });
  const selected = tabs.find((_, index) => group.tabs[index]?.id === group.active)?.id ?? tabs[0]?.id ?? 1;
  return { tabs: tabs.length ? tabs : [newTab(1)], selected };
}
function newTab(id: number): InspectorTab {
  return {
    id,
    name: '',
    query: '',
    shortcuts: ['files', 'web', 'changes', 'tasks', 'evidence', 'chat', 'activity', 'results'],
    path: [],
    at: -1,
  };
}

const labels: Record<Destination, [IconName, string, string]> = {
  files: ['folder', '文件', 'Files'],
  web: ['globe', '网页预览', 'Web preview'],
  changes: ['diff', '变更', 'Changes'],
  tasks: ['task', '任务进度', 'Task progress'],
  evidence: ['shield', '证据', 'Evidence'],
  activity: ['pulse', '活动流', 'Activity'],
  board: ['board', '工作台总览', 'Overview'],
  settings: ['key', '模型与供应商', 'Models & providers'],
  chat: ['chat', '新对话', 'New chat'],
  worker: ['chat', 'Worker 会话', 'Worker conversation'],
  health: ['shield', '本地连接', 'Local connection'],
  tree: ['task', '项目任务', 'Project tasks'],
  results: ['box', '项目变更', 'Project changes'],
  details: ['box', '请求详情', 'Request details'],
  approval: ['bell', '待我处理', 'Inbox'],
  recovery: ['history', '核查与恢复', 'Recovery'],
  intervention: ['branch', '动态介入', 'Intervention'],
  collaboration: ['arcs', '协作', 'Collaboration'],
  agents: ['person', '任务分工', 'Team roles'],
  team: ['arcs', '团队观察', 'Team'],
  execution: ['graph', '流程详情', 'Workflow details'],
  environment: ['server', '构建环境', 'Build environment'],
  projects: ['folder', '项目与工作目录', 'Projects & folders'],
};
export function placeLabel(place: Place, en: boolean) {
  if (place.cleared) return en ? 'Unavailable' : '会话不可用';
  if (place.file) {
    const name = place.file.item.file.split('/').at(-1) || place.file.item.file;
    return place.page === 'web' ? (en ? 'Preview · ' : '预览 · ') + name : name;
  }
  if (place.title) return place.title;
  if (place.page === 'worker' && place.source?.workerId)
    return 'Worker · ' + place.source.workerId.slice(0, 8);
  if (place.page === 'details' && place.source?.task) return en ? 'Task details' : '任务详情';
  if (place.page === 'chat' && place.source?.session) return en ? 'Conversation' : '会话';
  return labels[place.page][en ? 2 : 1];
}
function tabLabel(tab: InspectorTab, en: boolean) {
  const place = tab.path[tab.at];
  return (
    tab.name.trim() ||
    (place
      ? placeLabel(place, en)
      : tab.id === 1
        ? en
          ? 'Shortcuts'
          : '快捷入口'
        : (en ? 'Tab ' : '标签页 ') + tab.id)
  );
}

function unsaved(place: Place) {
  return !!place.quote || (!!place.drafts && [...place.drafts.values()].some((d) => d.pending || d.dirty));
}

// Tab history belongs to this project, trust revision and host generation.
// Neither URLs nor persistent browser storage carry source, draft or session data.
export function useInspectorTabs() {
  const [tabs, setTabs] = useState(() => [newTab(1)]);
  const [selected, select] = useState(1);
  const serial = useRef(1);
  const sequence = useRef(0);
  const current = tabs.find((tab) => tab.id === selected);
  const restored = useRef(false);
  function place(page: Destination, source?: Focus): Place {
    return {
      id: ++sequence.current,
      page,
      ...(source && { source }),
      ...((page === 'chat' || page === 'worker') && { drafts: new Map() }),
    };
  }
  function append(page?: Destination, source?: Focus, file?: Selection, editor?: number) {
    const tab = newTab(++serial.current);
    if (page) {
      tab.path.push({ ...place(page, source), ...(file && { file }), ...(editor && { editor }) });
      tab.at = 0;
    }
    setTabs((tabs) => [...tabs, tab]);
    select(tab.id);
  }
  function close(id: number) {
    const index = tabs.findIndex((tab) => tab.id === id);
    const rest = tabs.filter((tab) => tab.id !== id);
    setTabs(rest);
    if (id === selected) select(rest[index]?.id ?? rest.at(-1)?.id ?? 0);
  }
  function update(patch: Partial<Omit<InspectorTab, 'id'>>, id = selected) {
    setTabs((tabs) => tabs.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab)));
  }
  // A late title or first-message receipt belongs only to the original pane.
  const patch = useCallback(
    (
      id: number,
      value: Partial<Pick<Place, 'source' | 'title' | 'quote' | 'refresh' | 'file' | 'workerSession'>>,
    ) => {
      setTabs((tabs) =>
        tabs.map((tab) =>
          tab.path.some((p) => p.id === id)
            ? { ...tab, path: tab.path.map((p) => (p.id === id ? { ...p, ...value } : p)) }
            : tab,
        ),
      );
    },
    [],
  );
  const forget = useCallback((session: string) => {
    setTabs((all) =>
      all.map((tab) => {
        const matches = (p: Place) =>
          ((p.page === 'chat' || p.page === 'worker') && p.source?.session === session) ||
          p.workerSession === session;
        if (!tab.path.some(matches)) return tab;
        return {
          ...tab,
          path: tab.path.map((p): Place => (matches(p) ? { id: p.id, page: 'chat', cleared: true } : p)),
        };
      }),
    );
  }, []);
  function visit(page: Destination, source?: Focus, separate = false) {
    if (source && (page === 'worker' || page === 'chat')) {
      for (const tab of tabs) {
        const at = tab.path.findIndex(
          (p) =>
            p.page === 'worker' &&
            (page === 'chat'
              ? !!source.session && p.workerSession === source.session && !source.run
              : p.source?.session === source.session &&
                p.source?.run === source.run &&
                !!p.source?.reviewer === !!source.reviewer &&
                p.source?.workerId === source.workerId),
        );
        if (at < 0) continue;
        select(tab.id);
        update({ at }, tab.id);
        return;
      }
    }
    // Do not replace an editor with a second writer for the same session.
    if (page === 'chat' && source?.session) {
      for (const tab of tabs) {
        const at = tab.path.findIndex((p) => p.page === 'chat' && p.source?.session === source.session);
        if (at < 0) continue;
        select(tab.id);
        setTabs((all) =>
          all.map((t) =>
            t.id !== tab.id ? t : { ...t, at, path: t.path.map((p, i) => (i === at ? { ...p, source } : p)) },
          ),
        );
        return;
      }
    }
    if (!current || separate) return append(page, source);
    const path = current.path.slice(0, current.at + 1);
    if (current.path.slice(current.at + 1).some(unsaved)) return append(page, source);
    const next = place(page, source);
    // Bound retained work per tab without evicting an unfinished editor.
    if (path.length >= 10) {
      if (path[0] && unsaved(path[0])) return append(page, source);
      path.shift();
    }
    update({ path: [...path, next], at: path.length });
  }
  function openView(page: View | 'agents' | 'approval' | 'results' | 'activity', source: Focus) {
    const found = tabs.find((tab) => {
      const p = tab.path[tab.at];
      return (
        p?.page === page &&
        p.source?.session === source.session &&
        p.source.run === source.run &&
        (page !== 'worker' ||
          (!!p.source.reviewer === !!source.reviewer && p.source.workerId === source.workerId))
      );
    });
    if (found) return select(found.id);
    visit(page, source, !!current && (!!current.path.length || !!current.name || !!current.query));
  }
  function openFile(page: 'files' | 'web', index: number, item: Item, editor?: number) {
    const found = tabs.find((tab) => {
      const p = tab.path[tab.at];
      return (
        p?.page === page &&
        p.editor === editor &&
        p.file?.index === index &&
        p.file.item.file === item.file &&
        p.file.item.digest === item.digest
      );
    });
    if (found) return select(found.id);
    append(page, undefined, { index, item }, editor);
  }
  function move(id: number, target: number) {
    setTabs((all) => {
      const item = all.find((t) => t.id === id);
      const at = all.findIndex((t) => t.id === target);
      if (!item || at < 0 || id === target) return all;
      const rest = all.filter((t) => t !== item);
      rest.splice(at, 0, item);
      return rest;
    });
  }
  const restore = useCallback((layout: Layout) => {
    if (restored.current) return;
    const next = restoreInspectorLayout(layout);
    restored.current = true;
    serial.current = Math.max(1, ...next.tabs.map((tab) => tab.id));
    sequence.current = Math.max(0, ...next.tabs.flatMap((tab) => tab.path.map((place) => place.id)));
    setTabs(next.tabs);
    select(next.selected);
  }, []);
  const markRestored = useCallback(() => {
    restored.current = true;
  }, []);
  return {
    tabs,
    current,
    select,
    append,
    close,
    update,
    patch,
    visit,
    openFile,
    openView,
    move,
    restore,
    markRestored,
    restored,
    serialize: () => serializeInspectorLayout(tabs, selected),
    forget,
    edited: () => tabs.some((tab) => tab.path.some(unsaved)),
  };
}

export type Tabs = ReturnType<typeof useInspectorTabs>;
export function InspectorHeader({
  en,
  group,
  hide,
  closeInspector,
}: {
  en: boolean;
  group: Tabs;
  hide: () => void;
  closeInspector: RefObject<HTMLButtonElement | null>;
}) {
  const active = useRef<HTMLButtonElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const dragged = useRef<number | undefined>(undefined);
  const [drop, mark] = useState<number>();
  const selected = group.current?.id;
  const selectedIndex = group.tabs.findIndex((t) => t.id === selected);
  const [closing, confirmClose] = useState<number>();
  function close(id: number) {
    confirmClose(undefined);
    group.close(id);
    if (group.tabs.length === 1) hide();
    else if (selected !== id) active.current?.focus({ preventScroll: true });
  }
  function requestClose(tab: InspectorTab) {
    if (tab.path.some(unsaved)) confirmClose(tab.id);
    else close(tab.id);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: keep the active tab visible when adding or closing tabs.
  useLayoutEffect(() => {
    active.current?.focus({ preventScroll: true });
    const list = strip.current;
    const item = active.current?.closest('.inspector-tab') ?? active.current;
    if (!list || !item) return;
    const reveal = () => {
      const parent = list.getBoundingClientRect();
      const box = item.getBoundingClientRect();
      list.scrollLeft += Math.min(0, box.left - parent.left) + Math.max(0, box.right - parent.right);
    };
    reveal();
    const resize = new ResizeObserver(reveal);
    resize.observe(list);
    for (const child of list.children) resize.observe(child);
    return () => resize.disconnect();
  }, [selected, selectedIndex, group.tabs.length]);
  return (
    <header className="tabs">
      <div
        className="inspector-tab-list"
        ref={strip}
        role="toolbar"
        aria-label={en ? 'Inspector tabs' : '右栏标签页'}
        onWheel={(e) => {
          if (!e.ctrlKey && !e.deltaX) e.currentTarget.scrollLeft += e.deltaY;
        }}
        onKeyDown={(e) => {
          if (
            !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) ||
            e.altKey ||
            e.metaKey ||
            e.ctrlKey
          )
            return;
          const buttons = Array.from(
            e.currentTarget.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'),
          );
          const i = buttons.indexOf(e.target as HTMLButtonElement);
          if (i < 0) return;
          e.preventDefault();
          const next =
            e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? buttons.length - 1
                : (i + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next]?.click();
        }}
      >
        {group.tabs.map((tab) => {
          const current = selected === tab.id;
          const label = tabLabel(tab, en);
          const target = tab.path[tab.at];
          return (
            <div key={tab.id} className="inspector-tab" data-drop={drop === tab.id || undefined}>
              <button
                type="button"
                ref={current ? active : undefined}
                aria-pressed={current}
                title={target?.file?.item.file ?? label}
                className={current ? 'active' : ''}
                draggable
                onDragStart={(event) => {
                  dragged.current = tab.id;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', '');
                }}
                onDragOver={(event) => {
                  if (dragged.current === undefined) return;
                  event.preventDefault();
                  mark(dragged.current === tab.id ? undefined : tab.id);
                }}
                onDragLeave={() => mark(undefined)}
                onDragEnd={() => {
                  dragged.current = undefined;
                  mark(undefined);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (dragged.current !== undefined) group.move(dragged.current, tab.id);
                  dragged.current = undefined;
                  mark(undefined);
                }}
                onAuxClick={(event) => {
                  if (event.button === 1) requestClose(tab);
                }}
                onClick={() => group.select(tab.id)}
                onKeyDown={(event) => {
                  if (event.key === 'Delete') {
                    event.preventDefault();
                    requestClose(tab);
                  }
                }}
              >
                <Icon
                  name={
                    target
                      ? target.page === 'files' && target.file
                        ? 'page'
                        : labels[target.page][0]
                      : 'board'
                  }
                  size={14}
                />
                <span>{label}</span>
              </button>
              <button
                type="button"
                className="inspector-close-tab"
                aria-label={(en ? 'Close tab ' : '关闭标签页 ') + label}
                title={en ? 'Close tab' : '关闭标签页'}
                onClick={() => requestClose(tab)}
              >
                <Icon name="close" size={13} />
              </button>
            </div>
          );
        })}
      </div>
      {group.tabs.length > 0 && (
        <label className="inspector-tab-picker" title={en ? 'All tabs' : '所有标签页'}>
          <Icon name="down" size={15} />
          <select
            autoComplete="off"
            aria-label={en ? 'All tabs' : '所有标签页'}
            value={selected}
            onChange={(event) => group.select(Number(event.target.value))}
          >
            {group.tabs.map((tab) => (
              <option key={tab.id} value={tab.id}>
                {tabLabel(tab, en)}
              </option>
            ))}
          </select>
        </label>
      )}
      <button
        type="button"
        className="inspector-new-tab"
        title={en ? 'New tab' : '新标签页'}
        aria-label={en ? 'New tab' : '新标签页'}
        onClick={() => group.append()}
      >
        <Icon name="add" size={16} />
      </button>
      <button
        type="button"
        ref={closeInspector}
        aria-label="Close"
        title={en ? 'Hide side panel' : '收起侧栏'}
        onClick={hide}
      >
        <Icon name="arrow" size={15} />
      </button>
      {closing !== undefined && (
        <Modal title={en ? 'Close this tab?' : '关闭此标签页？'} close={() => confirmClose(undefined)}>
          <p>
            {en
              ? 'This tab contains an unsaved draft, a reference or an unconfirmed request. Closing discards local edits and hides pending receipts.'
              : '标签页中还有草稿、引用或待核查的请求。关闭后会丢失未保存的输入，待核查提示也会关闭。'}
          </p>
          <footer>
            <button type="button" onClick={() => confirmClose(undefined)}>
              {en ? 'Keep tab' : '保留标签页'}
            </button>
            <button type="button" className="primary" onClick={() => close(closing)}>
              {en ? 'Close anyway' : '仍然关闭'}
            </button>
          </footer>
        </Modal>
      )}
    </header>
  );
}

export function InspectorStart({
  tab,
  update,
  en,
  project,
  items,
  visit,
}: {
  tab: InspectorTab;
  update: Tabs['update'];
  en: boolean;
  project: Project;
  items: Snapshot['items'];
  visit: Tabs['visit'];
}) {
  const [editing, edit] = useState(false);
  const needle = tab.query.trim().toLowerCase();
  const matches = items
    .filter(
      (item) =>
        item.state !== 'cleared' && (!needle || conversationName(item, en).toLowerCase().includes(needle)),
    )
    .slice(0, 6);
  const quick = [
    { page: 'files', hint: en ? 'Browse source' : '浏览项目源码' },
    { page: 'web', hint: en ? 'Preview HTML' : '预览本地 HTML' },
    { page: 'changes', hint: en ? 'Review edits' : '查看代码修改' },
    { page: 'tasks', hint: en ? 'Work, blockers & reviews' : '看开发、阻塞和验收' },
    { page: 'evidence', hint: en ? 'Check results' : '核对验证结果' },
    { page: 'chat', hint: en ? 'Start a chat' : '在右侧新建对话' },
    { page: 'activity', hint: en ? 'Follow updates' : '跟进执行与回执' },
    { page: 'results', hint: en ? 'Project changes' : '浏览项目成果' },
    { page: 'settings', hint: en ? 'Manage connections' : '管理全局连接' },
    { page: 'agents' as const, hint: en ? 'Who is developing and reviewing' : '查看开发与评审分工' },
    { page: 'approval' as const, hint: en ? 'Review pending decisions' : '查看需要你决定的事项' },
    { page: 'execution' as const, hint: en ? 'Trace dependencies' : '查看任务关系和内容来源' },
  ] as const;
  const entries = quick.map(({ page, hint }) => ({
    label: page === 'chat' ? (en ? 'Chat' : '会话') : labels[page][en ? 2 : 1],
    page,
    icon: labels[page][0],
    hint,
    run: () => visit(page),
  }));
  const visible = entries.filter((item) =>
    needle
      ? (item.label + ' ' + item.hint).toLowerCase().includes(needle)
      : tab.shortcuts.includes(item.page),
  );
  return (
    <div className="inspector-start">
      <div className="inspector-start-head">
        <div>
          <small>{project.name}</small>
          <h2>{tabLabel(tab, en)}</h2>
        </div>
        <button
          type="button"
          className="inspector-customize"
          aria-expanded={editing}
          onClick={() => edit(!editing)}
        >
          <Icon name={editing ? 'check' : 'sliders'} size={14} />
          {editing ? (en ? 'Done' : '完成') : en ? 'Customize' : '自定义'}
        </button>
      </div>
      {editing && (
        <div className="inspector-editor">
          <label>
            {en ? 'Tab name' : '标签页名称'}
            <input
              autoComplete="off"
              maxLength={32}
              placeholder={tabLabel({ ...tab, name: '' }, en)}
              value={tab.name}
              onChange={(event) => update({ name: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) edit(false);
              }}
            />
          </label>
          <div className="inspector-shortcuts">
            {entries.map(({ page, label }) => {
              const active = tab.shortcuts.includes(page);
              return (
                <button
                  type="button"
                  aria-pressed={active}
                  key={page}
                  onClick={() =>
                    update({
                      shortcuts: active
                        ? tab.shortcuts.filter((key) => key !== page)
                        : [...tab.shortcuts, page],
                    })
                  }
                >
                  <Icon name={active ? 'check' : 'add'} size={14} />
                  {label}
                </button>
              );
            })}
          </div>
          <small>
            {en
              ? 'Applies to this tab until you reload or change projects.'
              : '只对当前标签页生效。刷新或切换项目后重置。'}
          </small>
        </div>
      )}
      <label className="inspector-search">
        <Icon name="search" size={16} />
        <input
          autoComplete="off"
          aria-label={en ? 'Search workspace' : '搜索工作台'}
          placeholder={en ? 'Search conversations or workspace' : '搜索会话或工作台'}
          value={tab.query}
          maxLength={128}
          onChange={(event) => update({ query: event.target.value })}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || !needle) return;
            // Navigation can focus the back button before the key's default action.
            event.preventDefault();
            if (visible[0]) visible[0].run();
            else if (matches[0]) visit('chat', { session: matches[0].id, run: '' });
          }}
        />
        <kbd>↵</kbd>
      </label>
      {needle && !visible.length && !matches.length && (
        <p role="status">{en ? 'No matches.' : '没有匹配的入口或会话。'}</p>
      )}
      {!!visible.length && (
        <section className="inspector-start-section">
          <div className="inspector-section-title">
            <h3>{en ? 'Open in this tab' : '在此标签页打开'}</h3>
          </div>
          <div className="inspector-quick-grid">
            {visible.map((item) => (
              <button
                type="button"
                className="inspector-quick-card"
                aria-label={item.label}
                key={item.label}
                onClick={() => item.run()}
              >
                <span className="inspector-quick-icon">
                  <Icon name={item.icon} size={17} />
                </span>
                <b>{item.label}</b>
                <small>{item.hint}</small>
              </button>
            ))}
          </div>
        </section>
      )}
      {(!needle || !!matches.length) && (
        <section className="inspector-start-section inspector-recommended">
          <div className="inspector-section-title">
            <h3>{needle ? (en ? 'Conversations' : '匹配的会话') : en ? 'Recommended' : '推荐'}</h3>
          </div>
          {!needle && (
            <button type="button" className="inspector-recommendation" onClick={() => visit('board')}>
              <Icon name="board" size={17} />
              <span>
                <b>{en ? 'Workbench overview' : '工作台总览'}</b>
                <small>
                  {en ? 'Project health, progress and recent activity' : '项目状态、进度与最近活动'}
                </small>
              </span>
              <Icon name="arrow" size={15} />
            </button>
          )}
          {matches.map((item) => (
            <button
              type="button"
              className="inspector-recommendation"
              key={item.id}
              onClick={() => visit('chat', { session: item.id, run: '' })}
            >
              <Icon name={item.parent ? 'branch' : 'chat'} size={17} />
              <span>
                <b>{conversationName(item, en)}</b>
                <small>{en ? 'Recent conversation' : '最近会话'}</small>
              </span>
              <Icon name="arrow" size={15} />
            </button>
          ))}
          {!needle && (
            <button
              type="button"
              className="inspector-recommendation muted-recommendation"
              onClick={() => visit('health')}
            >
              <Icon name="shield" size={17} />
              <span>
                <b>{en ? 'Local connection' : '本地连接'}</b>
                <small>{en ? 'Check access and runtime status' : '查看访问权限与运行状态'}</small>
              </span>
              <Icon name="arrow" size={15} />
            </button>
          )}
        </section>
      )}
    </div>
  );
}
