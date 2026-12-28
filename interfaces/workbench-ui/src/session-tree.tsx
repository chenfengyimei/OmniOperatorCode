import { type ComponentProps, Fragment, useState } from 'react';
import type { Conversation, Tools } from './channel.js';
import { useHost } from './host.js';
import { conversationName } from './request-text.js';
import type { SessionRow, useSessionDirectory, WorkerRow } from './session-directory.js';
import { type SessionFilter, sessionActivity } from './session-activity.js';
import { useSessionDrag } from './session-drag.js';
import { RailMenu, SessionOptions } from './sidebar.js';
import { Icon, Modal } from './ui.js';
import { activityStatusLabel, type ActivityStatus } from '@omnioperator/workbench-client';

type Directory = ReturnType<typeof useSessionDirectory>;
type Props = {
  directory: Directory;
  tools: Tools;
  options: Pick<
    ComponentProps<typeof SessionOptions>,
    'commands' | 'branch' | 'sessionOptions' | 'followChat'
  >;
  active: string;
  covered: boolean;
  fallback: Conversation[];
  older: boolean;
  signals: Map<string, string>;
  recent: Parameters<typeof sessionActivity>[2];
  open: (id: string) => void;
  currentWorker: (worker: WorkerRow) => boolean;
  openWorker: (worker: WorkerRow) => void;
  busy: (id: string) => boolean;
};

