import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { Focus } from './board/data.js';
import type { Project, Reference, Snapshot } from './channel.js';
import type { ComposerDraft } from './conversation.js';
import type { Page, View } from './navigation.js';
import { Icon, type IconName, Modal } from './ui.js';

export type Destination = Page | 'details' | 'environment' | 'projects';
export type Place = {
  id: number;
  page: Destination;
  source?: Focus;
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
  shortcuts: string[];
  path: Place[];
  at: number;
};
function newTab(id: number): InspectorTab {
  return { id, name: '', query: '', shortcuts: ['diff', 'folder', 'pulse', 'chat'], path: [], at: -1 };
}

const labels: Record<Destination, [IconName, string, string]> = {
  files: ['folder', '文件', 'Files'],
  activity: ['pulse', '活动流', 'Activity'],
  board: ['board', '工作台总览', 'Overview'],
  settings: ['key', '模型与供应商', 'Models & providers'],
  chat: ['chat', '新对话', 'New chat'],
  health: ['shield', '本地连接', 'Local connection'],
  organization: ['task', '项目任务', 'Project tasks'],
  tree: ['graph', '任务树', 'Tasks'],
  results: ['diff', '变更', 'Changes'],
  details: ['box', '运行详情', 'Run details'],
  approval: ['bell', '待我处理', 'Inbox'],
  recovery: ['history', '核查与恢复', 'Recovery'],
  intervention: ['branch', '动态介入', 'Intervention'],
  collaboration: ['arcs', '协作', 'Collaboration'],
  agents: ['person', '执行成员', 'Agents'],
  team: ['arcs', '团队观察', 'Team'],
  execution: ['graph', '执行图', 'Flows'],
  environment: ['server', '构建环境', 'Build environment'],
  projects: ['folder', '项目与工作目录', 'Projects & folders'],
};
export function placeLabel(place: Place, en: boolean) {
  if (place.cleared) return en ? 'Unavailable' : '会话不可用';
  if (place.title) return place.title;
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
  function place(page: Destination, source?: Focus): Place {
    return {
      id: ++sequence.current,
      page,
      ...(source && { source }),
      ...(page === 'chat' && { drafts: new Map() }),
    };
  }
  function append(page?: Destination, source?: Focus) {
    const tab = newTab(++serial.current);
    if (page) {
      tab.path.push(place(page, source));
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
  function update(patch: Partial<Omit<InspectorTab, 'id'>>) {
    setTabs((tabs) => tabs.map((tab) => (tab.id === selected ? { ...tab, ...patch } : tab)));
  }
  // A late title or first-message receipt belongs only to the original pane.
  const patch = useCallback(
    (id: number, value: Partial<Pick<Place, 'source' | 'title' | 'quote' | 'refresh'>>) => {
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
        const matches = (p: Place) => p.page === 'chat' && p.source?.session === session;
        if (!tab.path.some(matches)) return tab;
        return {
          ...tab,
          path: tab.path.map((p): Place => (matches(p) ? { id: p.id, page: 'chat', cleared: true } : p)),
        };
      }),
    );
  }, []);
  function visit(page: Destination, source?: Focus, separate = false) {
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
  return {
    tabs,
    current,
    select,
    append,
    close,
    update,
    patch,
    visit,
    forget,
    edited: () => tabs.some((tab) => tab.path.some(unsaved)),
  };
}

