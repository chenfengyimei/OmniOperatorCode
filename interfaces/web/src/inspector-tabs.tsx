import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import type { Project, Snapshot } from './channel.js';
import type { View } from './navigation.js';
import { Icon } from './ui.js';

type ShortcutTab = { id: number; name: string; query: string; shortcuts: string[] };
function newTab(id: number): ShortcutTab {
  return { id, name: '', query: '', shortcuts: ['diff', 'folder', 'pulse', 'chat'] };
}
function tabLabel(tab: ShortcutTab, en: boolean) {
  return (
    tab.name.trim() || (tab.id === 1 ? (en ? 'Shortcuts' : '快捷入口') : (en ? 'Tab ' : '标签页 ') + tab.id)
  );
}

// The project view is keyed by project, trust revision and host generation.
// Search text and custom titles stay in that view, outside history and storage.
export function useInspectorTabs() {
  const [tabs, setTabs] = useState(() => [newTab(1)]);
  const [selected, select] = useState(1);
  const serial = useRef(1);
  const current = tabs.find((tab) => tab.id === selected);
  function append() {
    const tab = newTab(++serial.current);
    setTabs((tabs) => [...tabs, tab]);
    select(tab.id);
  }
  function close(id: number) {
    const index = tabs.findIndex((tab) => tab.id === id);
    const rest = tabs.filter((tab) => tab.id !== id);
    setTabs(rest);
    if (id === selected) select(rest[index]?.id ?? rest.at(-1)?.id ?? 0);
  }
  function update(patch: Partial<Omit<ShortcutTab, 'id'>>) {
    setTabs((tabs) => tabs.map((tab) => (tab.id === selected ? { ...tab, ...patch } : tab)));
  }
  return { tabs, current, select, append, close, update };
}

type Tabs = ReturnType<typeof useInspectorTabs>;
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
  const selected = panel ?? group.current?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: keep the active tab visible when adding or closing tabs.
  useLayoutEffect(() => {
    active.current?.focus({ preventScroll: true });
    const item = active.current?.closest('.inspector-tab') ?? active.current;
    item?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected]);
  return (
    <header className="tabs">
      <div className="inspector-tab-list">
        {(['changes', 'tasks', 'evidence'] as const).map((k) => (
          <button
            type="button"
            key={k}
            aria-pressed={panel === k}
            ref={panel === k ? active : undefined}
            className={panel === k ? 'active' : ''}
            onClick={() => showPanel(k)}
          >
            {en
              ? { changes: 'Changes', tasks: 'Tasks', evidence: 'Evidence' }[k]
              : { changes: '差异', tasks: '任务', evidence: '证据' }[k]}
          </button>
        ))}
        {group.tabs.map((tab) => {
          const current = selected === tab.id;
          const label = tabLabel(tab, en);
          return (
            <div key={tab.id} className="inspector-tab">
              <button
                type="button"
                ref={current ? active : undefined}
                aria-pressed={current}
                title={label}
                className={current ? 'active' : ''}
                onClick={() => {
                  group.select(tab.id);
                  showTab();
                }}
              >
                <span>{label}</span>
              </button>
              {current && (
                <button
                  type="button"
                  className="inspector-close-tab"
                  aria-label={(en ? 'Close tab ' : '关闭标签页 ') + label}
                  onClick={() => {
                    group.close(tab.id);
                    if (group.tabs.length === 1) showPanel('changes');
                  }}
                >
                  <Icon name="close" size={13} />
                </button>
              )}
            </div>
          );
        })}
      </div>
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
    </header>
  );
}

export function InspectorStart({
  tab,
  update,
  en,
  project,
  items,
  openChanges,
  openFiles,
  openActivity,
  openChat,
  openBoard,
  openHealth,
  openSettings,
  openTasks,
}: {
  tab: ShortcutTab;
  update: Tabs['update'];
  en: boolean;
  project: Project;
  items: Snapshot['items'];
  openChanges: () => void;
  openFiles: () => void;
  openActivity: () => void;
  openChat: (id?: string) => void;
  openBoard: () => void;
  openHealth: () => void;
  openSettings: () => void;
  openTasks: () => void;
}) {
  const [editing, edit] = useState(false);
  const needle = tab.query.trim().toLowerCase();
  const matches = items.filter((item) => !needle || item.title.toLowerCase().includes(needle)).slice(0, 6);
  const quick = [
    {
      label: en ? 'Changes' : '变更',
      hint: en ? 'Review the latest candidate' : '查看最近候选版本',
      icon: 'diff' as const,
      run: openChanges,
    },
    {
      label: en ? 'Files' : '文件',
      hint: en ? 'Browse the project source' : '浏览项目源码',
      icon: 'folder' as const,
      run: openFiles,
    },
    {
      label: en ? 'Activity' : '活动流',
      hint: en ? 'Follow work as it happens' : '跟进执行与回执',
      icon: 'pulse' as const,
      run: openActivity,
    },
    {
      label: en ? 'Chat' : '会话',
      hint: en ? 'Start a focused thread' : '开始一个专注会话',
      icon: 'chat' as const,
      run: openChat,
    },
    {
      label: en ? 'Models' : '模型与供应商',
      hint: en ? 'Manage connections' : '管理项目连接',
      icon: 'key' as const,
      run: openSettings,
    },
    {
      label: en ? 'Tasks' : '任务',
      hint: en ? 'Inspect the task tree' : '查看任务与分工',
      icon: 'task' as const,
      run: openTasks,
    },
  ];
  const visible = quick.filter((item) =>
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
            if (visible[0]) visible[0].run();
            else if (matches[0]) openChat(matches[0].id);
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
            <h3>{en ? 'Open' : '打开'}</h3>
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
          {!needle && (
            <button type="button" className="inspector-recommendation" onClick={openBoard}>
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
              onClick={() => openChat(item.id)}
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
              onClick={openHealth}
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
