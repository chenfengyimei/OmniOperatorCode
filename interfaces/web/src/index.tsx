import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  type Access,
  type Channel,
  type Project,
  type Reference,
  type Request,
  type Snapshot,
  start,
  type Timeline,
} from './channel.js';
import { Collaboration } from './collaboration.js';
import { Chat, type ComposerDraft } from './conversation.js';
import { Files, Inbox, Organization, Recovery, ReviewPane } from './inspect.js';
import { ConversationMatches } from './search.js';
import { Detail, format, Icon, type IconName, Mark, Modal, short } from './ui.js';

type Page =
  | 'chat'
  | 'files'
  | 'approval'
  | 'organization'
  | 'collaboration'
  | 'recovery'
  | 'health'
  | 'intervention';
type View = 'changes' | 'tasks' | 'evidence';
const nav: [Page, IconName, string, string][] = [
  ['chat', 'chat', '对话', 'Chat'],
  ['approval', 'bell', '审批中心', 'Approvals'],
  ['files', 'folder', '项目源码', 'Source'],
  ['organization', 'graph', 'OWA 工作台', 'Orchestration'],
  ['collaboration', 'arcs', 'ARCS 协作', 'Collaboration'],
  ['intervention', 'branch', '动态介入', 'Intervention'],
  ['recovery', 'history', '核查与恢复', 'Recovery'],
  ['health', 'shield', '环境与用量', 'Health & usage'],
];
const reasons: Record<string, string[]> = {
  DENIED: ['访问被拒绝，请核对本页权限和项目授权', 'Check your page permissions and project trust.'],
  INVALID: ['输入格式不符合当前操作要求', 'Check the input format.'],
  CONFLICT: ['状态已变化，请刷新并核对最新修订', 'State changed. Refresh before continuing.'],
  BUDGET: ['超过请求或执行预算，请缩小范围', 'Request or execution budget exceeded.'],
  REVIEW: ['结果需要核查，请勿重复操作', 'Review the original operation before continuing.'],
  LOCKED: ['页面已锁定，请重新配对', 'Page locked. Pair again.'],
  VERSION: ['版本已变更，请重新加载页面', 'Version changed. Reload the page.'],
  UNAVAILABLE: ['连接暂不可用，请检查本机服务', 'Check the local service.'],
};
function describe(reason: unknown, en: boolean) {
  const code = reason instanceof Error ? reason.message : String(reason);
  return (
    reasons[code]?.[en ? 1 : 0] ??
    (en ? 'No confirmed result. Inspect the original request.' : '尚未取得确定结果，请核查原操作。')
  );
}

