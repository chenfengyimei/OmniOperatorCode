import type { Layout } from '@omnioperator/wb-contracts';
import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { Focus } from './board/data.js';
import type { Project, Snapshot } from './channel.js';
import type { Item } from './inspect.js';
import type { View } from './navigation.js';
import { conversationName } from './request-text.js';
import { Icon, type IconName, Modal } from './ui.js';
import {
  choose,
  type Destination,
  decodeDesk,
  divide,
  type Group,
  type InspectorTab,
  initialDesk,
  moveTab,
  neighbor,
  newTab,
  type Place,
  removeGroup,
  removeTab,
  type Selection,
  type Split,
  sameWorker,
  tileWorkers,
} from './workspace-model.js';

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
  if (place.page === 'worker' && place.source?.reviewer) return en ? 'Reviewer' : '评审 Worker';
  if (place.page === 'worker' && place.source?.workerId)
    return 'Worker · ' + place.source.workerId.slice(0, 8);
  if (place.page === 'details' && place.source?.task) return en ? 'Task details' : '任务详情';
  if (place.page === 'chat' && place.source?.session) return en ? 'Conversation' : '会话';
  return labels[place.page][en ? 2 : 1];
}
function tabLabel(tab: InspectorTab, en: boolean) {
  if (!tab.id) return en ? 'Main' : '主会话';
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
  return (
    !!place.feedbackDirty ||
    !!place.quote ||
    (!!place.drafts && [...place.drafts.values()].some((d) => d.pending || d.dirty))
  );
}

