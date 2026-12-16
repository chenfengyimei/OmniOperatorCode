import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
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
import { Collaboration, type GraphRequest } from './collaboration.js';
import { Chat, type ComposerDraft } from './conversation.js';
import { panelSemantics, useNarrow, wrapTab } from './focus.js';
import { type Bookmark, mergeTimeline } from './history.js';
import { Files, Inbox, type Item, Organization, Recovery, ReviewPane } from './inspect.js';
import {
  home,
  type Location,
  locate,
  type Page,
  pathFor,
  projectPath,
  useAddress,
  type View,
} from './navigation.js';
import { Health } from './privacy.js';
import { useBranchCreation, useChatCommands, useDelivery, useOperationReceipt } from './receipt.js';
import { ConversationMatches } from './search.js';
import { Detail, describe, Icon, type IconName, Mark, Modal, short } from './ui.js';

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

function ProjectView({
  channel,
  access,
  project,
  select,
  view,
  navigate,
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
  view: Location;
  navigate: (view: Location, replace?: boolean) => void;
  request: Request;
  lang: boolean;
  language: () => void;
  dark: boolean;
  theme: () => void;
}) {
  const { session, page, panel, run } = view;
  const [snapshot, set] = useState<Snapshot>(),
    [epoch, bump] = useState(0),
    [tick, advance] = useState(0);
  const [quote, setQuote] = useState<{ session: string; value: Reference; expired?: boolean }>();
  const attach = (value: Reference) => setQuote({ session, value });
  // Opaque page-local references cannot become a source read or a mutation by editing a fragment.
  type Position =
    | { page: 'files'; index: number; item: Item }
    | { page: 'collaboration'; query: GraphRequest };
  const positions = useRef(new Map<string, { session: string; data: Position }>()).current;
  const ref = view.point ? positions.get(view.point) : undefined;
  const location = ref?.session === session && ref.data.page === page ? ref.data : undefined;
  function remember(data?: Position) {
    if (!data) {
      navigate({ ...view, point: undefined });
      return;
    }
    const point = crypto.randomUUID();
    if (positions.size >= 64) {
      const oldest = positions.keys().next().value;
      if (oldest) positions.delete(oldest);
    }
    positions.set(point, { session, data });
    navigate({ ...view, page: data.page, point });
  }
  const bookmarks = useRef(new Map<string, Bookmark>()).current;
  const drafts = useRef(new Map<string, ComposerDraft>()).current;
  // Some key events in a composition have no isComposing flag. Track only
  // their originating control, never the text or the entire project.
  const [composing] = useState(() => new WeakSet<EventTarget>());
  const [threadTitle, setTitle] = useState('');
  const [reviews, available] = useState<{ session: string; ids: string[] }>();
  // A pasted locator cannot pair a review from another conversation with this composer.
  const candidate = reviews?.session === session && reviews.ids.includes(run) ? run : '';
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
  const [directory, setDirectory] = useState<'idle' | 'waiting' | 'sent' | 'unavailable'>('idle');
  const [loading, load] = useState(false);
  const error = useCallback((e: unknown) => warn(describe(e, en)), [en]);
  const refresh = useCallback(() => {
    advance((i) => i + 1);
  }, []);
  const allow = (right: string) => online && !covered && (access.mode === 'work' || access.mode === right);
  const controls = { project, request, lang: en, error, refresh, allow };
  const edits = useOperationReceipt(controls);
  const scan = useOperationReceipt(controls);
  const branch = useBranchCreation(controls, session);
  const commands = useChatCommands(controls, (id) => {
    drafts.delete(id);
    bookmarks.delete(id);
  });
  const { decisions } = commands;
  const delivery = useDelivery(controls);
  const active = snapshot?.items.find((s) => s.id === session);
  const last = useRef<number | undefined>(undefined);
  const known = useRef(-1);
  const refreshed = useRef(-1);
  const [synced, ack] = useState(0);
  const heading = useRef<HTMLElement>(null);
  const returnToChat = useRef<HTMLButtonElement>(null);
  const inspector = useRef<HTMLButtonElement>(null);
  const closeInspector = useRef<HTMLButtonElement>(null);
  const lastPanel = useRef(panel);
  const menuButton = useRef<HTMLButtonElement>(null);
  const navigation = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(959),
    floating = useNarrow(1279);
  const menuOpen = narrow && navOpen;
  const inDetails = floating && !!panel && page === 'chat' && !menuOpen;
  const railHidden = narrow ? !menuOpen : collapsed;
  const hiddenBefore = useRef(railHidden);
  const railFocus = useRef(false);
  useLayoutEffect(() => {
    const track = (e: FocusEvent) => {
      railFocus.current = navigation.current?.contains(e.target as Node) ?? false;
    };
    document.addEventListener('focusin', track);
    return () => document.removeEventListener('focusin', track);
  }, []);
  const openChat = useCallback(
    (s: string) => {
      navigate({ ...home, session: s });
      drawer(false);
      show('');
    },
    [navigate],
  );
  // Only the original visit may follow a branch or leave an archived chat. A user can open and
  // dismiss an overlay before a reply arrives, leaving the same URL.
  const visit = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each committed navigation ends the preceding visit.
  useLayoutEffect(() => {
    return () => {
      visit.current++;
    };
  }, [session, page, panel, run, menuOpen, modal, covered]);
  async function followChat(operation: Promise<string | undefined>) {
    const original = visit.current;
    const hash = window.location.hash;
    const destination = await operation;
    if (
      destination !== undefined &&
      original === visit.current &&
      hash === window.location.hash &&
      !document.hidden &&
      !document.querySelector('dialog[open]')
    )
      openChat(destination);
  }
  const missing = useCallback(() => {
    drafts.delete(session);
    bookmarks.delete(session);
    navigate(home, true);
    warn(en ? 'This conversation is no longer available.' : '此会话已清除或不可访问。');
  }, [drafts, bookmarks, navigate, session, en]);
  const tab = useCallback(
    (panel: View | undefined) => {
      navigate({ page: 'chat', session, run, panel });
    },
    [navigate, session, run],
  );
  const route = (v: Page) => {
    navigate({ ...view, page: v, point: undefined });
    drawer(false);
    show('');
  };
  const previousSession = useRef(session);
  useLayoutEffect(() => {
    if (previousSession.current !== session) {
      previousSession.current = session;
      last.current = undefined;
      ack(0);
      setTitle('');
      setQuote((current) => (current?.session === session ? current : undefined));
      timeline([]);
    }
    drawer(false);
    show('');
    for (const d of document.querySelectorAll('dialog[open]')) d.dispatchEvent(new Event('cancel'));
    if (!panel && lastPanel.current && page === 'chat') inspector.current?.focus();
    else if (panel && page === 'chat') document.querySelector<HTMLButtonElement>('.tabs .active')?.focus();
    else heading.current?.focus({ preventScroll: true });
    lastPanel.current = panel;
  }, [page, session, panel]);
  useLayoutEffect(() => {
    if (!narrow && navOpen) drawer(false);
    if (covered || modal) return;
    const active = document.activeElement;
    if (inDetails) {
      if (!details.current?.contains(active))
        details.current?.querySelector<HTMLButtonElement>('.tabs .active')?.focus();
    } else if (
      (menuOpen && !navigation.current?.contains(active)) ||
      (hiddenBefore.current &&
        !railHidden &&
        !narrow &&
        (active === document.body || active === menuButton.current))
    )
      navigation.current?.querySelector<HTMLButtonElement>('.project')?.focus();
    else if (
      railHidden &&
      !hiddenBefore.current &&
      (railFocus.current || document.activeElement === document.body)
    )
      menuButton.current?.focus();
    hiddenBefore.current = railHidden;
  }, [menuOpen, inDetails, narrow, railHidden, covered, navOpen, modal]);
  // Native modal dialogs live above the page's stacking contexts. A
  // disconnected page must discard them before painting the privacy cover.
  useLayoutEffect(() => {
    if (!covered) return;
    for (const d of document.querySelectorAll('dialog[open]')) d.dispatchEvent(new Event('cancel'));
    show('');
  }, [covered]);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (
        e.isComposing ||
        e.keyCode === 229 ||
        (e.target && composing.has(e.target)) ||
        e.defaultPrevented ||
        document.querySelector('dialog[open]') ||
        covered
      )
        return;
      if (menuOpen || inDetails) wrapTab(e, menuOpen ? navigation.current : details.current);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        show('search');
      }
      if (e.key === 'Escape') {
        if (menuOpen) drawer(false);
        else if (page === 'chat' && panel) tab(undefined);
      }
    }
    function visible() {
      cover(true);
      // An OS network notification need not mean the loopback is down.
      // Only a fresh, authenticated read may uncover this page.
      if (!document.hidden) refresh();
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('offline', visible);
    window.addEventListener('online', visible);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('offline', visible);
      window.removeEventListener('online', visible);
    };
  }, [refresh, menuOpen, inDetails, page, panel, tab, covered, composing]);
  useEffect(() => {
    let live = true,
      timer: number,
      wait = tick ? 160 : 240,
      reconnect = false;
    const controller = new AbortController();
    const stopWaiting = () => {
      if (document.hidden) controller.abort();
    };
    document.addEventListener('visibilitychange', stopWaiting);
    async function read() {
      const snapshot = await request<Snapshot>({ action: 'snapshot', after: 0, watermark: 0 });
      if (live) {
        known.current = snapshot.cursor;
        refreshed.current = tick;
        set((s) =>
          s && s.cursor === snapshot.cursor && s.items.length > snapshot.items.length
            ? { ...snapshot, items: s.items, next: s.next }
            : snapshot,
        );
        bump((i) => i + 1);
      }
      return snapshot.cursor;
    }
    async function loop(first = false) {
      if (!live || document.hidden) return;
      try {
        if (first || reconnect || last.current === undefined) {
          // Changing conversations already loads the new thread. The project
          // snapshot remains valid up to its cursor, then the feed catches up.
          const at = reconnect || refreshed.current !== tick ? await read() : known.current;
          if (!live) return;
          last.current ??= session ? Math.max(0, at - 128) : at;
        }
        const after = last.current;
        // Initial reads and recovery must never wait for a future change.
        const result = await request<Timeline>(
          { action: 'events', after },
          first || reconnect ? undefined : controller.signal,
        );
        if (!live) return;
        if (result.cursor < after || (result.more && result.cursor === after)) throw Error('CONFLICT');
        const selected =
          session &&
          result.events.some((e) => e.session === session && e.kind !== 'conversation.cleared') &&
          !result.events.some((e) => e.kind === 'conversation.cleared' && e.session === session)
            ? await request<Timeline>({ action: 'events', after, session })
            : undefined;
        if (!live) return;
        // A current snapshot already includes earlier batches. Don't refetch all
        // projections for every 16 records when resuming a slow reader.
        if (result.cursor > known.current) await read();
        if (!live) return;
        if (result.events.length) {
          for (const event of result.events)
            if (event.kind === 'conversation.cleared' && event.session) {
              drafts.delete(event.session);
              bookmarks.delete(event.session);
            }
          const clear = result.events.some((e) => e.kind === 'conversation.cleared' && e.session === session);
          if (clear) {
            missing();
            return;
          } else if (selected) timeline((old) => mergeTimeline(old, selected.events, result.cursor));
        }
        last.current = result.cursor;
        ack(result.cursor);
        reconnect = false;
        if (!document.hidden) cover(false);
        wait = result.more ? 0 : result.events.length ? 160 : 220;
        status(true);
      } catch (e) {
        if (!live || controller.signal.aborted) return;
        status(false);
        cover(true);
        reconnect = true;
        error(e);
        wait = Math.min(15000, Math.max(500, wait * 2));
      }
      if (live) timer = window.setTimeout(() => void loop(), wait);
    }
    void loop(true);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', stopWaiting);
      controller.abort();
      clearTimeout(timer);
    };
  }, [request, tick, session, error, missing, drafts, bookmarks]);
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
      aria-current={page === target ? 'page' : undefined}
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
      onCompositionStartCapture={(e) => composing.add(e.target)}
      onCompositionEndCapture={(e) => composing.delete(e.target)}
      onBlurCapture={(e) => composing.delete(e.target)}
      className={
        'shell ' +
        (compact ? 'compact ' : '') +
        (menuOpen ? 'drawer ' : '') +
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
      {(menuOpen || inDetails) && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          className={menuOpen ? 'scrim' : 'shade'}
          onClick={() => (menuOpen ? drawer(false) : tab(undefined))}
        />
      )}
      <div
        id="projects-nav"
        {...panelSemantics(en ? 'Project navigation' : '项目导航', 'navigation', menuOpen)}
        ref={navigation}
        className="rail"
        inert={covered || inDetails || railHidden}
      >
        <header className="brand">
          <Mark />
          <strong>OmniOperatorCode</strong>
          <button
            type="button"
            aria-label="Collapse"
            onClick={() => {
              if (!narrow) hide(true);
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
              aria-current={session === s.id && page === 'chat' ? 'page' : undefined}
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
      </div>
      <main inert={covered || menuOpen || inDetails} data-events-through={synced}>
        <header className="top">
          <button
            type="button"
            className="toggle"
            ref={menuButton}
            aria-expanded={!railHidden}
            aria-controls="projects-nav"
            aria-label="Menu"
            onClick={() => {
              hide(false);
              drawer(narrow);
            }}
          >
            <Icon name="panel" />
          </button>
          {page !== 'chat' && (
            <button type="button" ref={returnToChat} title="Chat" onClick={() => route('chat')}>
              <Icon name="chat" />
            </button>
          )}
          <b tabIndex={-1} ref={heading}>
            {title}
          </b>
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
              ref={inspector}
              aria-label="Inspector"
              aria-expanded={!!panel}
              aria-controls={panel ? 'inspector' : undefined}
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
        {(commands.entries.length > 0 || commands.receipt) && (
          <div className="command-receipts" role="status">
            {commands.entries.map((entry) => {
              const { command, phase } = entry;
              const chat = command.action !== 'control';
              const label = chat
                ? {
                    archive: en ? 'Archive' : '归档',
                    resume: en ? 'Restore' : '恢复',
                    clear: en ? 'Clear' : '清除',
                  }[command.action === 'clearSession' ? 'clear' : command.state]
                : {
                    pause: en ? 'Pause' : '暂停',
                    resume: en ? 'Resume' : '继续',
                    cancel: en ? 'Cancel run' : '取消运行',
                  }[command.command];
              return (
                <div className="wrap warning" key={entry.key} data-testid="command-receipt">
                  <span>
                    {label} · {short(chat ? command.session : command.run)} ·{' '}
                    {phase === 'unresolved'
                      ? en
                        ? 'Still unconfirmed'
                        : '仍待核查'
                      : en
                        ? 'Reply unconfirmed'
                        : '回信待核查'}
                  </span>
                  <code>{entry.key}</code>
                  <button
                    type="button"
                    className="outline"
                    disabled={phase === 'checking'}
                    onClick={() => void commands.inspect(entry)}
                  >
                    {en ? 'Check original request' : '核查原请求'}
                  </button>
                </div>
              );
            })}
            {commands.receipt && (
              <div className="wrap warning">
                <span>
                  {commands.receipt.state === 'accepted'
                    ? en
                      ? 'Request accepted. Check current status.'
                      : '原请求已受理，请核对当前状态。'
                    : en
                      ? 'Request declined'
                      : '原请求被拒绝'}
                </span>
                <code>{commands.receipt.key}</code>
                <button
                  type="button"
                  aria-label={en ? 'Dismiss receipt' : '关闭回执'}
                  onClick={commands.dismiss}
                >
                  <Icon name="close" />
                </button>
              </div>
            )}
          </div>
        )}
        {snapshot && (
          <div className={page === 'chat' ? 'body talk' : page === 'approval' ? 'body inbox' : 'body'}>
            <div hidden={page !== 'chat'} className="thread">
              <Chat
                key={session}
                active={page === 'chat'}
                drafts={drafts}
                branch={branch}
                followChat={followChat}
                commands={commands}
                bookmarks={bookmarks}
                unavailable={missing}
                title={setTitle}
                reviews={available}
                session={session}
                epoch={epoch}
                snapshot={snapshot}
                tools={controls}
                events={events}
                anchor={quote?.session === session ? quote.value : undefined}
                expired={quote?.session === session && !!quote.expired}
                expire={(source, target) =>
                  setQuote((current) =>
                    current?.session === session && current.value === source
                      ? { session: target, value: source, expired: true }
                      : current,
                  )
                }
                clear={() => setQuote(undefined)}
                choose={openChat}
                files={() => route('files')}
                inbox={() => route('approval')}
                inspect={(id) => {
                  navigate({ ...view, run: id, panel: 'changes' });
                }}
              />
            </div>
            {page === 'files' && (
              <Files
                scan={scan}
                key={snapshot.index}
                index={snapshot.index}
                file={
                  location?.page === 'files' && location.index === snapshot.index ? location.item : undefined
                }
                expired={!!view.point && (location?.page !== 'files' || location.index !== snapshot.index)}
                open={(item) => remember(item ? { page: 'files', index: snapshot.index, item } : undefined)}
                tools={controls}
                attach={(a) => {
                  attach(a);
                  route('chat');
                }}
              />
            )}
            {page === 'approval' && (
              <Inbox tools={controls} epoch={epoch} decisions={decisions} returnToChat={returnToChat} />
            )}
            {page === 'organization' && <Organization choose={openChat} tools={controls} epoch={epoch} />}
            {page === 'recovery' && <Recovery tools={controls} epoch={epoch} delivery={delivery} />}
            {(page === 'collaboration' || page === 'intervention') && (
              <Collaboration
                edits={edits}
                key={page + (view.point ?? '')}
                initial={
                  page === 'intervention' ? 'pending' : location?.page === 'collaboration' ? 'graph' : 'list'
                }
                start={location?.page === 'collaboration' ? location.query : undefined}
                expired={!!view.point && location?.page !== 'collaboration'}
                locate={(query) => remember({ page: 'collaboration', query })}
                tools={controls}
                session={session}
              />
            )}
            {page === 'health' && (
              <section className="contents">
                <h2>{en ? 'Local connection' : '当前连接'}</h2>
                <Health tools={controls} epoch={epoch} snapshot={snapshot} synced={synced} />
                <Detail
                  data={{
                    project: project.name,
                    id: project.id,
                    trust: project.trust,
                    scope: access.mode,
                    connection: channel.connection,
                    cursor: snapshot.cursor,
                    eventsThrough: synced,
                  }}
                />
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
        <div
          id="inspector"
          className="inspector"
          ref={details}
          {...panelSemantics(en ? 'Inspector' : '任务详情', 'complementary', inDetails)}
          inert={covered || menuOpen}
        >
          <header className="tabs">
            {(['changes', 'tasks', 'evidence'] as const).map((k) => (
              <button
                type="button"
                key={k}
                aria-pressed={panel === k}
                className={panel === k ? 'active' : ''}
                onClick={() => tab(k)}
              >
                {en ? k : { changes: '差异', tasks: '任务', evidence: '证据' }[k]}
              </button>
            ))}
            <span className="spacer" />
            <button type="button" ref={closeInspector} aria-label="Close" onClick={() => tab(undefined)}>
              <Icon name="close" />
            </button>
          </header>
          {panel === 'tasks' ? (
            <Organization choose={openChat} tools={controls} epoch={epoch} compact />
          ) : (
            <ReviewPane
              closeInspector={closeInspector}
              attach={(a) => {
                attach(a);
                tab(undefined);
              }}
              key={candidate}
              run={candidate}
              delivery={delivery}
              tools={controls}
              epoch={epoch}
              evidence={panel === 'evidence'}
            />
          )}
        </div>
      )}
      {modal && !covered && (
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
              <button
                type="button"
                className="nav"
                disabled={directory === 'waiting'}
                onClick={() => {
                  setDirectory('waiting');
                  void request<{ notified: true }>({ action: 'chooseProject' })
                    .then((v) => setDirectory(v.notified === true ? 'sent' : 'unavailable'))
                    .catch(() => setDirectory('unavailable'));
                }}
              >
                <Icon name="add" />
                {en ? 'Add local project' : '添加本机项目'}
              </button>
              <p className="muted" role="status">
                {directory === 'sent' && (en ? 'Sent to your terminal. ' : '已通知本机终端。')}
                {directory === 'unavailable' &&
                  (en ? 'Check the launcher directly. ' : '请直接查看启动终端。')}
                {en
                  ? 'In that terminal, enter pick to choose a folder or use with a trusted path. Confirm the directory, then pair a new page. This page keeps its current access.'
                  : '在启动终端输入 pick 选择目录，也可用 use 加入已信任目录。核对后为新页面配对，本页权限不变。'}
              </p>
              <button type="button" className="outline" onClick={() => void channel.lock().catch(error)}>
                <Icon name="lock" />
                {en ? 'Lock page' : '锁定页面'}
              </button>
            </>
          ) : (
            <>
              <input
                autoComplete="off"
                aria-label="Filter"
                data-search=""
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
    [binding, bind] = useState<Awaited<ReturnType<Channel['bind']>>>();
  const { hash, write } = useAddress();
  const target = access && locate(hash, access.projects);
  const project = target?.project;
  const bound = binding?.project === project ? binding : undefined;
  const navigate = useCallback(
    (view: Location, replace = false) => {
      if (bound) write(pathFor(bound.project, bound.generation, view), replace);
    },
    [bound, write],
  );
  useEffect(() => {
    document.documentElement.dataset['theme'] = dark ? 'dark' : 'light';
    document.documentElement.lang = en ? 'en' : 'zh-CN';
  }, [en, dark]);
  useEffect(() => {
    let active = true,
      connection: Channel | undefined,
      timer: number;
    const lock = (message: string) => {
      clearTimeout(timer);
      write('', true);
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
        let wait = 100,
          polls = 0;
        const poll = async () => {
          if (!connection || !active) return;
          try {
            const info = await connection.claim();
            if (!active) return;
            if (info.waiting) {
              // Only one outstanding claim. Taper off if the terminal is still waiting.
              timer = window.setTimeout(() => void poll(), wait);
              wait = Math.min(++polls < 30 ? 350 : 950, Math.ceil(wait * 1.5));
            } else accept(info);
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
  }, [write]);
  useEffect(() => {
    bind(undefined);
    if (!session || !project || !access) return;
    let live = true;
    void session
      .bind(project)
      .then((result) => {
        if (live) bind(result);
      })
      .catch(() => {
        if (live) {
          session.close();
          fail('UNAVAILABLE');
          accept(undefined);
          set(undefined);
        }
      });
    return () => {
      live = false;
    };
  }, [session, project, access]);
  useLayoutEffect(() => {
    if (bound && target?.generation === 0) navigate(home, true);
  }, [bound, target?.generation, navigate]);
  if (session && access) {
    const first = access.projects[0];
    if (!target || !project || (bound && target.generation && target.generation !== bound.generation)) {
      return (
        <main className="pair">
          <article className="pairbox">
            <Mark size={34} />
            <h1>{en ? 'This link is unavailable' : '此链接不可用'}</h1>
            <p>
              {en
                ? 'Check the project, trust revision and current host.'
                : '请核对本页的授权项目、信任修订和运行代次。'}
            </p>
            {first && (
              <button type="button" className="primary" onClick={() => write(projectPath(first), true)}>
                {en ? 'Open authorized project' : '打开授权项目'}
              </button>
            )}
          </article>
        </main>
      );
    }
    if (!bound)
      return (
        <div className="curtain" role="status">
          <Mark />
          {en ? 'Checking project access…' : '正在复核项目权限…'}
        </div>
      );
    return (
      <ProjectView
        key={project.id}
        channel={session}
        request={bound.request}
        access={access}
        project={project}
        view={target.view}
        navigate={navigate}
        select={(p) => {
          if (p.id !== project.id) write(projectPath(p));
        }}
        lang={en}
        language={() => language(!en)}
        dark={dark}
        theme={() => theme(!dark)}
      />
    );
  }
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
            <p>
              {en ? 'Before pairing again, run ' : '重新配对前，在启动终端用 '}
              <code>pages</code>
              {en
                ? ' in the launch terminal. If the old page is listed, use its full id in '
                : ' 核对旧页。若仍在列表中，用该行的完整 id 执行 '}
              <code>{en ? 'revoke PAGE_ID' : 'revoke 页面编号'}</code>
              {en
                ? ' and check the list again. The six-digit code is for pairing only.'
                : '，再查列表确认已移除。六位配对码仅用于配对。'}
            </p>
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
                <code>pick</code>
                <span>{en ? 'Choose a folder if needed' : '需要添加项目时选择目录'}</span>
              </p>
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