export type Tabs = ReturnType<typeof useInspectorTabs>;
export function InspectorHeader({
  en,
  panel,
  group,
  showTab,
  showPanel,
  closeInspector,
}: {
  en: boolean;
  panel: View | undefined;
  group: Tabs;
  showTab: () => void;
  showPanel: (view: View | undefined) => void;
  closeInspector: RefObject<HTMLButtonElement | null>;
}) {
  const active = useRef<HTMLButtonElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const selected = panel ?? group.current?.id;
  const [closing, confirmClose] = useState<number>();
  function close(id: number) {
    confirmClose(undefined);
    group.close(id);
    if (group.tabs.length === 1) showPanel('changes');
  }
  const fixedLabels = en
    ? { changes: 'Changes', tasks: 'Tasks', evidence: 'Evidence' }
    : { changes: '差异', tasks: '任务', evidence: '证据' };
  const fixed = ['changes', 'tasks', 'evidence'] as const;
  function activate(id: number) {
    group.select(id);
    showTab();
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
  }, [selected]);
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
        {fixed.map((k) => (
          <button
            type="button"
            key={k}
            aria-pressed={panel === k}
            ref={panel === k ? active : undefined}
            className={panel === k ? 'active' : ''}
            onClick={() => showPanel(k)}
          >
            {fixedLabels[k]}
          </button>
        ))}
        {group.tabs.map((tab) => {
          const current = selected === tab.id;
          const label = tabLabel(tab, en);
          const target = tab.path[tab.at];
          return (
            <div key={tab.id} className="inspector-tab">
              <button
                type="button"
                ref={current ? active : undefined}
                aria-pressed={current}
                title={label}
                className={current ? 'active' : ''}
                onClick={() => activate(tab.id)}
              >
                {target && <Icon name={labels[target.page][0]} size={13} />}
                <span>{label}</span>
              </button>
              {current && (
                <button
                  type="button"
                  className="inspector-close-tab"
                  aria-label={(en ? 'Close tab ' : '关闭标签页 ') + label}
                  onClick={() => {
                    if (tab.path.some(unsaved)) confirmClose(tab.id);
                    else close(tab.id);
                  }}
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
            onChange={(event) => {
              const value = event.target.value;
              const view = fixed.find((k) => k === value);
              if (view) showPanel(view);
              else activate(Number(value));
            }}
          >
            {fixed.map((k) => (
              <option key={k} value={k}>
                {fixedLabels[k]}
              </option>
            ))}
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
        onClick={() => {
          group.append();
          showTab();
        }}
      >
        <Icon name="add" size={16} />
      </button>
      <button type="button" ref={closeInspector} aria-label="Close" onClick={() => showPanel(undefined)}>
        <Icon name="close" />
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
  board,
}: {
  tab: InspectorTab;
  update: Tabs['update'];
  en: boolean;
  project: Project;
  items: Snapshot['items'];
  visit: Tabs['visit'];
  board: boolean;
}) {
  const [editing, edit] = useState(false);
  const needle = tab.query.trim().toLowerCase();
  const matches = items
    .filter((item) => item.state !== 'cleared' && (!needle || item.title.toLowerCase().includes(needle)))
    .slice(0, 6);
  const quick = [
    {
      label: en ? 'Changes' : '变更',
      hint: en ? 'Review the latest candidate' : '查看最近候选版本',
      icon: 'diff' as const,
      run: () => visit('results'),
    },
    {
      label: en ? 'Files' : '文件',
      hint: en ? 'Browse the project source' : '浏览项目源码',
      icon: 'folder' as const,
      run: () => visit('files'),
    },
    {
      label: en ? 'Activity' : '活动流',
      hint: en ? 'Follow work as it happens' : '跟进执行与回执',
      icon: 'pulse' as const,
      run: () => visit('activity'),
    },
    {
      label: en ? 'Chat' : '会话',
      hint: en ? 'Start a chat on the right' : '在右侧新建对话',
      icon: 'chat' as const,
      run: () => visit('chat'),
    },
    {
      label: en ? 'Models' : '模型与供应商',
      hint: en ? 'Manage connections' : '管理全局连接',
      icon: 'key' as const,
      run: () => visit('settings'),
    },
    {
      label: en ? 'Tasks' : '任务',
      hint: en ? 'Inspect the task tree' : '查看任务与分工',
      icon: 'task' as const,
      run: () => visit('organization'),
    },
  ];
  const visible = quick
    .filter((item) => board || item.icon !== 'pulse')
    .filter((item) =>
      needle
        ? (item.label + ' ' + item.hint).toLowerCase().includes(needle)
        : tab.shortcuts.includes(item.icon),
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
            {quick.map(({ icon, label }) => {
              const active = tab.shortcuts.includes(icon);
              return (
                <button
                  type="button"
                  aria-pressed={active}
                  key={icon}
                  onClick={() =>
                    update({
                      shortcuts: active
                        ? tab.shortcuts.filter((key) => key !== icon)
                        : [...tab.shortcuts, icon],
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
          {!needle && board && (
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
                <b>{item.title}</b>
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
