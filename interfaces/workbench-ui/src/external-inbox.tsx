import type { ExternalHistory, WebCommand } from '@omnioperator/wb-contracts';
import { useState, useEffect } from 'react';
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
import { describe, Icon } from './ui.js';

type Filter = NonNullable<Extract<WebCommand, { action: 'externalEvents' }>['filter']>;
type Props = {
  project: Project;
  generation: number;
  epoch: number;
  revision: number;
  cursor: number;
  expanded: boolean;
  request: Request;
  en: boolean;
  sources: Source[];
  targets: { id: string; label: string }[];
  label: (id: string) => string;
  openChat: (id: string, worker?: string) => void;
  focus: string;
  onFocusChange: (source: string) => void;
};

export function EventInbox(props: Props) {
  const { en, expanded, sources, targets, focus, onFocusChange } = props;
  const [filter, setFilter] = useState<Filter>({});
  const [more, showMore] = useState(false);
  const [range, setRange] = useState('');
  const set = (key: keyof Filter, value: string | number) => {
    const next = { ...filter };
    if (value) Object.assign(next, { [key]: value });
    else delete next[key];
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
      {expanded && (
        <>
          <section className="external-filter-bar" aria-label={en ? 'Filter events' : '筛选事件'}>
            <SearchInput
              value={filter.query ?? ''}
              change={(v) => set('query', v)}
              label={en ? 'Search events' : '搜索事件'}
              placeholder={en ? 'Search all events, sources or delivery IDs' : '搜索全部事件、来源或投递 ID'}
            />
            <select
              autoComplete="off"
              value={focus}
              onChange={(e) => onFocusChange(e.target.value)}
              aria-label={en ? 'Event source' : '事件来源'}
            >
              <option value="">{en ? 'All sources' : '全部来源'}</option>
              {focus && !sources.some((s) => s.id === focus) && (
                <option value={focus}>{en ? 'Removed source' : '已移除的来源'}</option>
              )}
              {sources.map((s) => (
                <option value={s.id} key={s.id}>
                  {s.name} · {s.source}
                </option>
              ))}
            </select>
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
              <select
                autoComplete="off"
                aria-label={en ? 'Recipient' : '接收会话'}
                value={filter.recipient ?? ''}
                onChange={(e) => set('recipient', e.target.value)}
              >
                <option value="">{en ? 'Any recipient' : '全部接收会话'}</option>
                {targets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label} · {t.id.slice(0, 6)}
                  </option>
                ))}
              </select>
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
      )}
      <Results
        key={JSON.stringify([search, props.revision, props.generation])}
        {...props}
        search={active ? JSON.stringify(search) : ''}
      />
    </div>
  );
}

function Results({
  request,
  project: { id, trust },
  generation,
  epoch,
  cursor,
  search,
  en,
  sources,
  label,
  openChat,
}: Props & { search: string }) {
  const [rows, setRows] = useState<ExternalHistory['items']>([]);
  const [after, seek] = useState(0);
  const [next, setNext] = useState<number | null>(null);
  const [error, warn] = useState('');
  const [busy, wait] = useState(true);
  const [retry, reload] = useState(0);
  const [loadedAt, mark] = useState(0);
  // An automatic update must not replace older pages while someone is reading them.
  const version = after ? 0 : cursor;
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh live head, explicit retries and reconnected host
  useEffect(() => {
    const ctrl = new AbortController();
    wait(true);
    warn('');
    async function read() {
      let start = after;
      const filter: Filter | undefined = search ? JSON.parse(search) : undefined;
      for (;;) {
        const page = await request<ExternalHistory>(
          { action: 'externalEvents', after: start, ...(filter && { filter }) },
          ctrl.signal,
        );
        if (ctrl.signal.aborted) return;
        if (
          page.project !== id ||
          page.trust !== trust ||
          page.generation !== generation ||
          (start && page.next !== null && page.next >= start)
        )
          throw Error('CONFLICT');
        if (page.items.length || !page.next) {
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
  }, [request, id, trust, generation, epoch, version, after, search, retry, en]);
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
          const source = sources.find((s) => s.id === row.source);
          const category = row.category ?? (row.producer ? 'agent' : source ? categoryOf(source) : undefined);
          const accepted = row.targets.filter((t) => t.run).length;
          return (
            <article className="external-event-card" key={row.id}>
              {category && <CategoryMark category={category} />}
              <div className="external-heading">
                <div className="external-card-head">
                  <h3>{row.name}</h3>
                  <span className={'external-state ' + row.state}>
                    {status(row.state, en)}
                    {row.targets.length > 1 && ' · ' + accepted + '/' + row.targets.length}
                  </span>
                </div>
                <small>
                  {category && categoryLabels[category][en ? 1 : 0] + ' · '}
                  {row.kind} ·{' '}
                  <time dateTime={new Date(row.receivedAt).toJSON() ?? undefined}>
                    {new Date(row.receivedAt).toLocaleString()}
                  </time>
                </small>
                <p className="text">{row.content}</p>
                {row.truncated && <small>{en ? 'Excerpt' : '仅展示摘录'}</small>}
                <div className="external-card-actions">
                  {!row.targets.length && (
                    <small>{en ? 'No subscribers at receipt time' : '触发时没有订阅会话'}</small>
                  )}
                  {row.targets.map((t) => (
                    <button
                      type="button"
                      className="outline"
                      key={t.session}
                      title={label(t.worker ?? t.session) + ' · ' + t.session}
                      onClick={() => openChat(t.session, t.worker)}
                    >
                      <span>{label(t.worker ?? t.session)}</span>
                      <b className={'external-result ' + (t.state ?? 'failed')}>
                        {status(t.state ?? t.reason ?? 'failed', en)}
                      </b>
                      {t.state && t.reason ? ' · ' + t.reason : ''}
                    </button>
                  ))}
                </div>
                <details className="external-delivery-meta">
                  <summary>{en ? 'Delivery details' : '投递详情'}</summary>
                  {row.description && <p>{row.description}</p>}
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
