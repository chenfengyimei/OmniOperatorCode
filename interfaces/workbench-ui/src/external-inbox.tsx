import type { ExternalHistory, WebCommand } from '@omnioperator/wb-contracts';
import { useState, useEffect, useMemo, useRef } from 'react';
import type { Project, Request } from './channel.js';
import type { Source } from './external-source-editor.js';
import {
  CategoryMark,
  CategoryTabs,
  categoryLabels,
  categoryOf,
  SearchInput,
  status,
} from './external-filters.js';
import { CommunitySummary, CommunityDetails, TopicFilter } from './external-community.js';
import { EventBody } from './external-content.js';
import { ExternalPicker } from './external-picker.js';
import { describe, Icon } from './ui.js';

type Filter = NonNullable<Extract<WebCommand, { action: 'externalEvents' }>['filter']>;
type Props = {
  event: string | undefined;
  clearEvent: () => void;
  project: Project;
  generation: number;
  epoch: number;
  revision: number;
  cursor: number;
  expanded: boolean;
  communityEvents: boolean;
  taskActions: boolean;
  blocked: boolean;
  write: (command: Extract<WebCommand, { action: 'externalTask' }>) => Promise<boolean>;
  request: Request;
  en: boolean;
  sources: Source[];
  targets: { id: string; label: string }[];
  label: (id: string) => string;
  openChat: (id: string, worker?: string, run?: string) => void;
  focus: string;
  onFocusChange: (source: string) => void;
};

export function EventInbox(props: Props) {
  const { en, expanded, sources, targets, focus, onFocusChange, event, clearEvent } = props;
  const choices = useMemo(
    () => sources.map((s) => ({ id: s.id, label: s.name, detail: s.source })),
    [sources],
  );
  const [filter, setFilter] = useState<Filter>({});
  const [more, showMore] = useState(false);
  const [range, setRange] = useState('');
  const set = (key: keyof Filter, value: string | number) => {
    const next = { ...filter };
    if (value) Object.assign(next, { [key]: value });
    else delete next[key];
    if (key === 'category' && value !== 'community') delete next.topic;
    setFilter(next);
  };
  const search = { ...filter, ...(focus && { source: focus }) };
  if (search.query !== undefined) {
    const q = search.query.trim();
    if (q) search.query = q;
    else delete search.query;
  }
  const advanced = [filter.recipient, filter.since, filter.progress].filter(Boolean).length;
  const active = Object.keys(search).length > 0;
  return (
    <div className="external-event-list">
      {event !== undefined ? (
        <div className="external-locator">
          <span role="status">
            {event
              ? (en ? 'From conversation' : '来自会话') + ' · ' + event.slice(0, 12)
              : en
                ? 'This link has expired. Open the notification again.'
                : '定位已过期，可从会话重新打开。'}
          </span>
          <button type="button" onClick={clearEvent}>
            {en ? 'View all events' : '查看全部接收记录'}
          </button>
        </div>
      ) : (
        expanded && (
          <>
            <section className="external-filter-bar" aria-label={en ? 'Filter events' : '筛选事件'}>
              <SearchInput
                value={filter.query ?? ''}
                change={(v) => set('query', v)}
                label={en ? 'Search events' : '搜索事件'}
                placeholder={
                  props.communityEvents && filter.category === 'community'
                    ? en
                      ? 'Search repositories, branches or commits'
                      : '搜索仓库、分支或提交号'
                    : en
                      ? 'Search all events, sources or delivery IDs'
                      : '搜索全部事件、来源或投递 ID'
                }
              />
              <ExternalPicker
                en={en}
                label={en ? 'Event source' : '事件来源'}
                options={choices}
                all={en ? 'All sources' : '全部来源'}
                missing={en ? 'Removed source' : '已移除的来源'}
                value={focus}
                change={onFocusChange}
              />
              <select
                autoComplete="off"
                value={filter.state ?? ''}
                onChange={(e) => set('state', e.target.value)}
                aria-label={en ? 'Delivery status' : '投递状态'}
              >
                <option value="">{en ? 'All deliveries' : '全部投递状态'}</option>
                {['received', 'delivered', 'partial', 'failed'].map((v) => (
                  <option value={v} key={v}>
                    {status(v, en)}
                  </option>
                ))}
              </select>
              <button type="button" className="outline" aria-expanded={more} onClick={() => showMore(!more)}>
                <Icon name="sliders" size={15} />
                {en ? 'Filters' : '筛选'}
                {advanced > 0 && ' · ' + advanced}
              </button>
            </section>
            {more && (
              <div className="external-filter-bar external-advanced">
                <ExternalPicker
                  en={en}
                  label={en ? 'Recipient' : '接收会话'}
                  options={targets}
                  value={filter.recipient ?? ''}
                  all={en ? 'Any recipient' : '全部接收会话'}
                  change={(id) => set('recipient', id)}
                />
                <select
                  autoComplete="off"
                  aria-label={en ? 'Run status' : '处理进度'}
                  value={filter.progress ?? ''}
                  onChange={(e) => set('progress', e.target.value)}
                >
                  <option value="">{en ? 'All run states' : '全部处理进度'}</option>
                  {[
                    'queued',
                    'running',
                    'approval',
                    'paused',
                    'review',
                    'completed',
                    'failed',
                    'cancelled',
                  ].map((v) => (
                    <option value={v} key={v}>
                      {status(v, en)}
                    </option>
                  ))}
                </select>
                <select
                  autoComplete="off"
                  aria-label={en ? 'Received' : '触发时间'}
                  value={range}
                  onChange={(e) => {
                    const days = e.target.value;
                    setRange(days);
                    set('since', days ? Date.now() - Number(days) * 86400000 : '');
                  }}
                >
                  <option value="">{en ? 'Any time' : '全部时间'}</option>
                  <option value="1">{en ? 'Last 24 hours' : '最近 24 小时'}</option>
                  <option value="7">{en ? 'Last 7 days' : '最近 7 天'}</option>
                  <option value="30">{en ? 'Last 30 days' : '最近 30 天'}</option>
                </select>
              </div>
            )}
            <div className="external-selectors">
              <CategoryTabs
                events
                en={en}
                value={filter.category ?? 'all'}
                onChange={(v) => set('category', v === 'all' ? '' : v)}
              />
              {props.communityEvents && filter.category === 'community' && (
                <TopicFilter en={en} topic={filter.topic} change={(value) => set('topic', value)} />
              )}
              {active && (
                <button
                  type="button"
                  onClick={() => {
                    onFocusChange('');
                    setFilter({});
                    setRange('');
                  }}
                >
                  {en ? 'Reset filters' : '清空筛选'}
                </button>
              )}
            </div>
          </>
        )
      )}
      {event !== '' && (
        <Results
          key={JSON.stringify([search, event, props.revision, props.generation])}
          {...props}
          query={search.query ?? ''}
          search={active ? JSON.stringify(search) : ''}
        />
      )}
    </div>
  );
}

