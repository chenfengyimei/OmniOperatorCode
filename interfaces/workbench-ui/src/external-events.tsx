import type { ExternalRegistry, ExternalReceipt, SessionDirectory } from '@omnioperator/wb-contracts';
import { Activity, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { NotSent, type Project, type Request } from './channel.js';
import { useHost } from './host.js';
import { bindWrite, recoverIntent } from './intent.js';
import { type Source, type Write, channelName, SourceEditor } from './external-source-editor.js';
import {
  CategoryTabs,
  CategoryMark,
  categoryOf,
  type Category,
  SearchInput,
  status,
} from './external-filters.js';
import { eventDirectory } from './external-directory.js';
import { ExternalPicker } from './external-picker.js';
import { EventInbox } from './external-inbox.js';
import { Confirm, describe, Icon } from './ui.js';

type Props = {
  event: string | undefined;
  clearEvent: () => void;
  expanded: boolean;
  communityEvents: boolean;
  taskActions: boolean;
  request: Request;
  project: Project;
  generation: number;
  epoch: number;
  en: boolean;
  session: string;
  refresh: () => void;
  directory: SessionDirectory | undefined;
  cursor: number;
  openChat: (id: string, worker?: string, run?: string) => void;
};
export function ExternalEvents({
  event,
  clearEvent,
  expanded,
  communityEvents,
  taskActions,
  request,
  project,
  generation,
  epoch,
  en,
  session,
  refresh,
  directory,
  cursor,
  openChat,
}: Props) {
  const { writeText } = useHost();
  const [registry, setRegistry] = useState<ExternalRegistry>();
  const [sourceLimit, showSources] = useState(16);
  const [opened, expand] = useState('');
  const [focus, setFocus] = useState('');
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [editing, edit] = useState<Source | null>();
  const [tab, setTab] = useState<'sources' | 'inbox'>(event === undefined ? 'sources' : 'inbox');
  const [inboxKey, resetInbox] = useState(0);
  const [sort, order] = useState('default');
  const root = useRef<HTMLDivElement>(null);
  const positions = useRef({ sources: 0, inbox: 0 });
  function select(next: typeof tab, reset = false) {
    const body = root.current?.closest<HTMLElement>('.body');
    positions.current[tab] = body?.scrollTop ?? 0;
    if (reset || next === tab) positions.current[next] = 0;
    if (next === tab) body?.scrollTo(0, 0);
    setTab(next);
  }
  useLayoutEffect(() => {
    root.current?.closest<HTMLElement>('.body')?.scrollTo(0, positions.current[tab]);
  }, [tab]);
  const [sourceQuery, searchSources] = useState('');
  const [sourceCategory, filterSourceCategory] = useState<'all' | Category>('all');
  const [sourceState, filterSourceState] = useState('all');
  const [pending, setPending] = useState(false);
  const [copied, copy] = useState('');
  const [revision, reload] = useState(0);
  const [selected, choose] = useState<Record<string, string>>({});
  const busy = useRef(false);
  const [unknown, hold] = useState<{
    creating: boolean;
    recipient?: { session: string; worker?: string };
    action: string;
    key: string;
    binding: ReturnType<typeof bindWrite>;
  }>();
  const { id, trust } = project;
  const update = () => {
    reload((n) => n + 1);
    refresh();
  };
  // The project cursor and refresh counter invalidate reads, never writes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh on host notifications and explicit reload
  useEffect(() => {
    const ctrl = new AbortController();
    void request<ExternalRegistry>({ action: 'externalSources' }, ctrl.signal)
      .then((r) => {
        if (ctrl.signal.aborted) return;
        if (r.project !== id || r.trust !== trust || r.generation !== generation) throw Error('CONFLICT');
        setRegistry(r);
        setReadError('');
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setReadError(describe(e, en));
      });
    return () => ctrl.abort();
  }, [request, id, trust, generation, epoch, revision, cursor, en]);
  function revealSource(saved: string) {
    expand(saved);
    filterSourceCategory('all');
    filterSourceState('all');
    searchSources((registry?.sources.length ?? 0) >= 16 ? saved : '');
    showSources(16);
    select('sources', true);
  }
  async function recover(item: NonNullable<typeof unknown>) {
    const receipt = await recoverIntent(request, item, item.binding).catch(() => undefined);
    if (receipt?.state === 'accepted') {
      hold(undefined);
      setError('');
      if (item.recipient) openChat(item.recipient.session, item.recipient.worker, receipt.reference);
      if (item.creating && receipt.reference) revealSource(receipt.reference);
      update();
      return true;
    }
    if (receipt?.state === 'declined') {
      hold(undefined);
      setError(describe(Error(receipt.reason), en));
      return false;
    }
    hold(item);
    setError(en ? 'Waiting for the original receipt.' : '正在等待原操作回执。');
    return false;
  }
  async function write(command: Write) {
    if (busy.current || unknown) return false;
    busy.current = true;
    setPending(true);
    setError('');
    const receipt = {
      creating: command.action === 'externalSourceSave' && !command.id,
      key: command.key,
      action: command.action,
      binding: bindWrite(project, command),
      ...(command.action === 'externalTask' && {
        recipient: { session: command.session, ...(command.worker && { worker: command.worker }) },
      }),
    };
    try {
      const result = await request<ExternalReceipt>(command);
      if (!result.id || !result.revision) throw Error('REVIEW');
      if (receipt.recipient) openChat(receipt.recipient.session, receipt.recipient.worker, result.id);
      if (receipt.creating) revealSource(result.id);
      update();
      return true;
    } catch (e) {
      if (e instanceof NotSent) {
        setError(describe(e, en));
        return false;
      }
      return await recover(receipt);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  const blocked = pending || !!unknown;
  const sources = useMemo(() => registry?.sources ?? [], [registry]);
  const { targets, title, subscribers, reportFeeds, filter } = useMemo(
    () => eventDirectory(sources, registry, directory, en),
    [sources, registry, directory, en],
  );
  const { visibleSources, counts, overview } = useMemo(
    () => filter(sourceQuery, sourceState, sourceCategory, sort, session),
    [filter, sourceQuery, sourceState, sourceCategory, sort, session],
  );
  return (
    <div ref={root} className="external-events" data-testid="external-events">
      <header className="external-events-head">
        <div>
          <h1>{en ? 'External delegation events' : '外部委托事件'}</h1>
          <p className="muted">
            {en
              ? 'Route incoming messages and scheduled reports to Super and Worker chats.'
              : '让 Super 和 Worker 接收外部消息、网站更新与定时报告。'}
          </p>
        </div>
        <div className="wrap">
          <button type="button" onClick={update} aria-label={en ? 'Refresh' : '刷新'}>
            <Icon name="refresh" size={16} />
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => {
              setError('');
              edit(null);
            }}
            disabled={blocked}
          >
            {en ? '+ New source' : '＋ 新建信息源'}
          </button>
        </div>
      </header>
      <div className="external-tabs">
        {(['sources', 'inbox'] as const).map((k) => (
          <button
            type="button"
            key={k}
            aria-pressed={tab === k}
            aria-label={k === 'sources' ? (en ? 'Sources' : '信息源') : en ? 'Event inbox' : '接收记录'}
            onClick={() => select(k)}
          >
            {k === 'sources' ? (en ? 'Sources' : '信息源') : en ? 'Event inbox' : '接收记录'}
            {k === 'sources' && <small aria-hidden="true">{sources.length}</small>}
          </button>
        ))}
      </div>
      {tab === 'sources' && sources.length > 0 && (
        <fieldset className="external-overview">
          <legend>{en ? 'Filter matching sources by status' : '按状态筛选匹配的信息源'}</legend>
          {(
            [
              ['all', en ? 'All sources' : '全部信息源'],
              ['active', en ? 'Running' : '正常运行'],
              ['attention', en ? 'Needs attention' : '需处理'],
              ['subscribed', en ? 'With subscribers' : '有订阅'],
            ] as const
          ).map(([state, title]) => (
            <button
              type="button"
              key={state}
              aria-pressed={sourceState === state}
              onClick={() => {
                filterSourceState(state);
                showSources(16);
              }}
            >
              <b>{overview[state]}</b>
              <span>{title}</span>
            </button>
          ))}
        </fieldset>
      )}
      {(error || readError) && (
        <p className="external-events-error" role="alert">
          {error || readError}
          {unknown && (
            <button
              type="button"
              onClick={() =>
                void recover(unknown).then((ok) => {
                  if (ok) edit(undefined);
                })
              }
            >
              {en ? 'Check receipt' : '查询回执'}
            </button>
          )}
        </p>
      )}
      {editing !== undefined && (
        <SourceEditor
          expanded={expanded}
          en={en}
          directory={directory}
          source={editing}
          close={() => edit(undefined)}
          write={write}
          busy={blocked}
          error={error}
        />
      )}
      {!registry && !readError && <p role="status">{en ? 'Loading…' : '正在读取…'}</p>}
      {tab === 'sources' && registry && (
        <div className="external-source-list">
          {!!sources.length && (
            <>
              <section className="external-filter-bar" aria-label={en ? 'Filter sources' : '筛选信息源'}>
                <SearchInput
                  label={en ? 'Search sources' : '搜索信息源'}
                  placeholder={
                    en ? 'Search names, channels, subscribers or IDs' : '搜索名称、渠道、订阅会话或 ID'
                  }
                  value={sourceQuery}
                  change={(v) => {
                    searchSources(v);
                    showSources(16);
                  }}
                />
                <select
                  autoComplete="off"
                  value={sourceState}
                  aria-label={en ? 'Source status' : '信息源状态'}
                  onChange={(e) => {
                    filterSourceState(e.target.value);
                    showSources(16);
                  }}
                >
                  <option value="all">{en ? 'All statuses' : '全部状态'}</option>
                  <option value="active">{en ? 'Running' : '正常运行'}</option>
                  <option value="paused">{status('paused', en)}</option>
                  <option value="attention">{en ? 'Needs attention' : '需处理'}</option>
                  {session && <option value="mine">{en ? 'Current chat' : '当前会话订阅'}</option>}
                  <option value="subscribed">{en ? 'With subscribers' : '有订阅'}</option>
                  <option value="none">{en ? 'No subscribers' : '无人订阅'}</option>
                </select>
                <select
                  autoComplete="off"
                  value={sort}
                  aria-label={en ? 'Sort sources' : '信息源排序'}
                  onChange={(e) => {
                    order(e.target.value);
                    showSources(16);
                  }}
                >
                  <option value="default">{en ? 'Default order' : '默认排序'}</option>
                  <option value="name">{en ? 'Name' : '按名称排序'}</option>
                  <option value="subscribers">{en ? 'Most subscribers' : '订阅最多优先'}</option>
                </select>
              </section>
              <div className="external-selectors">
                <CategoryTabs
                  value={sourceCategory}
                  onChange={(v) => {
                    filterSourceCategory(v);
                    showSources(16);
                  }}
                  en={en}
                  counts={counts}
                />
                {(sourceQuery || sourceCategory !== 'all' || sourceState !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      searchSources('');
                      filterSourceCategory('all');
                      filterSourceState('all');
                      showSources(16);
                    }}
                  >
                    {en ? 'Reset filters' : '清空筛选'}
                  </button>
                )}
              </div>
            </>
          )}
          {!sources.length && (
            <section className="external-empty">
              <Icon name="bell" size={26} />
              <h2>{en ? 'Connect your first source' : '接入第一个信息源'}</h2>
              <p>
                {en
                  ? 'Start with GitHub, QQ, Feishu, a website or a Worker report. Then choose which chats receive updates.'
                  : '从 GitHub、QQ、飞书、网站或 Worker 日报开始，选择要接收消息的会话。'}
              </p>
              <button type="button" className="outline" onClick={() => edit(null)} disabled={blocked}>
                {en ? 'Choose a source' : '选择接收方式'}
              </button>
            </section>
          )}
          {!!sources.length && !visibleSources.length && (
            <p className="external-empty external-empty-inline">
              {en ? 'No sources match these filters.' : '没有符合筛选条件的信息源。'}
            </p>
          )}
          {visibleSources.slice(0, sourceLimit).map((s) => {
            const { endpoint, producer } = s;
            const subs = subscribers.get(s.id) ?? [];
            const compact = visibleSources.length > 5;
            const open = !compact || opened === s.id;
            const excluded = new Set([s.worker, s.producer, ...subs.flatMap((r) => [r.worker, r.session])]);
            const options = open ? targets.filter((t) => !excluded.has(t.id)) : [];
            const target =
              options.find((t) => t.id === selected[s.id]) ??
              options.find((t) => t.id === session) ??
              options[0];
            const automatic = s.adapter === 'agent' || s.adapter === 'url';
            const inputs = producer ? reportFeeds.get(producer) : undefined;
            return (
              <article
                className={'settings-card external-source-card' + (compact ? ' external-compact' : '')}
                key={s.id}
              >
                <div className="external-card-head">
                  <CategoryMark category={categoryOf(s)} />
                  <div className="external-heading">
                    <h3>{s.name}</h3>
                    <small>
                      {channelName(s)[en ? 1 : 0]} · {s.source}
                      {compact && ' · ' + subs.length + (en ? ' subscribed' : ' 个订阅')}
                      {s.schedule &&
                        ' · ' +
                          s.schedule.replace('every:', en ? 'Every ' : '间隔 ') +
                          (s.schedule.startsWith('every:') ? (en ? ' min' : ' 分钟') : '')}
                    </small>
                  </div>
                  <span
                    className={'external-state ' + (s.issue && s.issue !== 'READING' ? 'failed' : s.state)}
                  >
                    {status(s.issue ?? s.state, en)}
                  </span>
                  {expanded && (
                    <button
                      type="button"
                      onClick={() => {
                        if (event !== undefined) clearEvent();
                        setFocus(s.id);
                        resetInbox((key) => key + 1);
                        select('inbox', true);
                      }}
                    >
                      <Icon name="history" size={14} />
                      {en ? 'View events' : '查看记录'}
                    </button>
                  )}
                  {compact && (
                    <button
                      type="button"
                      className="external-toggle"
                      aria-expanded={open}
                      onClick={() => expand(open ? '' : s.id)}
                    >
                      {open ? (en ? 'Collapse' : '收起') : en ? 'Manage' : '管理'}{' '}
                      <Icon name={open ? 'up' : 'down'} size={14} />
                    </button>
                  )}
                </div>
                {open && (
                  <>
                    {s.description && <p>{s.description}</p>}
                    {s.task && <p className="external-task">{s.task}</p>}
                    {s.producer && !s.worker && (
                      <p className="muted">
                        {inputs?.length
                          ? (en ? 'Report inputs · ' : '日报来源 · ') + inputs.join(en ? ', ' : '、')
                          : en
                            ? 'Subscribe this report Worker on another source to include its messages.'
                            : '在其他信息源中订阅此日报 Worker，即可汇总收到的消息。'}
                      </p>
                    )}
                    {endpoint && (
                      <div className="external-address">
                        <code>{s.endpoint}</code>
                        <button
                          type="button"
                          onClick={() =>
                            void writeText(endpoint)
                              .then(() => copy(s.id))
                              .catch(() => setError(en ? 'Copy failed' : '复制失败'))
                          }
                        >
                          {copied === s.id ? (en ? 'Copied' : '已复制') : en ? 'Copy URL' : '复制地址'}
                        </button>
                      </div>
                    )}
                    {s.url && <p>{s.url}</p>}
                    {producer && (
                      <button type="button" onClick={() => openChat(producer, s.worker)}>
                        {en ? 'Open Worker' : '查看 Worker'} {s.lastState && ' · ' + status(s.lastState, en)}
                      </button>
                    )}
                    {s.nextAt && (
                      <p>
                        {en ? 'Next run · ' : '下次运行 · '}
                        {new Date(s.nextAt).toLocaleString()}
                      </p>
                    )}
                    <div className="external-card-actions">
                      {automatic && (
                        <button
                          type="button"
                          className="outline"
                          disabled={
                            blocked ||
                            s.state !== 'active' ||
                            s.issue === 'READING' ||
                            ['queued', 'running', 'approval'].includes(s.lastState ?? '')
                          }
                          onClick={() =>
                            void write({
                              action: 'externalRun',
                              id: s.id,
                              revision: s.revision,
                              key: crypto.randomUUID(),
                            })
                          }
                        >
                          {en ? 'Run now' : '立即运行'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={blocked}
                        onClick={() => {
                          setError('');
                          edit(s);
                        }}
                      >
                        {en ? 'Edit' : '编辑'}
                      </button>
                      <button
                        type="button"
                        disabled={blocked}
                        onClick={() =>
                          void write({
                            action: 'externalSourceChange',
                            id: s.id,
                            revision: s.revision,
                            state: s.state === 'active' ? 'pause' : 'resume',
                            key: crypto.randomUUID(),
                          })
                        }
                      >
                        {s.state === 'active'
                          ? en
                            ? 'Pause'
                            : '暂停'
                          : s.issue === 'ACTIVATION_REQUIRED'
                            ? en
                              ? 'Enable'
                              : '启用'
                            : en
                              ? 'Resume'
                              : '恢复'}
                      </button>
                      <Confirm
                        disabled={blocked}
                        label={en ? 'Delete' : '删除'}
                        title={en ? 'Delete source?' : '删除信息源？'}
                        run={async () => {
                          await write({
                            action: 'externalSourceChange',
                            id: s.id,
                            revision: s.revision,
                            state: 'delete',
                            key: crypto.randomUUID(),
                          });
                        }}
                      >
                        <p>
                          {s.name} ·{' '}
                          {en
                            ? 'Subscriptions will stop. Past deliveries will remain.'
                            : '将停止接收并取消所有订阅，历史记录会保留。'}
                        </p>
                      </Confirm>
                    </div>
                    <div className="external-recipients">
                      <b>
                        {en ? 'Subscribers' : '订阅会话'} · {subs.length}
                      </b>
                      {subs.map((row) => {
                        const recipient = title(row.worker ?? row.session);
                        return (
                          <span key={row.id} className="external-recipient">
                            <button
                              type="button"
                              title={recipient + ' · ' + row.session}
                              onClick={() => openChat(row.session, row.worker)}
                            >
                              <span>{recipient}</span>
                            </button>
                            <button
                              type="button"
                              disabled={blocked}
                              aria-label={(en ? 'Unsubscribe ' : '取消订阅 ') + recipient}
                              title={en ? 'Unsubscribe' : '取消订阅'}
                              onClick={() =>
                                void write({
                                  action: 'externalUnsubscribe',
                                  key: crypto.randomUUID(),
                                  source: s.id,
                                  session: row.session,
                                  revision: row.revision,
                                })
                              }
                            >
                              <Icon name="close" size={13} />
                            </button>
                          </span>
                        );
                      })}
                      {target ? (
                        <div className="external-pair">
                          <ExternalPicker
                            en={en}
                            options={options}
                            label={en ? 'Recipient' : '选择会话'}
                            value={target.id}
                            change={(id) => choose({ ...selected, [s.id]: id })}
                          />
                          <button
                            className="outline"
                            disabled={blocked}
                            type="button"
                            onClick={() =>
                              void write({
                                action: 'externalSubscribe',
                                source: s.id,
                                session: target.id,
                                revision: 0,
                                key: crypto.randomUUID(),
                              })
                            }
                          >
                            {en ? 'Subscribe' : '订阅'}
                          </button>
                        </div>
                      ) : (
                        !subs.length && (
                          <small>
                            {en ? 'Start a Super conversation first.' : '请先创建一个 Super 会话。'}
                          </small>
                        )
                      )}
                    </div>
                  </>
                )}
              </article>
            );
          })}
          {visibleSources.length > sourceLimit && (
            <button
              type="button"
              className="outline external-more"
              onClick={() => showSources((n) => n + 16)}
            >
              {en ? 'More sources' : '更多信息源'} · {sourceLimit} / {visibleSources.length}
            </button>
          )}
        </div>
      )}
      <Activity mode={tab === 'inbox' ? 'visible' : 'hidden'}>
        <EventInbox
          key={inboxKey}
          event={event}
          clearEvent={clearEvent}
          request={request}
          project={project}
          epoch={epoch}
          revision={revision}
          generation={generation}
          cursor={cursor}
          expanded={expanded}
          communityEvents={communityEvents}
          taskActions={taskActions}
          write={write}
          blocked={blocked}
          en={en}
          sources={sources}
          targets={targets}
          label={title}
          openChat={openChat}
          focus={focus}
          onFocusChange={setFocus}
        />
      </Activity>
    </div>
  );
}