function ProjectView({
  channel,
  access,
  project,
  select,
  request,
  lang: en,
  language,
  dark,
  theme,
}: {
  channel: Channel;
  access: Access;
  project: Project;
  select: (p: Project) => void;
  request: Request;
  lang: boolean;
  language: () => void;
  dark: boolean;
  theme: () => void;
}) {
  const [session, choose] = useState(''),
    [snapshot, set] = useState<Snapshot>(),
    [epoch, bump] = useState(0),
    [tick, advance] = useState(0);
  const [page, go] = useState<Page>('chat'),
    [panel, tab] = useState<View>(),
    [run, inspect] = useState(''),
    [anchor, attach] = useState<Reference>();
  const drafts = useRef(new Map<string, ComposerDraft>()).current;
  const [threadTitle, setTitle] = useState('');
  const [modal, show] = useState<'projects' | 'search' | ''>(''),
    [query, search] = useState(''),
    [older, archive] = useState(false);
  const [online, status] = useState(true),
    [events, timeline] = useState<Timeline['events']>([]),
    [problem, warn] = useState(''),
    [navOpen, drawer] = useState(false);
  const [collapsed, hide] = useState(false),
    [compact, density] = useState(false),
    [covered, cover] = useState(document.hidden);
  const [loading, load] = useState(false);
  const error = useCallback((e: unknown) => warn(describe(e, en)), [en]);
  const refresh = useCallback(() => {
    advance((i) => i + 1);
  }, []);
  const allow = (right: string) => online && !covered && (access.mode === 'work' || access.mode === right);
  const controls = { request, lang: en, error, refresh, allow };
  const active = snapshot?.items.find((s) => s.id === session);
  const last = useRef<number | undefined>(undefined);
  const openChat = useCallback((s: string) => {
    last.current = undefined;
    choose(s);
    setTitle('');
    go('chat');
    inspect('');
    tab(undefined);
    attach(undefined);
    timeline([]);
    drawer(false);
    show('');
  }, []);
  const route = useCallback((v: Page) => {
    go(v);
    drawer(false);
    show('');
  }, []);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        show('search');
      }
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
        tab(undefined);
        drawer(false);
        show('');
      }
    }
    function visible() {
      cover(true);
      show('');
      if (!document.hidden) refresh();
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', visible);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [refresh]);
  useEffect(() => {
    let live = true,
      timer: number,
      wait = tick ? 550 : 800;
    async function read() {
      const snapshot = await request<Snapshot>({ action: 'snapshot', after: 0, watermark: 0 });
      if (live) {
        set((s) =>
          s && s.cursor === snapshot.cursor && s.items.length > snapshot.items.length
            ? { ...snapshot, items: s.items, next: s.next }
            : snapshot,
        );
        bump((i) => i + 1);
        if (!document.hidden) cover(false);
      }
      return snapshot.cursor;
    }
    async function loop(first = false) {
      if (!live || document.hidden) return;
      try {
        if (first || last.current === undefined) {
          const at = await read();
          if (!live) return;
          last.current ??= session ? Math.max(0, at - 128) : at;
        }
        const result = await request<Timeline>({ action: 'events', after: last.current });
        const selected =
          session &&
          result.events.some((e) => e.session === session && e.kind !== 'conversation.cleared') &&
          !result.events.some((e) => e.kind === 'conversation.cleared' && e.session === session)
            ? await request<Timeline>({ action: 'events', after: last.current, session })
            : undefined;
        if (!live) return;
        if (result.events.length) {
          for (const event of result.events)
            if (event.kind === 'conversation.cleared' && event.session) drafts.delete(event.session);
          const clear = result.events.some((e) => e.kind === 'conversation.cleared' && e.session === session);
          if (clear) {
            openChat('');
            return;
          } else if (selected)
            timeline((old) =>
              [...old, ...selected.events.filter((e) => e.sequence <= result.cursor)].slice(-160),
            );
          await read();
        }
        if (!live) return;
        last.current = result.cursor;
        if (!document.hidden) cover(false);
        wait = result.more ? 60 : result.events.length ? 220 : Math.min(2500, wait * 1.4);
        status(true);
      } catch (e) {
        if (!live) return;
        status(false);
        cover(true);
        error(e);
        wait = Math.min(15000, wait * 2);
      }
      if (live) timer = window.setTimeout(() => void loop(), wait);
    }
    void loop(true);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [request, tick, session, error, openChat, drafts]);
  const more = async () => {
    if (!snapshot || snapshot.next === null || loading) return;
    load(true);
    try {
      const older = await request<Snapshot>({
        action: 'snapshot',
        after: snapshot.next,
        watermark: snapshot.cursor,
      });
      set((s) => (s?.cursor === older.cursor ? { ...older, items: [...s.items, ...older.items] } : s));
    } catch (e) {
      error(e);
      refresh();
    } finally {
      load(false);
    }
  };
  const title =
    page === 'chat'
      ? (active?.title ?? (session ? threadTitle : en ? 'New conversation' : '新对话'))
      : nav.find((n) => n[0] === page)?.[en ? 3 : 2];
  const list = snapshot?.items.filter((x) => x.state === (older ? 'archived' : 'open')) ?? [];
  const button = ([target, icon, zh, eng]: (typeof nav)[number]) => (
    <button
      key={target}
      type="button"
      className={'nav ' + (page === target ? 'selected' : '')}
      onClick={() => route(target)}
    >
      <Icon name={icon} />
      {en ? eng : zh}
      {target === 'approval' && !!snapshot?.pending && <b className="badge">{snapshot.pending}</b>}
    </button>
  );
  return (
    <div
      className={
        'shell ' +
        (compact ? 'compact ' : '') +
        (navOpen ? 'drawer ' : '') +
        (collapsed ? 'collapsed ' : '') +
        (panel && page === 'chat' ? 'side' : '')
      }
    >
      {covered && (
        <div className="curtain" role="status">
          <Mark />
          {online
            ? en
              ? 'Checking page access…'
              : '正在复核页面权限…'
            : en
              ? 'Reconnecting to local service'
              : '正在重新连接本机服务'}
          <button type="button" onClick={refresh}>
            {en ? 'Retry' : '重连'}
          </button>
        </div>
      )}
      {navOpen && <button type="button" className="scrim" aria-label="Close" onClick={() => drawer(false)} />}
      <nav className="rail">
        <header className="brand">
          <Mark />
          <strong>OmniOperatorCode</strong>
          <button
            type="button"
            aria-label="Collapse"
            onClick={() => {
              hide(true);
              drawer(false);
            }}
          >
            <Icon name="panel" />
          </button>
        </header>
        <button type="button" className="project" onClick={() => show('projects')}>
          <span className="cube">
            <Icon name="box" size={19} />
          </span>
          <span>
            <b>{project.name}</b>
            <small>
              {en ? 'Local project' : '本机项目'} · {short(project.id)}
            </small>
          </span>
          <Icon name="down" />
        </button>
        <div className="bar actions">
          <button type="button" className="new" onClick={() => openChat('')}>
            <Icon name="add" size={19} />
            {en ? 'New conversation' : '新建会话'}
          </button>
          <button type="button" title="Ctrl / ⌘ K" aria-label="Search" onClick={() => show('search')}>
            <Icon name="search" />
          </button>
        </div>
        <div className="links">{nav.slice(1, 7).map(button)}</div>
        <div className="bar label">
          <b>{older ? (en ? 'Archived' : '已归档') : en ? 'Recent' : '最近会话'}</b>
          <button type="button" onClick={() => archive(!older)}>
            {older ? (en ? 'Recent' : '最近') : en ? 'Archive' : '归档'}
          </button>
        </div>
        <div className="sessions">
          {list.map((s) => (
            <button
              type="button"
              key={s.id}
              title={s.title}
              className={'nav ' + (session === s.id && page === 'chat' ? 'active' : '')}
              onClick={() => openChat(s.id)}
            >
              <Icon name={s.parent ? 'branch' : 'chat'} size={15} />
              <span>{s.title}</span>
            </button>
          ))}
          {!list.length && <p className="muted">{en ? 'No conversations yet' : '暂无会话'}</p>}
          {snapshot?.next != null && (
            <button type="button" onClick={() => void more()} disabled={loading}>
              {en ? 'More' : '加载更多'}
            </button>
          )}
        </div>
        <footer>
          <button type="button" className="nav" onClick={() => route('health')}>
            <span className={'dot ' + (online ? '' : 'offline')} />
            {online ? (en ? 'Local connection' : '本地已连接') : en ? 'Reconnecting' : '正在重连'}
            <span className="spacer" />
            <Icon name="arrow" size={15} />
          </button>
        </footer>
      </nav>
      <main>
        <header className="top">
          <button
            type="button"
            className="toggle"
            aria-label="Menu"
            onClick={() => {
              hide(false);
              drawer(true);
            }}
          >
            <Icon name="panel" />
          </button>
          {page !== 'chat' && (
            <button type="button" title="Chat" onClick={() => route('chat')}>
              <Icon name="chat" />
            </button>
          )}
          <b>{title}</b>
          <span className="spacer" />
          {!!snapshot?.pending && page !== 'approval' && (
            <button type="button" className="alert" onClick={() => route('approval')}>
              <Icon name="bell" />
              {snapshot.pending}
            </button>
          )}
          <button
            type="button"
            title="Refresh"
            aria-label="Refresh"
            onClick={() => {
              warn('');
              refresh();
            }}
          >
            <Icon name="refresh" />
          </button>
          <button type="button" aria-label="Theme" onClick={theme}>
            <Icon name={dark ? 'sun' : 'moon'} />
          </button>
          {page === 'chat' && (
            <button
              type="button"
              aria-label="Inspector"
              aria-pressed={!!panel}
              onClick={() => tab(panel ? undefined : 'changes')}
            >
              <Icon name="panel" />
              <span className="desktop">{en ? 'Inspector' : '详情'}</span>
            </button>
          )}
        </header>
        {problem && (
          <div className="bar warning" role="alert">
            {problem}
            <span className="spacer" />
            <button type="button" onClick={() => route('recovery')}>
              {en ? 'Inspect' : '核查'}
            </button>
            <button type="button" aria-label="Dismiss" onClick={() => warn('')}>
              <Icon name="close" />
            </button>
          </div>
        )}
        {snapshot && (
          <div className={'body ' + (page === 'chat' ? 'talk' : '')}>
            <div hidden={page !== 'chat'} className="thread">
              <Chat
                key={session}
                drafts={drafts}
                title={setTitle}
                session={session}
                epoch={epoch}
                snapshot={snapshot}
                tools={controls}
                events={events}
                anchor={anchor}
                clear={() => attach(undefined)}
                choose={openChat}
                files={() => route('files')}
                inbox={() => route('approval')}
                inspect={(id) => {
                  inspect(id);
                  tab('changes');
                }}
              />
            </div>
            {page === 'files' && (
              <Files
                key={snapshot.index}
                index={snapshot.index}
                tools={controls}
                attach={(a) => {
                  attach(a);
                  route('chat');
                }}
              />
            )}
            {page === 'approval' && <Inbox tools={controls} epoch={epoch} />}
            {page === 'organization' && <Organization choose={openChat} tools={controls} epoch={epoch} />}
            {page === 'recovery' && <Recovery tools={controls} epoch={epoch} />}
            {(page === 'collaboration' || page === 'intervention') && (
              <Collaboration
                key={page}
                initial={page === 'intervention' ? 'pending' : 'list'}
                tools={controls}
                session={session}
              />
            )}
            {page === 'health' && (
              <section className="contents">
                <h2>{en ? 'Local connection' : '当前连接'}</h2>
                <Detail
                  data={{
                    project: project.name,
                    id: project.id,
                    trust: project.trust,
                    scope: access.mode,
                    connection: channel.connection,
                    cursor: snapshot.cursor,
                    model: snapshot.model,
                    usage: snapshot.usage,
                  }}
                />
                <p className="muted">
                  {format(snapshot.usage.tokens)} tokens · {snapshot.usage.requests}{' '}
                  {en ? 'requests' : '次请求'} · {en ? 'Unknown' : '用量未知'}{' '}
                  {format(snapshot.usage.unknown)}
                </p>
                <p>
                  {en
                    ? 'Manage credentials, environment setup, backups and publication in the local CLI.'
                    : '凭证管理、环境配置、备份与公网发布请使用本机入口。'}
                </p>
                <footer>
                  <button type="button" className="outline" onClick={language}>
                    {en ? '简体中文' : 'English'}
                  </button>
                  <button type="button" className="outline" onClick={() => density(!compact)}>
                    {compact ? '舒适 / Regular' : '紧凑 / Compact'}
                  </button>
                  <button type="button" className="outline" onClick={() => void channel.lock().catch(error)}>
                    <Icon name="lock" />
                    {en ? 'Lock page' : '锁定页面'}
                  </button>
                </footer>
              </section>
            )}
          </div>
        )}
      </main>
      {page === 'chat' && panel && (
        <aside className="inspector">
          <header className="tabs">
            {(['changes', 'tasks', 'evidence'] as const).map((k) => (
              <button type="button" key={k} className={panel === k ? 'active' : ''} onClick={() => tab(k)}>
                {en ? k : { changes: '差异', tasks: '任务', evidence: '证据' }[k]}
              </button>
            ))}
            <span className="spacer" />
            <button type="button" aria-label="Close" onClick={() => tab(undefined)}>
              <Icon name="close" />
            </button>
          </header>
          {panel === 'tasks' ? (
            <Organization choose={openChat} tools={controls} epoch={epoch} compact />
          ) : (
            <ReviewPane
              attach={(a) => {
                attach(a);
                tab(undefined);
                route('chat');
              }}
              key={run}
              run={run}
              tools={controls}
              epoch={epoch}
              evidence={panel === 'evidence'}
            />
          )}
        </aside>
      )}
      {modal && (
        <Modal
          title={
            modal === 'projects'
              ? en
                ? 'Authorized projects'
                : '已授权项目'
              : en
                ? 'Quick access'
                : '快速访问'
          }
          close={() => show('')}
        >
          {modal === 'projects' ? (
            <>
              {access.projects.map((p) => (
                <button
                  type="button"
                  key={p.id}
                  className="nav"
                  onClick={() => {
                    show('');
                    select(p);
                  }}
                >
                  <Icon name="box" />
                  {p.name} · {short(p.id)}
                </button>
              ))}
              <p className="muted">
                {en
                  ? 'Add a trusted directory in the launcher with use, then pair a new page.'
                  : '在本机启动器用 use 选择已信任目录，再为新页面单独配对。'}
              </p>
              <button type="button" className="outline" onClick={() => void channel.lock().catch(error)}>
                <Icon name="lock" />
                {en ? 'Lock page' : '锁定页面'}
              </button>
            </>
          ) : (
            <>
              <input
                aria-label="Filter"
                maxLength={128}
                placeholder={en ? 'Find a conversation or workspace' : '查找会话或工作台'}
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              {nav.filter((n) => n.join(' ').toLowerCase().includes(query.toLowerCase())).map(button)}
              {snapshot && (
                <ConversationMatches tools={controls} query={query} items={snapshot.items} open={openChat} />
              )}
            </>
          )}
        </Modal>
      )}
    </div>
  );
}

function App() {
  const [en, language] = useState(false),
    [dark, theme] = useState(matchMedia('(prefers-color-scheme: dark)').matches);
  const [session, set] = useState<Channel>(),
    [reason, fail] = useState(''),
    [access, accept] = useState<Access>(),
    [project, select] = useState<Project>(),
    [request, bind] = useState<Request>();
  useEffect(() => {
    document.documentElement.dataset['theme'] = dark ? 'dark' : 'light';
    document.documentElement.lang = en ? 'en' : 'zh-CN';
  }, [en, dark]);
  useEffect(() => {
    let active = true,
      connection: Channel | undefined,
      timer: number;
    const lock = (message: string) => {
      fail(message);
      bind(undefined);
      accept(undefined);
      set(undefined);
    };
    async function pair() {
      try {
        connection = await start(lock);
        if (!active) {
          connection.close();
          return;
        }
        set(connection);
        const poll = async () => {
          if (!connection || !active) return;
          try {
            const info = await connection.claim();
            if (!active) return;
            if (info.waiting) timer = window.setTimeout(() => void poll(), 950);
            else {
              accept(info);
              select(info.projects[0]);
            }
          } catch (e) {
            lock(e instanceof Error ? e.message : 'LOCKED');
          }
        };
        void poll();
      } catch (e) {
        lock(e instanceof Error ? e.message : 'LOCKED');
      }
    }
    const reset = () => {
      connection?.close();
      lock('LOCKED');
      active = false;
    };
    void pair();
    window.addEventListener('pagehide', reset);
    return () => {
      reset();
      window.removeEventListener('pagehide', reset);
      clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    if (!session || !project || !access) return;
    let live = true;
    void session
      .bind(project)
      .then((fn) => {
        if (live) bind(() => fn);
      })
      .catch(() => fail('UNAVAILABLE'));
    return () => {
      live = false;
    };
  }, [session, project, access]);
  if (session && project && access && request)
    return (
      <ProjectView
        key={project.id}
        channel={session}
        request={request}
        access={access}
        project={project}
        select={(p) => {
          if (p.id !== project.id) {
            bind(undefined);
            select(p);
          }
        }}
        lang={en}
        language={() => language(!en)}
        dark={dark}
        theme={() => theme(!dark)}
      />
    );
  return (
    <div className="pair">
      <header>
        <Mark size={31} />
        <strong>OmniOperatorCode</strong>
        <span className="spacer" />
        <button type="button" onClick={() => language(!en)}>
          {en ? '中文' : 'EN'}
        </button>
        <button type="button" aria-label="Theme" onClick={() => theme(!dark)}>
          <Icon name={dark ? 'sun' : 'moon'} />
        </button>
      </header>
      <article className="pairbox">
        <span className="pairIcon">
          <Icon name="shield" size={29} />
        </span>
        <h1>
          {reason ? (en ? 'Connection locked' : '连接已锁定') : en ? 'Pair this browser' : '连接本机工作台'}
        </h1>
        {reason ? (
          <>
            <p>{describe(reason, en)}</p>
            <button type="button" className="primary" onClick={() => location.reload()}>
              {en ? 'Pair again' : '重新配对'}
            </button>
          </>
        ) : (
          <>
            <p>
              {en
                ? 'Compare this code with your OmniOperatorCode terminal.'
                : '请核对本机启动终端与此页面的配对码。'}
            </p>
            <div className="digits" data-testid="pairing">
              {session?.code ?? '······'}
            </div>
            <div className="bar waiting">
              <span className="dot" />
              {en ? 'Waiting for local approval' : '等待本机授权'} ·{' '}
              {en ? 'Valid for 90 seconds' : '90 秒内有效'}
            </div>
            <div className="guide">
              <b>{en ? 'Choose access in the terminal' : '在启动终端选择访问范围'}</b>
              <p>
                <code>allow {session?.code ?? '…'} read</code>
                <span>{en ? 'Read only' : '只读浏览'}</span>
              </p>
              <p>
                <code>allow {session?.code ?? '…'} work</code>
                <span>{en ? 'Full local workbench' : '完整工作台'}</span>
              </p>
            </div>
          </>
        )}
      </article>
      <footer>
        <Icon name="lock" size={14} />
        {en
          ? 'Local connection only. Refreshing requires a new confirmation.'
          : '仅限本机访问，刷新页面后需重新授权。'}
      </footer>
    </div>
  );
}
const root = document.getElementById('root');
if (root) createRoot(root).render(<App />);