function Results({
  request,
  project: { id, trust },
  generation,
  epoch,
  cursor,
  event,
  query,
  search,
  en,
  sources,
  label,
  openChat,
  taskActions,
  blocked,
  write,
}: Props & { search: string; query: string }) {
  const byId = useMemo(() => new Map(sources.map((s) => [s.id, s])), [sources]);
  const [rows, setRows] = useState<ExternalHistory['items']>([]);
  const [after, seek] = useState(0);
  const [next, setNext] = useState<number | null>(null);
  const [error, warn] = useState('');
  const [busy, wait] = useState(true);
  const [retry, reload] = useState(0);
  const [loadedAt, mark] = useState(0);
  const loaded = useRef('');
  // An automatic update must not replace older pages while someone is reading them.
  const version = after ? 0 : cursor;
  useEffect(() => {
    // Activity reconnects effects when a tab becomes visible. Reuse a
    // completed page until a refresh, reconnect or new head invalidates it.
    const key = JSON.stringify([id, trust, generation, epoch, version, after, search, event, retry]);
    if (loaded.current === key) return;
    const ctrl = new AbortController();
    wait(true);
    warn('');
    async function read() {
      let start = after;
      const filter: Filter | undefined = search ? JSON.parse(search) : undefined;
      for (;;) {
        const page = await request<ExternalHistory>(
          { action: 'externalEvents', after: start, ...(event ? { event } : filter && { filter }) },
          ctrl.signal,
        );
        if (ctrl.signal.aborted) return;
        if (
          page.project !== id ||
          page.trust !== trust ||
          page.generation !== generation ||
          (event && (page.next !== null || page.items.length !== 1 || page.items[0]?.id !== event)) ||
          (start && page.next !== null && page.next >= start)
        )
          throw Error('CONFLICT');
        if (page.items.length || !page.next) {
          loaded.current = key;
          if (!after) mark(page.cursor);
          setRows((previous) => {
            if (!after) return page.items;
            const ids = new Set(previous.map((row) => row.id));
            return [...previous, ...page.items.filter((row) => !ids.has(row.id))];
          });
          setNext(page.next);
          wait(false);
          return;
        }
        // A sparse search may need several bounded journal scans.
        start = page.next;
      }
    }
    const timer = setTimeout(
      () =>
        void read().catch((e) => {
          if (ctrl.signal.aborted) return;
          warn(describe(e, en));
          wait(false);
        }),
      search && !after ? 180 : 0,
    );
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [request, id, trust, generation, epoch, version, after, search, event, retry, en]);
  return (
    <>
      {error && (
        <div role="alert" className="external-events-error">
          {error}
          <button type="button" onClick={() => reload((n) => n + 1)}>
            {en ? 'Retry' : '重试'}
          </button>
        </div>
      )}
      {after > 0 && cursor > loadedAt && (
        <button type="button" className="external-more" onClick={() => seek(0)}>
          <Icon name="refresh" size={14} />
          {en ? 'Refresh latest' : '刷新最新记录'}
        </button>
      )}
      {!rows.length && !error && (
        <p role="status" className="external-empty external-empty-inline">
          {busy
            ? en
              ? 'Loading…'
              : '正在读取…'
            : search
              ? en
                ? 'No matching events.'
                : '没有符合筛选条件的事件。'
              : en
                ? 'No incoming events yet.'
                : '还没有收到事件。'}
        </p>
      )}
      <div className="external-stream" aria-busy={busy}>
        {rows.map((row) => {
          const source = byId.get(row.source);
          const category = row.category ?? (row.producer ? 'agent' : source ? categoryOf(source) : undefined);
          const accepted = row.targets.filter((t) => t.run).length;
          return (
            <article
              className={row.community ? 'external-event-card external-repo-card' : 'external-event-card'}
              key={row.id}
            >
              {category && <CategoryMark category={category} />}
              <div className="external-heading">
                <div className="external-card-head">
                  <h3>{row.name}</h3>
                  {row.community && (
                    <small>
                      {row.kind === 'github' ? 'GitHub' : row.kind === 'gitee' ? 'Gitee' : row.kind} ·{' '}
                      <time dateTime={new Date(row.receivedAt).toJSON() ?? undefined}>
                        {new Date(row.receivedAt).toLocaleString()}
                      </time>
                    </small>
                  )}
                  <span className={'external-state ' + row.state}>
                    {row.community && !row.targets.length
                      ? en
                        ? 'No subscribers at receipt'
                        : '触发时未订阅'
                      : status(row.state, en)}
                    {row.targets.length > 1 && ' · ' + accepted + '/' + row.targets.length}
                  </span>
                </div>
                {!row.community && (
                  <small>
                    {category && categoryLabels[category][en ? 1 : 0] + ' · '}
                    {row.kind} ·{' '}
                    <time dateTime={new Date(row.receivedAt).toJSON() ?? undefined}>
                      {new Date(row.receivedAt).toLocaleString()}
                    </time>
                  </small>
                )}
                {row.community ? (
                  <CommunitySummary
                    info={row.community}
                    kind={row.kind}
                    content={row.content}
                    query={query}
                    en={en}
                  />
                ) : (
                  <EventBody text={row.content} query={query} en={en} />
                )}
                {row.truncated && <small>{en ? 'Excerpt' : '仅展示摘录'}</small>}
                {!!row.actions?.length && (
                  <details className="external-task-history" open={row.actions.length <= 3}>
                    <summary>
                      {en ? 'PR tasks' : '处理记录'} · {row.actions.length}
                    </summary>
                    <div>
                      {row.actions.toReversed().map((task) => (
                        <button
                          type="button"
                          key={task.id}
                          title={task.id}
                          onClick={() => openChat(task.session, task.worker, task.id)}
                        >
                          <b>
                            {task.operation === 'review'
                              ? en
                                ? 'Review'
                                : '审查'
                              : task.operation === 'test'
                                ? en
                                  ? 'Tests'
                                  : '测试'
                                : en
                                  ? 'Merge advice'
                                  : '合并建议'}
                          </b>
                          <span>{label(task.worker ?? task.session)}</span>
                          <time dateTime={new Date(task.requestedAt).toJSON() ?? undefined}>
                            {new Date(task.requestedAt).toLocaleString()}
                          </time>
                          <span className={'external-result ' + task.state}>
                            {task.operation === 'test' && task.state === 'completed'
                              ? en
                                ? 'View result'
                                : '查看测试结果'
                              : status(task.state, en)}
                          </span>
                        </button>
                      ))}
                    </div>
                  </details>
                )}
                {(!row.community || row.targets.length > 0) && (
                  <div className="external-card-actions">
                    {!row.targets.length && (
                      <small>{en ? 'No subscribers at receipt time' : '触发时没有订阅会话'}</small>
                    )}
                    {row.targets.map((t) => (
                      <div className="external-target" key={t.session}>
                        <button
                          type="button"
                          className="outline"
                          title={label(t.worker ?? t.session) + ' · ' + t.session}
                          onClick={() => openChat(t.session, t.worker, t.run)}
                        >
                          <span>{label(t.worker ?? t.session)}</span>
                          <b className={'external-result ' + (t.state ?? (t.run ? 'delivered' : 'failed'))}>
                            {status(t.state ?? t.reason ?? (t.run ? 'delivered' : 'failed'), en)}
                          </b>
                          {t.state && t.reason ? ' · ' + t.reason : ''}
                        </button>
                        {taskActions &&
                          row.community?.type === 'pull_request' &&
                          t.run &&
                          t.worker !== t.session && (
                            <details className="external-task-menu">
                              <summary>{en ? 'Process PR' : '处理 PR'}</summary>
                              <div>
                                {(
                                  [
                                    ['review', en ? 'Review code' : '审查代码'],
                                    ['test', en ? 'Run isolated tests' : '运行隔离测试'],
                                    ['merge-plan', en ? 'Merge recommendation' : '生成合并建议'],
                                  ] as const
                                ).map(([operation, text]) => {
                                  const task = row.actions?.find(
                                    (item) =>
                                      item.session === t.session &&
                                      item.worker === t.worker &&
                                      item.operation === operation &&
                                      ['queued', 'approval', 'paused', 'running', 'review'].includes(
                                        item.state,
                                      ),
                                  );
                                  return (
                                    <button
                                      type="button"
                                      key={operation}
                                      disabled={blocked || !!task}
                                      onClick={() =>
                                        void write({
                                          action: 'externalTask',
                                          key: crypto.randomUUID(),
                                          event: row.id,
                                          session: t.session,
                                          ...(t.worker && { worker: t.worker }),
                                          operation,
                                        })
                                      }
                                    >
                                      {text}
                                      {task && ' · ' + status(task.state, en)}
                                    </button>
                                  );
                                })}
                              </div>
                            </details>
                          )}
                      </div>
                    ))}
                  </div>
                )}
                <details className="external-delivery-meta">
                  <summary>{en ? 'Delivery details' : '投递详情'}</summary>
                  {row.description && <p>{row.description}</p>}
                  <div>
                    {en ? 'Event ID' : '事件 ID'} · <code>{row.id}</code>
                  </div>
                  {row.community && <CommunityDetails info={row.community} en={en} />}
                  <div>
                    {en ? 'Source' : '来源'} · <code>{row.provider}</code>
                  </div>
                  <div>
                    {en ? 'Delivery ID' : '投递 ID'} · <code>{row.deliveryId}</code>
                  </div>
                  {row.targets.map((t) => (
                    <div key={t.session}>
                      {label(t.worker ?? t.session)} · <code>{t.session}</code>
                      {t.run && (
                        <div>
                          {en ? 'Run' : '运行'} · <code>{t.run}</code>
                        </div>
                      )}
                    </div>
                  ))}
                </details>
              </div>
            </article>
          );
        })}
      </div>
      {next !== null && !error && (
        <button type="button" className="outline external-more" disabled={busy} onClick={() => seek(next)}>
          {busy ? (en ? 'Loading…' : '正在加载…') : en ? 'Load older events' : '加载更早事件'} · {rows.length}
        </button>
      )}
      {!next && rows.length > 0 && !busy && !error && (
        <small className="external-end">
          {en ? rows.length + ' events' : '共 ' + rows.length + ' 条记录'}
        </small>
      )}
    </>
  );
}
