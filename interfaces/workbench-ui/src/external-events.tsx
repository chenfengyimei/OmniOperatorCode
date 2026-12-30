import type {
  ExternalRegistry,
  ExternalHistory,
  ExternalReceipt,
  SessionDirectory,
} from '@omnioperator/wb-contracts';
import { useEffect, useRef, useState } from 'react';
import { NotSent, type Project, type Request } from './channel.js';
import { useHost } from './host.js';
import { bindWrite, recoverIntent } from './intent.js';
import { type Source, type Write, adapters, SourceEditor } from './external-source-editor.js';
import { Confirm, describe, Icon } from './ui.js';

type Props = {
  request: Request;
  project: Project;
  generation: number;
  epoch: number;
  en: boolean;
  session: string;
  refresh: () => void;
  directory: SessionDirectory | undefined;
  cursor: number;
  openChat: (id: string, worker?: string) => void;
};
const states: Record<string, [string, string]> = {
  active: ['已启用', 'Active'],
  paused: ['已暂停', 'Paused'],
  received: ['未订阅', 'No subscribers'],
  delivered: ['已投递', 'Delivered'],
  partial: ['部分投递', 'Partial'],
  failed: ['失败', 'Failed'],
  queued: ['排队中', 'Queued'],
  approval: ['等待授权', 'Approval required'],
  running: ['运行中', 'Running'],
  completed: ['已完成', 'Completed'],
  cancelled: ['已取消', 'Cancelled'],
  review: ['待核查', 'Under review'],
  SECRET_REQUIRED: ['待配置密钥', 'Secret required'],
  LISTENER_UNAVAILABLE: ['本机监听不可用', 'Local listener offline'],
  READING: ['正在读取', 'Reading'],
  ACTIVATION_REQUIRED: ['待启用', 'Ready to enable'],
  INTERRUPTED: ['读取中断', 'Interrupted'],
  DENIED: ['无访问权限', 'Access denied'],
  UNAVAILABLE: ['服务不可用', 'Unavailable'],
  CONFLICT: ['状态已变更', 'State changed'],
  BUDGET: ['超出预算', 'Budget exceeded'],
};
function status(value: string, en: boolean) {
  return states[value]?.[en ? 1 : 0] ?? value;
}
export function ExternalEvents({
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
  const [history, setHistory] = useState<ExternalHistory>();
  const [page, setPage] = useState([0]);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [editing, edit] = useState<Source | null>();
  const [tab, select] = useState<'sources' | 'inbox'>('sources');
  const [pending, setPending] = useState(false);
  const [copied, copy] = useState('');
  const [revision, reload] = useState(0);
  const [selected, choose] = useState<Record<string, string>>({});
  const busy = useRef(false);
  const [unknown, hold] = useState<{ action: string; key: string; binding: ReturnType<typeof bindWrite> }>();
  const after = page.at(-1) ?? 0;
  const next = history?.next;
  const { id, trust } = project;
  const update = () => {
    reload((n) => n + 1);
    refresh();
  };
  // The project cursor and refresh counter invalidate reads, never writes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh on host notifications and explicit reload
  useEffect(() => {
    const ctrl = new AbortController();
    void Promise.all([
      request<ExternalRegistry>({ action: 'externalSources' }, ctrl.signal),
      request<ExternalHistory>({ action: 'externalEvents', after }, ctrl.signal),
    ])
      .then(([r, h]) => {
        if (ctrl.signal.aborted) return;
        for (const value of [r, h])
          if (value.project !== id || value.trust !== trust || value.generation !== generation)
            throw Error('CONFLICT');
        setRegistry(r);
        setHistory(h);
        setReadError('');
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setReadError(describe(e, en));
      });
    return () => ctrl.abort();
  }, [request, id, trust, generation, epoch, revision, cursor, after, en]);
  async function recover(item: NonNullable<typeof unknown>) {
    const receipt = await recoverIntent(request, item, item.binding).catch(() => undefined);
    if (receipt?.state === 'accepted') {
      hold(undefined);
      setError('');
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
    const receipt = { key: command.key, action: command.action, binding: bindWrite(project, command) };
    try {
      const result = await request<ExternalReceipt>(command);
      if (!result.id || !result.revision) throw Error('REVIEW');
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
  const sources = registry?.sources ?? [];
  const targets = [
    ...(directory?.sessions ?? [])
      .filter((c) => c.state === 'open' && c.family !== 'direct')
      .map((c) => ({ id: c.id, label: 'Super · ' + c.title })),
    ...(directory?.workers ?? [])
      .filter((w) => !w.recycled)
      .map((w) => ({ id: w.id, label: 'Worker · ' + w.title })),
    ...sources.flatMap((s) =>
      s.producer && !s.worker
        ? [{ id: s.producer, label: (en ? 'Report Worker · ' : '日报 Worker · ') + s.name }]
        : [],
    ),
  ];
  const labels = new Map(targets.map((t) => [t.id, t.label]));
  const title = (id: string) => labels.get(id) ?? id.slice(0, 8);
  const subscribers = new Map<string, ExternalRegistry['subscriptions']>();
  const names = new Map(sources.map((s) => [s.id, s.name]));
  const reportFeeds = new Map<string, string[]>();
  for (const row of registry?.subscriptions ?? []) {
    const group = subscribers.get(row.source) ?? [];
    group.push(row);
    subscribers.set(row.source, group);
    const name = names.get(row.source);
    if (row.session === row.worker && name) {
      const inputs = reportFeeds.get(row.session) ?? [];
      inputs.push(name);
      reportFeeds.set(row.session, inputs);
    }
  }
  return (
    <div className="external-events" data-testid="external-events">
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
          <button type="button" key={k} aria-pressed={tab === k} onClick={() => select(k)}>
            {k === 'sources' ? (en ? 'Sources' : '信息源') : en ? 'Event inbox' : '接收记录'}
            {k === 'sources' && <small>{sources.length}</small>}
          </button>
        ))}
      </div>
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
          {sources.map((s) => {
            const { endpoint, producer } = s;
            const subs = subscribers.get(s.id) ?? [];
            const excluded = new Set([s.worker, s.producer, ...subs.flatMap((r) => [r.worker, r.session])]);
            const options = targets.filter((t) => !excluded.has(t.id));
            const target =
              options.find((t) => t.id === selected[s.id]) ??
              options.find((t) => t.id === session) ??
              options[0];
            const automatic = s.adapter === 'agent' || s.adapter === 'url';
            const inputs = producer ? reportFeeds.get(producer) : undefined;
            return (
              <article className="settings-card external-source-card" key={s.id}>
                <div className="external-card-head">
                  <div>
                    <h3>{s.name}</h3>
                    <small>
                      {adapters[s.adapter][en ? 1 : 0]} · {s.source}
                      {s.schedule &&
                        ' · ' +
                          s.schedule.replace('every:', en ? 'Every ' : '间隔 ') +
                          (s.schedule.startsWith('every:') ? (en ? ' min' : ' 分钟') : '')}
                    </small>
                  </div>
                  <span className={'external-state ' + (s.issue ? 'failed' : s.state)}>
                    {status(s.issue ?? s.state, en)}
                  </span>
                </div>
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
                  {subs.map((row) => (
                    <button
                      type="button"
                      disabled={blocked}
                      key={row.id}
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
                      <span>{title(row.worker ?? row.session)}</span>
                      <span aria-hidden>×</span>
                    </button>
                  ))}
                  {target ? (
                    <div className="external-pair">
                      <select
                        autoComplete="off"
                        aria-label={en ? 'Recipient' : '选择会话'}
                        value={target.id}
                        onChange={(e) => choose({ ...selected, [s.id]: e.target.value })}
                      >
                        {options.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.label} · {t.id.slice(0, 6)}
                          </option>
                        ))}
                      </select>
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
                      <small>{en ? 'Start a Super conversation first.' : '请先创建一个 Super 会话。'}</small>
                    )
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
      {tab === 'inbox' && history && (
        <div className="external-event-list">
          {!history.items.length && (
            <p className="external-empty">{en ? 'No incoming events yet.' : '还没有收到事件。'}</p>
          )}
          {history.items.map((row) => (
            <article className="settings-card external-event-card" key={row.id}>
              <div className="external-card-head">
                <div>
                  <h3>{row.name}</h3>
                  <small>
                    {row.provider} · {new Date(row.receivedAt).toLocaleString()}
                  </small>
                </div>
                <span className={'external-state ' + row.state}>{status(row.state, en)}</span>
              </div>
              {row.description && <p>{row.description}</p>}
              <p className="text">{row.content}</p>
              {row.truncated && <small>{en ? 'Excerpt' : '仅展示摘录'}</small>}
              <div className="external-card-actions">
                {row.targets.map((t) => (
                  <button
                    key={t.session}
                    type="button"
                    className="outline"
                    onClick={() => openChat(t.session, t.worker)}
                  >
                    <span>{title(t.worker ?? t.session)}</span> ·{' '}
                    {status(t.state ?? t.reason ?? 'failed', en)}
                    {t.state && t.reason ? ' · ' + t.reason : ''}
                  </button>
                ))}
              </div>
            </article>
          ))}
          <div className="wrap">
            {page.length > 1 && (
              <button type="button" onClick={() => setPage(page.slice(0, -1))}>
                {en ? 'Newer' : '上一页'}
              </button>
            )}
            {next && (
              <button type="button" onClick={() => setPage([...page, next])}>
                {en ? 'Older' : '下一页'}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