export function SessionTree({
  directory,
  tools,
  options,
  active,
  covered,
  fallback,
  older,
  signals,
  recent,
  open,
  currentWorker,
  openWorker,
  busy,
}: Props) {
  const { writeText } = useHost();
  const en = tools.lang;
  const { rows, edit, receipt } = directory;
  const [merge, setMerge] = useState<{ row: SessionRow; other: string; title: string }>();
  const [move, setMove] = useState<WorkerRow>();
  const [recycled, showRecycled] = useState(false);
  const [filter, setFilter] = useState<SessionFilter>('all');
  const sessions = rows?.sessions.filter((row) => row.state === 'open') ?? [];
  const supers = sessions.filter((row) => row.family === 'super');
  const workers = rows?.workers.filter((row) => !row.recycled) ?? [];
  const hidden = rows?.workers.filter((row) => row.recycled) ?? [];
  const available = !covered && tools.allow('chat') && !receipt.busy;
  const drag = useSessionDrag(sessions, workers, edit, !available || older);
  const {
    group,
    counts,
    visibleList,
    byId,
    attention,
    workerSignal,
    status: sessionStatus,
    workerStatus,
  } = sessionActivity(rows, fallback, recent, signals, older, filter);
  const title = (row: Conversation) => conversationName(row, en);
  const selected = merge && supers.find((row) => row.id === merge.other);
  const unnamed = en ? 'Ungrouped' : '未分组';
  const filterLabels: Record<SessionFilter, string> = {
    all: en ? 'All' : '全部',
    attention: en ? 'Needs you' : '需处理',
    running: en ? 'Running' : '执行中',
  };
  const workerTitle = (row: WorkerRow) =>
    row.role === 'reviewer' ? (en ? 'Reviewer' : '评审 Worker') : row.title;
  function workerRow(w: WorkerRow) {
    const id = w.workerId ?? w.run;
    const name = workerTitle(w);
    const short = w.lifetime === 'short';
    const signal = workerSignal(w);
    const activity = workerStatus.get(w.id) ?? ({ state: 'idle', source: 'worker' } as ActivityStatus);
    const status = activityStatusLabel(activity, en);
    // Keep the rail quiet after a completed turn. The full Done state remains
    // available to the board and details views, while the sidebar highlights
    // only active, failed or user-actionable work.
    const showStatus = ['working', 'needs-user', 'failed'].includes(activity.state);
    return (
      <div key={w.id} className="session-row worker-row" data-tree-id={w.id} data-drop={drag.marker(w.id)}>
        <button
          type="button"
          className="nav"
          {...(!w.recycled && drag.handlers({ kind: 'worker', row: w }))}
          aria-pressed={currentWorker(w)}
          aria-description={status}
          title={
            name + ' · ' + id + ' · ' + (short ? (en ? 'Short-term' : '短期') : en ? 'Long-term' : '长期')
          }
          onClick={() => openWorker(w)}
        >
          <Icon name="branch" size={13} />
          <span>{name}</span>
          {short && <Icon name="history" size={12} />}
          <code>{id.slice(0, 8)}</code>
          {showStatus && (
            <span
              className="session-signal"
              data-state={
                activity.state === 'needs-user'
                  ? 'approval'
                  : activity.state === 'working'
                    ? 'running'
                    : activity.state
              }
              data-activity-state={activity.state}
              title={signal ?? activity.reason ?? status}
            >
              <Icon
                name={
                  activity.state === 'needs-user'
                    ? 'bell'
                    : activity.state === 'working'
                      ? 'pulse'
                      : activity.state === 'done'
                        ? 'check'
                        : 'history'
                }
                size={13}
              />
            </span>
          )}
        </button>
        {!covered && (
          <RailMenu
            en={en}
            label={(en ? 'Worker actions · ' : 'Worker 操作 · ') + name}
            items={[
              {
                icon: 'copy',
                name: en ? 'Copy Worker ID' : '复制 Worker ID',
                run: () => void writeText(id).catch(tools.error),
              },
              {
                icon: 'chat',
                name: en ? 'View original assignment' : '查看派工来源',
                run: () => open(w.session),
              },
              ...(!w.recycled
                ? [
                    {
                      icon: 'folder' as const,
                      name: en ? 'Move to group…' : '移动到分组…',
                      disabled: !available,
                      run: () => setMove(w),
                    },
                  ]
                : []),
              ...(w.workerId
                ? [
                    {
                      icon: 'history' as const,
                      name: short
                        ? en
                          ? 'Keep long-term'
                          : '设为长期 Worker'
                        : en
                          ? 'Make short-term'
                          : '设为短期 Worker',
                      disabled: !available,
                      run: () => edit({ kind: 'lifetime', worker: w.id, lifetime: short ? 'long' : 'short' }),
                    },
                  ]
                : []),
              {
                icon: w.recycled ? 'restore' : 'trash',
                name: w.recycled
                  ? en
                    ? 'Restore Worker'
                    : '恢复 Worker'
                  : en
                    ? 'Recycle Worker'
                    : '回收 Worker',
                disabled: !available,
                run: () => edit({ kind: 'recycle', worker: w.id, recycled: !w.recycled }),
              },
            ]}
          />
        )}
      </div>
    );
  }
  return (
    <>
      {directory.failed && (
        <p className="muted" role="status">
          {en
            ? 'Worker list unavailable. Check the local service version.'
            : 'Worker 目录暂不可用，请检查本机服务版本。'}
        </p>
      )}
      {receipt.unconfirmed && (
        <button type="button" disabled={receipt.checking} onClick={() => void receipt.inspectOriginal()}>
          {en ? 'Check last change' : '核查上次变更'}
        </button>
      )}
      {!older && rows && (
        <div className="session-filters" role="tablist" aria-label={en ? 'Conversation filters' : '会话筛选'}>
          {(Object.keys(filterLabels) as SessionFilter[]).map((value) => (
            <button
              type="button"
              role="tab"
              key={value}
              aria-selected={filter === value}
              onClick={() => setFilter(value)}
              title={
                value === 'attention'
                  ? en
                    ? 'Show sessions that need a decision or intervention'
                    : '只显示需要你决定或介入的会话'
                  : value === 'running'
                    ? en
                      ? 'Show sessions with active work'
                      : '只显示正在执行任务的会话'
                    : en
                      ? 'Show all open sessions'
                      : '显示全部打开的会话'
              }
            >
              {filterLabels[value]}
              {counts[value] > 0 && <span>{counts[value]}</span>}
            </button>
          ))}
        </div>
      )}
      {visibleList.map((s) => {
        const row = byId.get(s.id);
        const children = older ? undefined : group.get(s.id);
        const activity = sessionStatus.get(s.id) ?? ({ state: 'idle', source: 'main' } as ActivityStatus);
        const status = activityStatusLabel(activity, en);
        const signal =
          signals.get(s.id) ??
          (attention.has(s.id) ? (en ? 'Worker needs attention' : 'Worker 需要处理') : undefined);
        const showStatus = ['working', 'needs-user', 'failed'].includes(activity.state);
        const other = row?.family === 'super' && !older ? supers.find((o) => o.id !== row.id) : undefined;
        const toggle =
          (row?.collapsed
            ? en
              ? 'Expand Workers'
              : '展开 Worker'
            : en
              ? 'Collapse Workers'
              : '收起 Worker') +
          ' · ' +
          title(s);
        return (
          <Fragment key={s.id}>
            <div
              className="session-row"
              data-tree-id={s.id}
              data-drop={drag.marker(s.id)}
              data-pinned={s.pinned || undefined}
            >
              <button
                type="button"
                data-session={s.id}
                title={title(s)}
                {...(row && !older && drag.handlers({ kind: 'session', row }))}
                aria-description={
                  [s.pinned && (en ? 'Pinned' : '已置顶'), status].filter(Boolean).join(' · ') || undefined
                }
                aria-current={active === s.id ? 'page' : undefined}
                className={'nav ' + (active === s.id ? 'active' : '')}
                onClick={() => open(s.id)}
              >
                <span>{title(s)}</span>
                {s.pinned ? (
                  <Icon name="pin" size={14} />
                ) : row?.merged ? (
                  <Icon name="graph" size={14} />
                ) : (
                  s.parent && <Icon name="branch" size={14} />
                )}
                {showStatus && (
                  <span
                    className="session-signal"
                    data-state={
                      activity.state === 'needs-user'
                        ? 'approval'
                        : activity.state === 'working'
                          ? 'running'
                          : activity.state
                    }
                    data-activity-state={activity.state}
                    title={signal ?? activity.reason ?? status}
                  >
                    <Icon
                      name={
                        activity.state === 'needs-user'
                          ? 'bell'
                          : activity.state === 'working'
                            ? 'pulse'
                            : activity.state === 'done'
                              ? 'check'
                              : 'history'
                      }
                      size={14}
                    />
                  </span>
                )}
              </button>
              {!covered && (
                <SessionOptions
                  {...options}
                  row={s}
                  tools={tools}
                  current={active === s.id}
                  blocked={busy(s.id)}
                  {...(row &&
                    other && {
                      merge: () => setMerge({ row, other: other.id, title: '' }),
                      mergeDisabled: !available,
                    })}
                />
              )}
              {row && !!children?.length && (
                <button
                  type="button"
                  className="tree-fold"
                  aria-expanded={!row.collapsed}
                  aria-label={toggle}
                  title={toggle + ' (' + children.length + ')'}
                  disabled={!available}
                  onClick={() => edit({ kind: 'collapse', session: s.id, collapsed: !row.collapsed })}
                >
                  <Icon name="down" size={14} />
                </button>
              )}
            </div>
            {row && !row.collapsed && !!children?.length && (
              <section className="worker-group" aria-label={title(row) + ' · Worker'}>
                {children.map(workerRow)}
              </section>
            )}
          </Fragment>
        );
      })}
      {!older && (group.has(null) || drag.dragging === 'worker') && (
        <section>
          <div className="worker-section" data-tree-id="loose" data-drop={drag.marker('loose')}>
            {unnamed}
          </div>
          <section className="worker-group" aria-label={unnamed}>
            {group.get(null)?.map(workerRow)}
          </section>
        </section>
      )}
      {!older && filter === 'all' && hidden.length > 0 && (
        <section>
          <button
            className="worker-section"
            type="button"
            aria-expanded={recycled}
            onClick={() => showRecycled(!recycled)}
          >
            <Icon name="history" size={14} />
            {en ? 'Recycled Workers' : '已回收 Worker'} · {hidden.length}
            <Icon name="down" size={14} />
          </button>
          {recycled && <div className="worker-group">{hidden.map(workerRow)}</div>}
        </section>
      )}
      {!visibleList.length && !group.has(null) && (older || filter !== 'all' || !hidden.length) && (
        <p className="muted">
          {filter === 'attention'
            ? en
              ? 'No sessions need your attention'
              : '暂无需要你处理的会话'
            : filter === 'running'
              ? en
                ? 'No sessions are running'
                : '暂无正在执行的会话'
              : en
                ? 'No conversations yet'
                : '暂无会话'}
        </p>
      )}
      {move && (
        <Modal title={en ? 'Move Worker' : '移动 Worker'} close={() => setMove(undefined)}>
          <p>{en ? 'Only the sidebar group changes.' : '只调整侧栏分组，原派工和会话记录保持不变。'}</p>
          <div className="tree-picker">
            {[...supers, null].map((row) => (
              <button
                type="button"
                key={row?.id ?? 'loose'}
                disabled={!available || (row?.id ?? null) === move.group}
                onClick={() => {
                  setMove(undefined);
                  edit({ kind: 'group', worker: move.id, group: row?.id ?? null, before: null });
                }}
              >
                <Icon name="folder" />
                {row ? title(row) : unnamed}
              </button>
            ))}
          </div>
        </Modal>
      )}
      {merge && (
        <Modal title={en ? 'Merge Super conversations' : '合并 Super 会话'} close={() => setMerge(undefined)}>
          <form
            className="merge-conversations"
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault();
              if (!selected || !available || busy(selected.id) || busy(merge.row.id)) return;
              const name =
                merge.title.trim() ||
                Array.from(title(merge.row) + ' + ' + title(selected))
                  .slice(0, 120)
                  .join('');
              setMerge(undefined);
              void options.followChat(directory.merge(merge.row, selected, name));
            }}
          >
            <b>{title(merge.row)}</b>
            <label>
              {en ? 'Merge with' : '选择另一个 Super 会话'}
              <select
                autoComplete="off"
                value={merge.other}
                onChange={(e) => setMerge({ ...merge, other: e.target.value })}
              >
                {supers
                  .filter((row) => row.id !== merge.row.id)
                  .map((row) => (
                    <option key={row.id} value={row.id}>
                      {title(row)}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              {en ? 'New Super name' : '新 Super 会话名称'}
              <input
                autoComplete="off"
                maxLength={120}
                value={merge.title}
                placeholder={selected ? title(merge.row) + ' + ' + title(selected) : ''}
                onChange={(e) => setMerge({ ...merge, title: e.target.value })}
              />
            </label>
            <p>
              {en
                ? 'Messages will appear in time order. Originals and drafts stay in the archive. Worker assignments and permissions are unchanged.'
                : '消息按时间合并。原会话及草稿保存在归档中，可随时恢复。Worker 的派工和权限保持不变。'}
            </p>
            <div className="wrap">
              <button type="button" onClick={() => setMerge(undefined)}>
                {en ? 'Cancel' : '取消'}
              </button>
              <button
                type="submit"
                className="primary"
                disabled={!available || !selected || busy(selected.id) || busy(merge.row.id)}
              >
                {en ? 'Merge into new Super' : '合并为新会话'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