export function useInspectorTabs() {
  const [desk, setDesk] = useState(initialDesk);
  const serial = useRef(1),
    sequence = useRef(0);
  const dragged = useRef<number | undefined>(undefined);
  const { groups: states, active: activeGroup } = desk;
  const allTabs = states.flatMap((g) => g.tabs);
  const [full, limit] = useState(false);
  function focusGroup(group: string) {
    if (group !== activeGroup) setDesk((d) => choose(d, group));
  }
  const select = useCallback((id: number) => {
    setDesk((d) => {
      const g = d.groups.find((item) => item.tabs.some((t) => t.id === id));
      return g ? choose(d, g.id, id) : d;
    });
  }, []);
  const update = useCallback((id: number, patch: Partial<Omit<InspectorTab, 'id'>>) => {
    setDesk((d) => ({
      ...d,
      groups: d.groups.map((g) => ({
        ...g,
        tabs: g.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)),
      })),
    }));
  }, []);
  // Receipts, file references and titles always follow their original place,
  // including a tab moved to another group while an async call was in flight.
  const patch = useCallback(
    (
      id: number,
      value: Partial<
        Pick<
          Place,
          | 'source'
          | 'title'
          | 'quote'
          | 'refresh'
          | 'file'
          | 'workerSession'
          | 'memberId'
          | 'feedbackDirty'
          | 'bookmark'
          | 'scroll'
          | 'reviewPoint'
        >
      >,
    ) => {
      setDesk((d) => {
        let changed = false;
        const groups = d.groups.map((g) => ({
          ...g,
          tabs: g.tabs.map((t) => {
            const original = t.path.find((p) => p.id === id);
            if (
              !original ||
              Object.keys(value).every((k) => original[k as keyof Place] === value[k as keyof typeof value])
            )
              return t;
            changed = true;
            const reset =
              value.source && original.source?.run !== value.source.run && original.page === 'worker';
            return {
              ...t,
              path: t.path.map((p) =>
                p === original ? { ...p, ...(reset && { bookmark: undefined }), ...value } : p,
              ),
            };
          }),
        }));
        return changed ? { ...d, groups } : d;
      });
    },
    [],
  );
  const forget = useCallback((session: string) => {
    if (!session) return;
    setDesk((d) => ({
      ...d,
      groups: d.groups.map((g) => ({
        ...g,
        tabs: g.tabs.map((t) => ({
          ...t,
          path: t.path.map(
            (p): Place =>
              ((p.page === 'chat' || p.page === 'worker') && p.source?.session === session) ||
              (p.workerSession ?? p.restoredSession) === session
                ? { id: p.id, page: 'chat', cleared: true }
                : p,
          ),
        })),
      })),
    }));
  }, []);
  const restore = useCallback((layout: Layout) => {
    const result = decodeDesk(layout);
    serial.current = result.serial;
    sequence.current = result.sequence;
    setDesk(result.desk);
    return result.primary;
  }, []);
  function splitGroup(axis: Split['axis'], parent: string, before = false) {
    const tab = newTab(++serial.current);
    setDesk((d) => divide(d, parent, axis, tab, before));
  }
  function resizeSplit(id: string, ratio: number, automatic = false) {
    setDesk((d) => ({
      ...d,
      automatic: id === d.splits[0]?.id ? automatic : d.automatic,
      splits: d.splits.map((s) =>
        s.id === id ? { ...s, ratio: Math.max(15, Math.min(85, Math.round(ratio))) } : s,
      ),
    }));
  }
  function place(page: Destination, source?: Focus): Place {
    return {
      id: ++sequence.current,
      page,
      ...(source && { source }),
      ...((page === 'chat' || page === 'worker') && { drafts: new Map() }),
    };
  }
  function openTeam(session: string, run: string, members: { workerId: string; module: string }[]) {
    const wanted = members.map(({ workerId, module }, index) => {
      const source = { session, run, workerId };
      for (const tab of allTabs) {
        const at = tab.path.findIndex(
          (p) => sameWorker(p, source) || (index === 0 && sameWorker(p, { session, run })),
        );
        if (at < 0) continue;
        return {
          ...tab,
          at,
          path: tab.path.map((p, i) =>
            i === at
              ? { ...p, source, title: module, ...(p.source?.run !== run && { bookmark: undefined }) }
              : p,
          ),
        };
      }
      return { ...newTab(++serial.current), at: 0, path: [{ ...place('worker', source), title: module }] };
    });
    const result = tileWorkers(desk, wanted);
    if (result) setDesk(result);
    else limit(true);
  }
  function viewFor(group: Group) {
    const current = group.tabs.find((t) => t.id === group.selected);
    function amend(values: Partial<Omit<InspectorTab, 'id'>>, id = group.selected) {
      update(id, values);
    }
    function append(page?: Destination, source?: Focus, file?: Selection, editor?: number) {
      const tab = newTab(++serial.current);
      if (page) {
        tab.path = [
          { ...place(page, source), ...(file && { file }), ...(editor !== undefined && { editor }) },
        ];
        tab.at = 0;
      }
      const target = group.tabs.length < 32 ? group : states.find((g) => g.tabs.length < 32);
      if (!target) {
        if (states.length < 8) setDesk((d) => divide(d, group.id, 'horizontal', tab));
        else limit(true);
        return;
      }
      setDesk((d) =>
        choose(
          {
            ...d,
            groups: d.groups.map((g) =>
              g.id === target.id ? { ...g, tabs: [...g.tabs, tab], selected: tab.id } : g,
            ),
          },
          target.id,
        ),
      );
    }
    function visit(page: Destination, source?: Focus, separate = false) {
      if (source?.session && (page === 'chat' || page === 'worker')) {
        for (const tab of allTabs) {
          const at = tab.path.findIndex((p) => {
            if (page === 'chat')
              return (
                (p.page === 'chat' && p.source?.session === source.session) ||
                (p.page === 'worker' && p.workerSession === source.session && !source.run)
              );
            return sameWorker(p, source);
          });
          if (at < 0) continue;
          select(tab.id);
          const existing = tab.path[at];
          if (existing) patch(existing.id, { source });
          amend({ at }, tab.id);
          return;
        }
      }
      if (!current?.id || separate || current.path.slice(current.at + 1).some(unsaved))
        return append(page, source);
      const path = current.path.slice(0, current.at + 1);
      if (path.length >= 10) {
        if (path[0] && unsaved(path[0])) return append(page, source);
        path.shift();
      }
      amend({ path: [...path, place(page, source)], at: path.length });
    }
    function openView(page: View | 'agents' | 'approval' | 'results' | 'activity', source: Focus) {
      const found = allTabs.find((tab) => {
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
      const found = allTabs.find((tab) => {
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
    return {
      id: group.id,
      tabs: group.tabs,
      allTabs,
      current,
      select,
      append,
      update: amend,
      patch,
      visit,
      openFile,
      openView,
      openTeam,
      forget,
    };
  }
  const groups = states.map(viewFor);
  const active = groups.find((g) => g.id === activeGroup) ?? groups[0];
  const unzoom = useCallback(() => setDesk((d) => (d.zoom ? { ...d, zoom: '' } : d)), []);
  if (!active) throw Error('INVALID');
  // Main launches a new view in the last useful pane, keeping Main visible.
  const target = active.current?.id ? active : (groups.find((g) => g.current?.id) ?? active);
  return {
    ...target,
    desk,
    groups,
    activeGroup,
    dragged,
    focusGroup,
    splitGroup,
    resizeSplit,
    restore,
    full,
    clearLimit: () => limit(false),
    zoom: (id: string) => setDesk((d) => ({ ...d, active: id, zoom: d.zoom === id ? '' : id })),
    unzoom,
    close: (id: number) => setDesk((d) => removeTab(d, id)),
    closeGroup: (id: string, merge = false) => setDesk((d) => removeGroup(d, id, merge)),
    move: (id: number, to: string, before?: number) => {
      if (states.some((g) => g.id === to && g.tabs.length >= 32 && !g.tabs.some((t) => t.id === id)))
        return limit(true);
      setDesk((d) => moveTab(d, id, to, before));
    },
    edited: () => allTabs.some((t) => t.path.some(unsaved)),
  };
}
export type Tabs = ReturnType<typeof useInspectorTabs>;
export type GroupTabs = Tabs['groups'][number];
function PaneMenu({
  en,
  workspace: w,
  group,
  close,
}: {
  en: boolean;
  workspace: Tabs;
  group: GroupTabs;
  close: () => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const button = (icon: IconName, label: string, click: () => void, disabled = false) => (
    <button
      key={label}
      type="button"
      disabled={disabled}
      onClick={() => {
        setOpen(false);
        click();
      }}
    >
      <Icon name={icon} size={15} />
      {label}
    </button>
  );
  const id = group.id,
    zoomed = w.desk.zoom === id;
  const other = w.groups.find((g) => g.id === neighbor(w.desk, id));
  useLayoutEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    document.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      document.removeEventListener('keydown', esc, true);
    };
  }, [open]);
  return (
    <div className="pane-options" ref={root}>
      <button
        type="button"
        title={en ? 'Pane layout' : '分屏与布局'}
        aria-label={en ? 'Pane layout' : '分屏与布局'}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        ref={trigger}
      >
        <Icon name="split" size={16} />
      </button>
      {open && (
        <div className="pane-options-list">
          <div className="pane-directions">
            {button(
              'arrow',
              en ? 'Split left' : '向左拆分',
              () => w.splitGroup('vertical', id, true),
              w.groups.length >= 8,
            )}
            {button(
              'arrow',
              en ? 'Split right' : '向右拆分',
              () => w.splitGroup('vertical', id),
              w.groups.length >= 8,
            )}
            {button(
              'up',
              en ? 'Split up' : '向上拆分',
              () => w.splitGroup('horizontal', id, true),
              w.groups.length >= 8,
            )}
            {button(
              'down',
              en ? 'Split down' : '向下拆分',
              () => w.splitGroup('horizontal', id),
              w.groups.length >= 8,
            )}
          </div>
          {button(
            zoomed ? 'fold' : 'unfold',
            zoomed ? (en ? 'Restore panes' : '还原分屏') : en ? 'Maximize pane' : '放大面板',
            () => w.zoom(id),
            !other,
          )}
          {other &&
            button(
              'panel',
              en ? 'Merge with adjacent pane' : '合并到相邻面板',
              () => w.closeGroup(id, true),
              other.tabs.length + group.tabs.length > 32,
            )}
          {other && group.tabs.some((t) => !!t.id) && button('close', en ? 'Close pane' : '关闭面板', close)}
          {w.groups.map(
            (g, i) =>
              g.id !== id &&
              button(
                'arrow',
                (en ? 'Move to ' : '移到 ') + (i + 1) + ' · ' + (g.current ? tabLabel(g.current, en) : ''),
                () => group.current && w.move(group.current.id, g.id),
                g.tabs.length >= 32,
              ),
          )}
        </div>
      )}
    </div>
  );
}
export function InspectorHeader({
  en,
  group,
  workspace,
  hide,
  closeInspector,
}: {
  en: boolean;
  group: GroupTabs;
  workspace: Tabs;
  hide: () => void;
  closeInspector: RefObject<HTMLButtonElement | null> | undefined;
}) {
  const active = useRef<HTMLButtonElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const dragged = workspace.dragged;
  const [drop, mark] = useState<string>();
  const selected = group.current?.id;
  const selectedIndex = group.tabs.findIndex((t) => t.id === selected);
  const [closing, confirmClose] = useState<number>();
  function close(id: number) {
    confirmClose(undefined);
    if (id === -1) workspace.closeGroup(group.id);
    else workspace.close(id);
    if (
      workspace.groups
        .flatMap((g) => g.tabs)
        .every((t) => !t.id || (id === -1 ? group.tabs.includes(t) : t.id === id))
    )
      hide();
    else if (selected !== id) active.current?.focus({ preventScroll: true });
  }
  function closeGroup() {
    if (group.tabs.some((t) => t.path.some(unsaved))) confirmClose(-1);
    else close(-1);
  }
  function requestClose(tab: InspectorTab) {
    if (!tab.id) return;
    if (tab.path.some(unsaved)) confirmClose(tab.id);
    else close(tab.id);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: keep the active tab visible when adding or closing tabs.
  useLayoutEffect(() => {
    if (workspace.activeGroup === group.id) active.current?.focus({ preventScroll: true });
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
        onDragOver={(e) => {
          if (dragged.current !== undefined) e.preventDefault();
        }}
        onDrop={(e) => {
          if (dragged.current === undefined) return;
          e.preventDefault();
          workspace.move(dragged.current, group.id);
          dragged.current = undefined;
          mark(undefined);
        }}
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
        {group.tabs.map((tab, index) => {
          const current = selected === tab.id;
          const label = tabLabel(tab, en);
          const target = tab.path[tab.at];
          return (
            <div
              key={tab.id}
              className="inspector-tab"
              data-drop={drop === group.id + ':' + tab.id || undefined}
            >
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
                  event.dataTransfer.setData('application/x-omni-inspector-tab', 'move');
                }}
                onDragOver={(e) => {
                  if (dragged.current === undefined) return;
                  e.preventDefault();
                  mark(group.id + ':' + tab.id);
                }}
                onDragLeave={() => mark(undefined)}
                onDragEnd={() => {
                  dragged.current = undefined;
                  mark(undefined);
                }}
                onDrop={(e) => {
                  if (dragged.current === undefined) return;
                  e.preventDefault();
                  e.stopPropagation();
                  // A drop occupies the target's original position. Removing
                  // a tab to its left shifts the target one slot earlier.
                  const from = group.tabs.findIndex((t) => t.id === dragged.current);
                  const before = from >= 0 && from < index ? group.tabs[index + 1]?.id : tab.id;
                  workspace.move(dragged.current, group.id, before);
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
              {!!tab.id && (
                <button
                  type="button"
                  className="inspector-close-tab"
                  aria-label={(en ? 'Close tab ' : '关闭标签页 ') + label}
                  title={en ? 'Close tab' : '关闭标签页'}
                  onClick={() => requestClose(tab)}
                >
                  <Icon name="close" size={13} />
                </button>
              )}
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
      <PaneMenu workspace={workspace} en={en} group={group} close={closeGroup} />
      {workspace.desk.zoom === group.id && (
        <button type="button" aria-label={en ? 'Restore panes' : '还原分屏'} onClick={workspace.unzoom}>
          <Icon name="fold" size={16} />
        </button>
      )}
      {selected !== 0 && (
        <button
          type="button"
          ref={closeInspector}
          aria-label="Close"
          title={en ? 'Hide side panel' : '收起侧栏'}
          onClick={hide}
        >
          <Icon name="arrow" size={15} />
        </button>
      )}
      {closing !== undefined && (
        <Modal
          title={
            closing === -1
              ? en
                ? 'Close this pane?'
                : '关闭此面板？'
              : en
                ? 'Close this tab?'
                : '关闭此标签页？'
          }
          close={() => confirmClose(undefined)}
        >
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
