import { activeMode, modeInfo, roleName } from '@omnioperator/workbench-client';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Badge,
  type Board,
  type ChatLinks,
  destinations,
  type Focus,
  parent,
  sections,
  usePage,
  useSessionSignals,
} from './board/data.js';
import { ApprovalSource, ChatStatus, Decisions, InterruptedTurns, Subnav } from './board/home.js';
import { Details, Workspace } from './board/index.js';
import { workStatus } from './board/progress.js';
import { useBuildDefaults } from './build-defaults.js';
import { appendReference } from './change-feedback.js';
import type {
  Access,
  Channel,
  SourceItem as Item,
  Project,
  Reference,
  Request,
  Run,
  Snapshot,
  Timeline,
} from './channel.js';
import type { Grant } from './chat-approval.js';
import { Collaboration, type GraphRequest } from './collaboration.js';
import { Chat } from './conversation.js';
import type { ComposerDraft } from './conversation-types.js';
import { ExternalEvents } from './external-events.js';
import { panelSemantics, useNarrow, wrapTab } from './focus.js';
import { type Bookmark, mergeTimeline } from './history.js';
import { Host, type HostServices, useHost } from './host.js';
import { Inbox, Recovery } from './inspect.js';
import { InspectorGroupLayout, MainPane, WorkspaceFrame } from './inspector-divider.js';
import { InspectorPages } from './inspector-pages.js';
import { useInspectorTabs } from './inspector-tabs.js';
import { type ModelTuning, type SessionModel, useModels, useTuning } from './model-config.js';
import { home, type Location, locate, type Page, pathFor, projectPath, useAddress } from './navigation.js';
import { usePersonalProfile } from './personal-profile.js';
import { usePreferences } from './preferences.js';
import { Diagnostics } from './privacy.js';
import { Projects } from './projects.js';
import { useBranchCreation, useChatCommands, useDelivery, useOperationReceipt } from './receipt.js';
import { conversationName } from './request-text.js';
import { ConversationMatches } from './search.js';
import { useSessionDirectory, type WorkerRow } from './session-directory.js';
import { SessionTree } from './session-tree.js';
import { ProfileMenu, SettingsOverlay, type SettingsSection } from './settings.js';
import { RailMenu } from './sidebar.js';
import { Files } from './source-files.js';
import { Confirm, describe, Icon, type IconName, Mark, Modal } from './ui.js';
import { useWorkbenchLayout } from './workspace-layout.js';

const commandsList: [Page, IconName, string, string][] = [
  ...destinations,
  ...sections.filter(([page]) => !destinations.some(([key]) => key === page)),
  ['files', 'folder', '项目源码', 'Source'],
  ['intervention', 'branch', '动态介入', 'Intervention'],
  ['recovery', 'history', '核查与恢复', 'Recovery'],
  ['team', 'arcs', '团队观察', 'Team observation'],
  ['events', 'bell', '外部委托事件', 'External events'],
];

function LaunchHelp({ en, projectId }: { en: boolean; projectId?: string | undefined }) {
  const { writeText } = useHost();
  const command = projectId ? `open ${projectId}` : 'open';
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await writeText(command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };
  return (
    <details className="launch-help" data-testid="launch-help">
      <summary>{en ? 'Other ways to open' : '其他打开方式'}</summary>
      <p>
        {en ? 'If the launch terminal is still open, enter ' : '启动终端仍在运行时输入 '}
        <code>open</code>
        {en
          ? ' to reopen the workbench. Use Copy command for this project.'
          : ' 打开完整工作台。点击「复制命令」可直接打开此项目。'}
      </p>
      <div className="launch-command">
        <code>open</code>
        <button type="button" className="outline" onClick={() => void copy()}>
          {copied ? (en ? 'Copied' : '已复制') : en ? 'Copy command' : '复制命令'}
        </button>
      </div>
      <p>
        {en ? 'If the terminal was closed, run ' : '如果启动终端已关闭，在项目目录运行 '}
        <code>pnpm start</code>
        {en ? ' from the source checkout. For an installed copy, run ' : '。安装版运行 '}
        <code>omnicode web</code>
        {en
          ? '. The launcher will open a new window without another approval.'
          : '。启动器会打开新窗口，无需再次授权。'}
      </p>
    </details>
  );
}

const transient = (e: unknown) =>
  e instanceof TypeError ||
  (e instanceof Error && (e.name === 'TimeoutError' || ['UNAVAILABLE', 'INTERRUPTED'].includes(e.message)));

function Reconnect({ en, direct, retry }: { en: boolean; direct: boolean; retry: () => void }) {
  return (
    <div className="curtain reconnect" role="status">
      <Mark size={34} />
      <h2>{en ? 'Reconnecting to your workbench' : '正在重新连接本机工作台'}</h2>
      <p>
        {en
          ? 'This window will resume automatically. Keep it open while the local service reconnects.'
          : '本机服务恢复后会自动继续，请保留此窗口，无需刷新。'}
      </p>
      <button type="button" className="outline" onClick={retry}>
        <Icon name="refresh" />
        {en ? 'Retry now' : '立即重连'}
      </button>
      {direct && <LaunchHelp en={en} />}
    </div>
  );
}

function ProjectView({
  startAtHome,
  layoutSaves,
  generation,
  channel,
  access,
  project,
  select,
  updateProjects,
  view,
  navigate,
  request,
  lang: en,
  language: setLanguage,
  dark,
  theme: setTheme,
}: {
  startAtHome: boolean;
  layoutSaves: Map<string, Promise<void>>;
  generation: number;
  channel: Channel;
  access: Access;
  project: Project;
  select: (p: Project) => void;
  updateProjects: (projects: Project[]) => void;
  view: Location;
  navigate: (view: Location, replace?: boolean) => void;
  request: Request;
  lang: boolean;
  language: (value: boolean) => void;
  dark: boolean;
  theme: (value: boolean) => void;
}) {
  const { session, page, panel, run } = view;
  const [trail, focus] = useState<Focus[]>([]);
  const [snapshot, set] = useState<Snapshot>(),
    [epoch, bump] = useState(0),
    [tick, advance] = useState(0);
  const [quote, setQuote] = useState<{ session: string; value: Reference; expired?: boolean }>();
  const attach = (value: Reference) => setQuote({ session, value });
  // Opaque page-local references cannot become a source read or a mutation by editing a fragment.
  type Position =
    | { page: 'events'; event: string }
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
    // Event links can originate inside a Worker panel. Do not copy a
    // chat-only inspector into the URL of a project-wide page.
    if (data.page === 'events') navigate({ ...home, session, page: data.page, point });
    else navigate({ ...view, page: data.page, point });
  }
  const bookmarks = useRef(new Map<string, Bookmark>()).current;
  const drafts = useRef(new Map<string, ComposerDraft>()).current;
  const [chatBusy, setChatBusy] = useState(false);
  const [composerMode, setComposerMode] = useState<Run['mode']>('ask');
  const modes = useRef(new Map<string, Run['mode']>()).current;
  const permissions = useRef(new Map<string, Grant>()).current;
  const sessionModels = useRef(new Map<string, SessionModel | null>()).current;
  // A new conversation gets its identity only after submission. Give that
  // one session the current editor, and the next blank chat a distinct key.
  const [created, setCreated] = useState<{ id: string; key: string }>();
  const editorKey = !session ? 'new:' + (created?.id ?? '') : created?.id === session ? created.key : session;
  const [, modelRevision] = useState(0);
  // Some key events in a composition have no isComposing flag. Track only
  // their originating control, never the text or the entire project.
  const [composing] = useState(() => new WeakSet<EventTarget>());
  const [threadTitle, setTitle] = useState('');
  const [reviews, available] = useState<ChatLinks>();
  // A pasted locator cannot pair a review from another conversation with this composer.
  const reviewIds = reviews?.session === session ? reviews.ids : [];
  const [modal, show] = useState<'projects' | 'search' | ''>(''),
    [query, search] = useState(''),
    [older, archive] = useState(false);
  const [online, status] = useState(true),
    [events, timeline] = useState<Timeline['events']>([]),
    [problem, warn] = useState(''),
    [navOpen, drawer] = useState(false);
  const [collapsed, hide] = useState(false),
    [localCompact, density] = useState(false),
    [covered, cover] = useState(document.hidden);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('profile');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paneSettings, setPaneSettings] = useState(false);
  const refresh = useCallback(() => {
    advance((i) => i + 1);
  }, []);
  const profile = usePreferences(project, request, channel.setup && access.mode === 'work');
  const build = useBuildDefaults(
    request,
    channel.defaults && profile.enabled,
    online && !covered ? snapshot : undefined,
    profile,
    refresh,
  );
  const personal = usePersonalProfile(request, channel.personal && profile.enabled, profile);
  const preferences = {
    ...profile,
    build,
    workMode: channel.workMode,
    budgets: channel.budgets,
    unlimitedBudget: channel.unlimitedBudget,
    externalEvents: channel.externalEvents,
    externalTasks: channel.externalTasks,
    routing: channel.routing,
  };
  const compact = preferences.value?.compact ?? localCompact;
  const language = () =>
    preferences.enabled ? void preferences.change({ language: en ? 'zh' : 'en' }) : setLanguage(!en);
  const theme = () =>
    preferences.enabled ? void preferences.change({ theme: dark ? 'light' : 'dark' }) : setTheme(!dark);
  const appearance = preferences.value?.theme;
  const locale = preferences.value?.language;
  useEffect(() => {
    if (!appearance || !locale) return;
    setLanguage(locale === 'en');
    const system = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => setTheme(appearance === 'system' ? system.matches : appearance === 'dark');
    apply();
    system.addEventListener('change', apply);
    return () => system.removeEventListener('change', apply);
  }, [appearance, locale, setLanguage, setTheme]);
  const shortcuts = useInspectorTabs();
  const [, updateBookmark] = useState(0);
  const bookmarkChanged = useCallback(() => updateBookmark((v) => v + 1), []);
  const [unavailable, markUnavailable] = useState<string>();
  const loaded = useWorkbenchLayout({
    saves: layoutSaves,
    restoreHome: useRef(startAtHome).current,
    bookmarks,
    reading: channel.reading,
    enabled: channel.layout && access.mode === 'work',
    project,
    generation,
    request,
    tabs: shortcuts,
    view,
    collapsed,
    navigate,
    hide,
    editing: () => !!quote || [...drafts.values()].some((d) => !!d.text || d.pending || d.dirty),
    failed: () =>
      warn(
        en
          ? 'Layout was not saved. Reload to use the latest project layout.'
          : '工作区布局未同步，刷新可读取项目最新布局。',
      ),
  });
  const { forget } = shortcuts;
  const inspectorOpen = page === 'chat' && !!panel;
  // Only a navigation opens a deep link. Ordinary tab changes are page-local,
  // so switching tabs cannot select a review again on a later refresh.
  const openPanel = useEffectEvent(() => {
    if (!inspectorOpen || !loaded) return;
    if (panel === 'worker' && !channel.workerThread) return navigate({ ...home, session }, true);
    if (panel && panel !== 'tabs') shortcuts.openView(panel, { session, run });
    else if (shortcuts.allTabs.length === 1) shortcuts.splitGroup('vertical', shortcuts.desk.root);
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: process the initial locator and subsequent history visits once.
  useLayoutEffect(() => openPanel(), [inspectorOpen, panel, session, run, loaded]);
  const overview = usePage(
    { request, project, generation, epoch, cursor: snapshot?.cursor ?? 0 },
    { action: 'overview' },
    !covered,
  );
  const total = overview.data?.pending ?? snapshot?.pending ?? 0;
  const { notify, onProjects } = useHost();
  useEffect(
    () =>
      onProjects?.(() => {
        if (!document.querySelector('dialog[open]')) show('projects');
      }),
    [onProjects],
  );
  const previousPending = useRef(0);
  useEffect(() => {
    if (notify && total > previousPending.current && !document.hasFocus())
      void notify('decision').catch(() => {
        /* Badges remain available without desktop notifications. */
      });
    previousPending.current = total;
  }, [total, notify]);
  const selectedApproval = usePage(
    { request, project, generation, epoch, cursor: snapshot?.cursor ?? 0 },
    { action: 'overview', session, run },
    !covered && page === 'approval' && !!run && !!session,
  );
  const [loading, load] = useState(false);
  const error = useCallback((e: unknown) => warn(describe(e, en)), [en]);

  const allow = (right: string) => online && !covered && (access.mode === 'work' || access.mode === right);
  const models = useModels(
    project,
    request,
    channel.models && allow('work') && !!snapshot,
    session,
    snapshot?.model?.revision ?? 0,
    refresh,
    channel.sessionPermissions,
    events,
  );
  const tuning = useTuning(
    editorKey,
    models,
    snapshot?.model,
    sessionModels.has(session) ? (sessionModels.get(session) ?? undefined) : models.selected,
    channel.contextPresets,
  );
  const baseControls = {
    project,
    generation,
    request,
    lang: en,
    error,
    refresh,
    allow,
    projectResults: channel.projectResults,
    teams: channel.teams,
    families: channel.families,
    budgets: channel.budgets,
    externalEvents: channel.externalEvents,
    externalTasks: channel.externalTasks,
    ...(channel.eventLinks && {
      openExternalEvent: (event: string) => remember({ page: 'events', event }),
    }),
    openBudget: () => openSettings('budget'),
    routing: channel.routing,
    workerStep: channel.workerStep,
    annotations: channel.annotations,
  };
  const directory = useSessionDirectory(
    baseControls,
    channel.directory && !covered,
    snapshot?.cursor,
    channel.directoryActivity,
  );
  const controls = {
    ...baseControls,
    ...(directory.rows && {
      mergedSessions: new Map(directory.rows.sessions.map((s) => [s.id, s.title])),
      isMerged: (id: string) => !!directory.rows?.sessions.some((row) => row.id === id && row.merged),
      workerLinked: (id: string) => !!directory.rows?.workers.some((row) => row.linked === id),
    }),
  };
  const edits = useOperationReceipt(controls);
  const scan = useOperationReceipt(controls);
  const branch = useBranchCreation(controls, session);
  const commands = useChatCommands(controls, (id) => {
    forget(id);
    sessionModels.delete(id);
    modes.delete(id);
    permissions.delete(id);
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
  const actionsButton = useRef<HTMLButtonElement>(null);
  const [actionsOpen, showActions] = useState(false);
  const returnToChat = useRef<HTMLButtonElement>(null);
  const inspector = useRef<HTMLButtonElement>(null);
  const closeInspector = useRef<HTMLButtonElement>(null);
  const lastPanel = useRef(panel);
  const menuButton = useRef<HTMLButtonElement>(null);
  const navigation = useRef<HTMLDivElement>(null);
  const { select: selectTab, unzoom } = shortcuts;
  const narrow = useNarrow(959);
  const menuOpen = narrow && navOpen;
  // Settings are modal across the workspace, even when opened by a Worker.
  const obscured = covered || settingsOpen || paneSettings || menuOpen || !!modal;
  const railHidden = narrow ? !menuOpen : collapsed;
  const hiddenBefore = useRef(railHidden);
  const railFocus = useRef(false);
  const focusOnLaunch = useRef(channel.direct && page === 'chat' && !session && !panel);
  useLayoutEffect(() => {
    const track = (e: FocusEvent) => {
      railFocus.current = navigation.current?.contains(e.target as Node) ?? false;
    };
    document.addEventListener('focusin', track);
    return () => document.removeEventListener('focusin', track);
  }, []);
  const openChat = useCallback(
    (s: string, targetRun?: string) => {
      if (!s) archive(false);
      selectTab(0);
      navigate({
        ...home,
        session: s,
        ...(targetRun && { run: targetRun }),
        panel: inspectorOpen ? 'tabs' : undefined,
      });
      drawer(false);
      show('');
    },
    [navigate, selectTab, inspectorOpen],
  );
  function addReference(ref: Reference, origin = session) {
    const value = appendReference(quote?.value, ref, en, warn);
    if (!value) return false;
    setQuote({ session: origin, value });
    if (page !== 'chat' || origin !== session) openChat(origin);
    else shortcuts.select(0);
    return true;
  }
  // Only the original visit may follow a branch or leave an archived chat. A user can open and
  // dismiss an overlay before a reply arrives, leaving the same URL.
  const visit = useRef(0);
  const eventVisit = useRef<AbortController | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each committed navigation ends the preceding visit.
  useLayoutEffect(() => {
    return () => {
      eventVisit.current?.abort();
      visit.current++;
    };
  }, [session, page, panel, run, menuOpen, modal, covered, project.id, project.trust, generation]);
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
    modes.delete(session);
    sessionModels.delete(session);
    permissions.delete(session);
    bookmarks.delete(session);
    markUnavailable(session);
    setTitle('');
    available(undefined);
    setQuote(undefined);
    timeline([]);
  }, [drafts, modes, sessionModels, permissions, bookmarks, session]);
  // A recovery link targets the main thread even while tabs are open.
  // A review deep link targets its own pane and must not scroll the thread on close.
  const threadRun = !panel || panel === 'tabs' ? run : '';
  const hideInspector = useCallback(() => {
    unzoom();
    navigate({ ...home, session, run: threadRun });
  }, [navigate, session, threadRun, unzoom]);
  const showInspector = () => navigate({ ...home, session, run: threadRun, panel: 'tabs' });
  const route = (v: Page) => {
    if (
      page === 'chat' &&
      (v === 'tree' ||
        v === 'agents' ||
        v === 'results' ||
        v === 'activity' ||
        v === 'approval' ||
        v === 'collaboration')
    ) {
      drawer(false);
      show('');
      focus([]);
      shortcuts.openView(v === 'tree' ? 'tasks' : v === 'collaboration' ? 'agents' : v, { session, run: '' });
      showInspector();
      return;
    }
    if (v === 'collaboration' && page !== 'agents' && page !== 'intervention') v = 'agents';
    focus([]);
    navigate({
      ...view,
      page: v,
      point: undefined,
      ...(v !== 'chat' ? { panel: undefined, run: '' } : {}),
    });
    drawer(false);
    show('');
  };
  const projectPicker = (go: (page: Page) => void, embedded = false) => (
    <Projects
      access={access}
      channel={channel}
      request={request}
      project={project}
      snapshot={snapshot}
      en={en}
      route={go}
      settings={() => {
        show('');
        openSettings('project');
      }}
      update={updateProjects}
      select={(next) => {
        if (!embedded) show('');
        if (next.id !== project.id) select(next);
      }}
      edited={() =>
        !!quote ||
        shortcuts.edited() ||
        branch.entries.size > 0 ||
        !!commands.entries.length ||
        decisions.entries.size > 0 ||
        directory.receipt.busy ||
        edits.busy ||
        scan.busy ||
        delivery.busy ||
        [...drafts.values()].some((draft) => draft.text.length > 0 || !!draft.pending)
      }
    />
  );
  const openSettings = (section: SettingsSection = 'profile') => {
    setSettingsSection(section);
    setSettingsOpen(true);
  };
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const setSessionModel = useCallback(
    (id: SessionModel | undefined) => {
      permissions.delete(session);
      sessionModels.set(session, id ?? null);
      modelRevision((value) => value + 1);
    },
    [session, sessionModels, permissions],
  );
  function enterCreated(target: string, acceptedTitle?: string) {
    if (session || !target) return;
    const pending = sessionModels.get('');
    if (pending !== undefined && !sessionModels.has(target)) sessionModels.set(target, pending);
    sessionModels.delete('');
    const mode = modes.get('');
    if (mode && !modes.has(target)) modes.set(target, mode);
    modes.delete('');
    // A delayed receipt may refer to a session already visited and edited.
    // Never replace that editor's draft or use this shortcut for a refusal.
    if (acceptedTitle && !drafts.has(target) && !bookmarks.has(target)) {
      setCreated({ id: target, key: editorKey });
      setTitle(acceptedTitle);
      navigate({ ...view, session: target });
    } else openChat(target);
  }
  const board: Board | undefined = snapshot
    ? {
        recovery: channel.recovery,
        project,
        generation,
        request,
        epoch,
        cursor: snapshot.cursor,
        snapshot,
        en,
        name: project.name,
        page,
        session,
        run,
        overview: overview.data,
        ...(page === 'chat' &&
          reviews?.session === session &&
          reviews.cursor === snapshot.cursor && { prompt: reviews.prompt, topics: reviews.topics }),
        folders: () => show('projects'),
        ...(channel.workerThread && {
          worker: (target) => {
            shortcuts.openView('worker', target);
            navigate({ ...home, session: target.session, panel: 'tabs' });
          },
        }),
        inspect: ({ run, session, task, tab }) =>
          focus((history) => [
            ...history.slice(-15),
            { run, session, ...(task ? { task } : {}), ...(tab !== undefined ? { tab } : {}) },
          ]),
        open: (next, source) => {
          focus([]);
          if (source) navigate({ ...home, page: next, session: source.session, run: source.run });
          else route(next);
        },
      }
    : undefined;
  const target = trail.at(-1);
  const boardPage = sections.some(([p]) => p === page) || page === 'team';
  const previousSession = useRef(session);
  const previousEditor = useRef(editorKey);
  const mounted = useRef(false);
  const pinFirst = channel.sessionOptions;
  const selectedState = snapshot?.items.find((row) => row.id === session)?.state;
  // A restored conversation leaves the archive. Keep it visible in the
  // rail without overriding a later manual switch back to archived chats.
  useLayoutEffect(() => {
    if (selectedState === 'open') archive(false);
  }, [selectedState]);
  useEffect(() => {
    if (covered) focus([]);
  }, [covered]);
  useLayoutEffect(() => {
    const continuing = previousSession.current !== session && previousEditor.current === editorKey;
    previousEditor.current = editorKey;
    if (previousSession.current !== session) {
      previousSession.current = session;
      last.current = undefined;
      ack(0);
      if (!continuing) setTitle('');
      setQuote((current) => (current?.session === session ? current : undefined));
      timeline([]);
    }
    drawer(false);
    show('');
    showActions(false);
    for (const d of document.querySelectorAll('dialog[open]')) d.dispatchEvent(new Event('cancel'));
    document.querySelector('.body')?.scrollTo(0, 0);
    if (!continuing) {
      if (!panel && lastPanel.current && page === 'chat') inspector.current?.focus();
      else if (panel && page === 'chat')
        document
          .querySelector<HTMLButtonElement>('.inspector-group[data-active=true] .tabs .active')
          ?.focus();
      else if (mounted.current || (page !== 'board' && !focusOnLaunch.current))
        heading.current?.focus({ preventScroll: true });
    }
    mounted.current = true;
    lastPanel.current = panel;
  }, [page, session, panel, editorKey]);
  useLayoutEffect(() => {
    if (!focusOnLaunch.current || !snapshot) return;
    focusOnLaunch.current = false;
    if (
      !narrow &&
      !covered &&
      !modal &&
      !settingsOpen &&
      !document.hidden &&
      page === 'chat' &&
      !session &&
      !panel &&
      document.activeElement === document.body
    )
      document
        .querySelector<HTMLTextAreaElement>('main .thread .composer textarea')
        ?.focus({ preventScroll: true });
  }, [snapshot, narrow, covered, modal, settingsOpen, page, session, panel]);
  useLayoutEffect(() => {
    if (!narrow && navOpen) drawer(false);
    if (covered || modal) return;
    const active = document.activeElement;
    if (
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
  }, [menuOpen, narrow, railHidden, covered, navOpen, modal]);
  // Native modal dialogs live above the page's stacking contexts. A
  // disconnected page must discard them before painting the privacy cover.
  useLayoutEffect(() => {
    if (!covered) return;
    showActions(false);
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
      if (menuOpen) wrapTab(e, navigation.current);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        show('search');
      }
      if (e.key === 'Escape') {
        if (menuOpen) drawer(false);
        else if (page === 'chat' && panel) {
          if (shortcuts.desk.zoom) unzoom();
          else hideInspector();
        }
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
    // Returning from the back/forward cache does not consistently emit a
    // visibilitychange event in every browser. Treat pageshow as another
    // recovery boundary so the restored window performs an authenticated
    // read before showing its previous content again.
    window.addEventListener('pageshow', visible);
    window.addEventListener('offline', visible);
    window.addEventListener('online', visible);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pageshow', visible);
      window.removeEventListener('offline', visible);
      window.removeEventListener('online', visible);
    };
  }, [refresh, menuOpen, page, panel, hideInspector, covered, composing, shortcuts.desk.zoom, unzoom]);
  const readSnapshot = useCallback(
    () =>
      request<Snapshot>({
        action: 'snapshot',
        after: 0,
        watermark: 0,
        ...(pinFirst && { pinFirst }),
      }),
    [request, pinFirst],
  );
  const publishSnapshot = useCallback(
    (next: Snapshot) => {
      // A slower read must never roll a newer view back.
      if (next.cursor < known.current) return;
      known.current = next.cursor;
      refreshed.current = tick;
      set((s) =>
        s && s.cursor === next.cursor && s.items.length > next.items.length
          ? { ...next, items: s.items, next: s.next }
          : next,
      );
      bump((i) => i + 1);
    },
    [tick],
  );
  // A tool may advance the project between the snapshot and the overview.
  // Read the head separately if the event stream falls behind, including
  // between batches when no Worker is running. Keep draining it for clears.
  const [retried, retryAt] = useState<number>();
  const cursor = snapshot?.cursor;
  const resyncing = overview.error === 'CONFLICT' && cursor !== undefined && retried !== cursor;
  const behind = cursor !== undefined && cursor > synced;
  useEffect(() => {
    if (covered || !online || (!resyncing && !behind)) return;
    let live = true;
    let timer: number;
    const probe = async () => {
      if (!live || document.hidden) return;
      try {
        const next = await readSnapshot();
        if (!live || document.hidden) return;
        // Retry an overview only once at any given cursor. A persistent
        // conflict is an actual failure and retains the manual refresh.
        if (resyncing) retryAt(cursor);
        if (resyncing || next.cursor > known.current) publishSnapshot(next);
        else timer = window.setTimeout(probe, 650);
      } catch {
        if (live && resyncing) retryAt(cursor);
        // The authenticated feed owns disconnection and recovery.
      }
    };
    timer = window.setTimeout(probe, resyncing ? 120 : 650);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [resyncing, behind, cursor, covered, online, readSnapshot, publishSnapshot]);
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
      const snapshot = await readSnapshot();
      if (live) publishSnapshot(snapshot);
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
          session !== unavailable &&
          result.events.some((e) => e.session === session && e.kind !== 'conversation.cleared') &&
          !result.events.some((e) => e.kind === 'conversation.cleared' && e.session === session)
            ? await request<Timeline>({ action: 'events', after, session }).catch((reason) => {
                // A clear may arrive between global and conversation reads.
                if (!(reason instanceof Error) || reason.message !== 'DENIED') throw reason;
                if (live) missing();
                return undefined;
              })
            : undefined;
        if (!live) return;
        // A current snapshot already includes earlier batches. Don't refetch all
        // projections for every 16 records when resuming a slow reader.
        if (result.cursor > known.current) await read();
        if (!live) return;
        if (result.events.length) {
          for (const event of result.events)
            if (event.kind === 'conversation.cleared' && event.session) {
              forget(event.session);
              permissions.delete(event.session);
              modes.delete(event.session);
              sessionModels.delete(event.session);
              drafts.delete(event.session);
              bookmarks.delete(event.session);
            }
          const clear = result.events.some((e) => e.kind === 'conversation.cleared' && e.session === session);
          if (clear) {
            missing();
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
        if (!transient(e)) error(e);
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
  }, [
    request,
    tick,
    session,
    error,
    missing,
    unavailable,
    drafts,
    bookmarks,
    modes,
    sessionModels,
    permissions,
    forget,
    readSnapshot,
    publishSnapshot,
  ]);
  const more = async () => {
    if (!snapshot || snapshot.next === null || loading) return;
    load(true);
    try {
      const older = await request<Snapshot>({
        action: 'snapshot',
        ...(pinFirst && { pinFirst }),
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
  const conversation = page === 'chat';
  const activeGoal = snapshot?.items.find(
    (s) => s.id === overview.data?.items[0]?.session && s.state !== 'cleared',
  );
  const title =
    page === 'chat'
      ? active
        ? conversationName(active, en)
        : session
          ? threadTitle
          : en
            ? 'New conversation'
            : '新对话'
      : commandsList.find(([key]) => key === page)?.[en ? 3 : 2];
  const list = snapshot?.items.filter((x) => x.state === (older ? 'archived' : 'open')) ?? [];
  const signals = useSessionSignals(request, overview.data, en);
  const openWorkers = shortcuts.allTabs.flatMap((tab) => {
    const place = tab.path[tab.at];
    if (place?.page !== 'worker' || !place.source || place.cleared) return [];
    return [{ tab, place, source: place.source }];
  });
  function workerTab(w: WorkerRow) {
    return openWorkers.find(
      ({ place, source }) =>
        !!(w.linked && place.workerSession === w.linked) ||
        (source.session === w.session &&
          source.run === w.run &&
          !!source.reviewer === (w.role === 'reviewer') &&
          (!w.workerId || (source.workerId ?? place.memberId) === w.workerId)),
    );
  }
  function openWorker(w: WorkerRow) {
    const found = workerTab(w);
    if (found) focusWorker(found.tab.id);
    else
      shortcuts.openView('worker', {
        session: w.session,
        run: w.run,
        ...(w.workerId && { workerId: w.workerId }),
        ...(w.role === 'reviewer' && { reviewer: true }),
      });
    if (page !== 'chat') navigate({ ...home, session: w.group ?? session, panel: 'tabs' });
    else if (!inspectorOpen || panel !== 'tabs') showInspector();
    drawer(false);
  }
  async function openEventChat(id: string, workerId?: string | null, targetRun?: string) {
    eventVisit.current?.abort();
    // Dedicated report sessions have no development roster.
    if (workerId === undefined || workerId === id) return openChat(id, targetRun);
    const original = visit.current;
    const controller = new AbortController();
    eventVisit.current = controller;
    try {
      const worker = await directory.eventRecipient(workerId, id, controller.signal);
      if (controller.signal.aborted || original !== visit.current) return;
      if (!worker) throw Error('CONFLICT');
      if (typeof worker === 'string') openChat(worker);
      else openWorker(worker);
    } catch (e) {
      if (!controller.signal.aborted && original === visit.current) error(e);
    }
  }
  function focusWorker(id: number) {
    shortcuts.select(id);
    if (!inspectorOpen || panel !== 'tabs') showInspector();
    drawer(false);
  }
  const button = ([target, icon, zh, eng]: (typeof commandsList)[number], rail = false) => (
    <button
      key={target}
      type="button"
      aria-current={(rail ? parent(page) : page) === target ? 'page' : undefined}
      className={'nav ' + ((rail ? parent(page) : page) === target ? 'selected' : '')}
      onClick={() => route(target)}
    >
      <Icon name={icon} />
      {en ? eng : zh}
      {(target === 'approval' || rail) && total > 0 && (
        <b className="badge" aria-hidden={rail || undefined}>
          {total}
        </b>
      )}
    </button>
  );
  const newConversation = () => {
    openChat('');
    requestAnimationFrame(() => {
      if (/\/c\/new(?:\/tabs\/none)?$/.test(window.location.hash) && !document.hidden)
        document
          .querySelector<HTMLTextAreaElement>('main .composer textarea')
          ?.focus({ preventScroll: true });
    });
  };
  const folderButton = (
    <div className="project-row">
      <button
        type="button"
        className="project"
        aria-haspopup="dialog"
        title={en ? 'Open or switch projects' : '打开或切换项目'}
        onClick={() => show('projects')}
      >
        <span className="cube">
          <Icon name="folder" size={19} />
        </span>
        <span>
          <b>{project.name}</b>
          <small>
            {en ? 'Projects & folders' : '工作目录 · 切换项目'}
            {access.projects.length > 1 && ' (' + access.projects.length + ')'}
          </small>
        </span>
      </button>
      <RailMenu
        en={en}
        label={en ? 'Project actions' : '项目操作'}
        items={[
          {
            icon: 'folder',
            name: en ? 'Open or switch projects' : '打开或切换项目',
            run: () => show('projects'),
          },
          { icon: 'code', name: en ? 'Browse project files' : '浏览项目文件', run: () => route('files') },
          {
            icon: older ? 'history' : 'archive',
            name: older
              ? en
                ? 'Recent conversations'
                : '最近会话'
              : en
                ? 'Archived conversations'
                : '已归档会话',
            run: () => archive(!older),
          },
        ]}
      />
      <button
        type="button"
        className="project-new"
        title={en ? 'New conversation' : '新建会话'}
        aria-label={en ? 'New conversation in this project' : '在当前项目新建会话'}
        onClick={newConversation}
      >
        <Icon name="compose" size={17} />
      </button>
    </div>
  );
  function renderSettings(editor: ModelTuning, section: SettingsSection, close: () => void) {
    return (
      <SettingsOverlay
        terminalSettings={channel.terminalSettings}
        connection={
          snapshot && (
            <div className="settings-section">
              <h2>{en ? 'Local connection' : '本机连接'}</h2>
              <div className="settings-card project-connection">
                <p className="connection-summary" data-scope={access.mode}>
                  {project.name} ·{' '}
                  {synced >= snapshot.cursor ? (en ? 'Up to date' : '已同步') : en ? 'Syncing…' : '正在同步…'}
                </p>
                <details className="connection-settings">
                  <summary>{en ? 'Connection settings' : '连接管理'}</summary>
                  <p>
                    {channel.direct
                      ? en
                        ? 'This browser reconnects at the local address while the launcher runs. Disconnect to stop automatic access.'
                        : '启动器运行期间，用这个浏览器再次打开本机地址会自动连接。主动断开可停用自动连接。'
                      : en
                        ? 'Disconnect to end access in this window.'
                        : '可在此结束本窗口的访问。'}
                  </p>
                  <Confirm
                    label={en ? 'Disconnect this window' : '断开此窗口'}
                    title={en ? 'End access in this window?' : '要断开此窗口吗？'}
                    run={() => channel.lock().catch(error)}
                  >
                    <p>
                      {en
                        ? 'Unsaved edits may be lost. Running tasks and other windows will continue. You will need to confirm access again.'
                        : '未保存的输入可能丢失。正在执行的任务和其他窗口不受影响。再次连接时需要重新确认。'}
                    </p>
                  </Confirm>
                </details>

                <Diagnostics tools={controls} epoch={epoch} snapshot={snapshot} synced={synced} />
                <button
                  type="button"
                  className="outline"
                  onClick={() => {
                    close();
                    route('recovery');
                  }}
                >
                  <Icon name="history" />
                  {en ? 'Recovery' : '核查与恢复'}
                </button>
              </div>
            </div>
          )
        }
        compact={compact}
        density={() => density(!compact)}
        tuning={editor}
        personal={personal}
        project={project}
        en={en}
        dark={dark}
        request={controls.request}
        usage={snapshot?.usage}
        models={models}
        snapshotModel={snapshot?.model ?? null}
        language={language}
        theme={theme}
        preferences={preferences}
        folders={() => {
          close();
          show('projects');
        }}
        refresh={refresh}
        initialSection={section}
        close={close}
      />
    );
  }
  const searchButton = (
    <button type="button" title="Ctrl / ⌘ K" aria-label="Search" onClick={() => show('search')}>
      <Icon name="search" />
    </button>
  );
  return (
    <div
      onCompositionStartCapture={(e) => composing.add(e.target)}
      onCompositionEndCapture={(e) => composing.delete(e.target)}
      onBlurCapture={(e) => composing.delete(e.target)}
      className={
        'shell ' +
        (conversation ? 'conversation-view ' : '') +
        (compact ? 'compact ' : '') +
        (menuOpen ? 'drawer ' : '') +
        (collapsed ? 'collapsed ' : '') +
        (panel && page === 'chat' ? 'side' : '')
      }
    >
      {covered && !online && <Reconnect en={en} direct={channel.direct} retry={refresh} />}
      {covered && online && (
        <div className="curtain" role="status">
          <Mark />
          {en ? 'Checking page access…' : '正在复核页面权限…'}
          <button type="button" onClick={refresh}>
            {en ? 'Retry' : '重连'}
          </button>
        </div>
      )}
      {menuOpen && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          className="scrim"
          onClick={() => drawer(false)}
        />
      )}
      <div
        id="projects-nav"
        {...panelSemantics(en ? 'Project navigation' : '项目导航', 'navigation', menuOpen)}
        ref={navigation}
        className="rail"
        inert={covered || railHidden}
      >
        <header className="brand">
          <strong>OmniOperatorCode</strong>
          {searchButton}
          <button
            type="button"
            aria-label="Collapse"
            title={en ? 'Collapse sidebar' : '收起侧栏'}
            onClick={() => {
              if (!narrow) hide(true);
              drawer(false);
            }}
          >
            <Icon name="panel" />
          </button>
        </header>
        <div className="bar actions">
          <button type="button" className="new" onClick={newConversation}>
            <Icon name="compose" size={16} />
            {en ? 'New conversation' : '新建会话'}
          </button>
        </div>
        <div className="links">
          {button(['board', 'board', '工作台', 'Workbench'], true)}
          {channel.externalEvents && button(['events', 'bell', '外部委托事件', 'External events'])}
        </div>
        <div className="bar label">
          <b>{older ? (en ? 'Archived' : '已归档') : en ? 'Project' : '项目'}</b>
          <button type="button" onClick={() => archive(!older)}>
            {older ? (en ? 'Recent' : '最近') : en ? 'Archive' : '归档'}
          </button>
        </div>
        {folderButton}
        <div className="sessions">
          <SessionTree
            directory={directory}
            tools={controls}
            options={{ commands, branch, followChat, sessionOptions: channel.sessionOptions }}
            covered={covered}
            older={older}
            signals={signals}
            recent={overview.data?.items ?? []}
            fallback={list}
            active={page === 'chat' ? session : ''}
            open={openChat}
            busy={(id) => (session === id && chatBusy) || !!drafts.get(id)?.pending}
            currentWorker={(w) => {
              const found = workerTab(w);
              return (
                !!found &&
                inspectorOpen &&
                shortcuts.groups.some((g) => g.id === shortcuts.activeGroup && g.current?.id === found.tab.id)
              );
            }}
            openWorker={openWorker}
          />
          {!directory.rows && snapshot?.next != null && (
            <button type="button" onClick={() => void more()} disabled={loading}>
              {en ? 'More' : '加载更多'}
            </button>
          )}
        </div>
        <footer>
          {!online && (
            <div className="nav muted" role="status">
              <span className="dot offline" />
              {en ? 'Reconnecting' : '正在重连'}
            </div>
          )}
          <ProfileMenu en={en} profile={personal.value} openSettings={openSettings} />
          <button
            type="button"
            title={en ? 'Settings' : '设置'}
            aria-label={en ? 'Open settings' : '打开设置'}
            onClick={() => openSettings('chat')}
          >
            <Icon name="settings" size={17} />
          </button>
        </footer>
      </div>
      <WorkspaceFrame workspace={shortcuts} visible={inspectorOpen} blocked={covered || menuOpen} en={en}>
        <MainPane workspace={shortcuts} blocked={covered || menuOpen} synced={synced}>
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
            {page === 'approval' && (
              <button
                type="button"
                ref={returnToChat}
                title={en ? 'Chat' : '会话'}
                aria-label="Chat"
                onClick={() => route('chat')}
              >
                <Icon name="chat" />
              </button>
            )}
            {conversation && (
              <button
                type="button"
                className="chat-project"
                onClick={() => show('projects')}
                title={project.name}
                aria-label={(en ? 'Switch project · ' : '切换项目 · ') + project.name}
              >
                <Icon name="folder" size={16} />
              </button>
            )}
            {conversation && (
              <span
                className="chat-owner"
                data-measure={roleName('work', en)}
                title={modeInfo[activeMode(composerMode)][en ? 1 : 0]}
              >
                <span>{roleName(composerMode, en)}</span>
              </span>
            )}
            <b tabIndex={-1} ref={heading} title={title}>
              {title}
            </b>
            {conversation && session && (
              <button
                type="button"
                ref={actionsButton}
                className="session-trigger"
                aria-label={en ? 'Conversation actions' : '会话操作'}
                title={en ? 'Conversation actions' : '会话操作'}
                aria-haspopup="menu"
                aria-expanded={actionsOpen}
                aria-controls={actionsOpen ? 'session-actions' : undefined}
                onClick={() => showActions((v) => !v)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    showActions(true);
                  }
                }}
              >
                <Icon name="down" size={13} />
              </button>
            )}
            {!conversation && (
              <>
                <button
                  type="button"
                  className="wb-project"
                  onClick={() => show('projects')}
                  title={project.name}
                >
                  <Icon name="folder" size={15} />
                  <span>{project.name}</span>
                </button>
                <span className="wb-phase">
                  <small>
                    <span className="dot" />{' '}
                    {online ? (en ? 'Connected' : '已连接') : en ? 'Offline' : '离线'}
                  </small>
                  {page === 'board' && overview.data?.items[0] && (
                    <>
                      <Badge state={workStatus(overview.data.items[0], undefined, overview.data)} en={en} />
                      <small className="wb-goal">{activeGoal && conversationName(activeGoal, en)}</small>
                    </>
                  )}
                </span>
              </>
            )}
            {board && conversation && session && session !== unavailable && !covered && (
              <ChatStatus
                main={composerMode === 'build'}
                c={{
                  ...board,
                  run: threadRun,
                  open: (next, link) => {
                    if (link && (next === 'tree' || next === 'results')) {
                      if (next === 'results' && !reviewIds.includes(link.run))
                        shortcuts.visit('results', { session: link.session, run: link.run }, true);
                      else
                        shortcuts.openView(next === 'tree' ? 'tasks' : 'changes', {
                          session: link.session,
                          run: next === 'tree' ? '' : link.run,
                        });
                      showInspector();
                    } else board.open(next, link);
                  },
                }}
              />
            )}
            <span className="spacer" />
            <label className="wb-scope" title={en ? 'View scope' : '视图范围'}>
              <Icon name={page === 'team' ? 'arcs' : 'person'} size={15} />
              <select
                autoComplete="off"
                aria-label={en ? 'View scope' : '视图范围'}
                value={page === 'team' ? 'team' : 'project'}
                onChange={(e) => route(e.target.value === 'team' ? 'team' : 'board')}
              >
                <option value="project">{en ? 'My work' : '我的工作'}</option>
                <option value="team">{en ? 'Team view' : '团队观察'}</option>
              </select>
            </label>
            <button
              type="button"
              className="wb-key"
              aria-label={en ? 'Commands' : '命令面板'}
              title={en ? 'Commands (⌘ / Ctrl K)' : '命令面板 (⌘ / Ctrl K)'}
              onClick={() => show('search')}
            >
              <Icon name="search" />
              <kbd>⌘ K</kbd>
            </button>
            {page !== 'approval' && (
              <button
                type="button"
                aria-label={(en ? 'Pending items ' : '待处理事项 ') + total}
                title={en ? 'Pending items' : '待处理事项'}
                className={total ? 'alert' : 'wb-none'}
                onClick={() => route('approval')}
              >
                <Icon name="bell" />
                {total || null}
              </button>
            )}
            <button
              type="button"
              title={en ? 'Refresh' : '刷新'}
              aria-label="Refresh"
              onClick={() => {
                warn('');
                refresh();
              }}
            >
              <Icon name="refresh" />
            </button>
            <button type="button" aria-label="Theme" title={en ? 'Change theme' : '切换主题'} onClick={theme}>
              <Icon name={dark ? 'sun' : 'moon'} />
            </button>
            {page === 'chat' && (
              <button
                type="button"
                ref={inspector}
                aria-label="Inspector"
                title={panel ? (en ? 'Hide side panel' : '收起右栏') : en ? 'Show side panel' : '展开右栏'}
                aria-expanded={!!panel}
                aria-controls={panel ? 'inspector' : undefined}
                aria-pressed={!!panel}
                onClick={panel ? hideInspector : showInspector}
              >
                <Icon name="panel" />
                <span className="desktop">{en ? 'Inspector' : '详情'}</span>
              </button>
            )}
          </header>
          {overview.error && !resyncing && (
            <div className="wrap warning" role="alert">
              {en ? 'Overview not synced.' : '工作台未同步。'}
              <button type="button" onClick={refresh}>
                {en ? 'Refresh' : '刷新数据'}
              </button>
            </div>
          )}
          {board && ['files', 'recovery', 'collaboration', 'intervention'].includes(page) && (
            <Subnav c={board} />
          )}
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
                      clearSession: en ? 'Clear' : '清除',
                      pinSession: en ? 'Change pin' : '更改会话置顶',
                      renameSession: en ? 'Rename' : '重命名',
                    }[command.action === 'change' ? command.state : command.action]
                  : {
                      pause: en ? 'Pause' : '暂停',
                      resume: en ? 'Resume' : '继续',
                      cancel: en ? 'Cancel run' : '取消运行',
                    }[command.command];
                return (
                  <div
                    className="wrap warning"
                    key={entry.key}
                    data-intent={entry.key}
                    data-testid="command-receipt"
                  >
                    <span>
                      {label} ·{' '}
                      {phase === 'unresolved'
                        ? en
                          ? 'Still unconfirmed'
                          : '仍待核查'
                        : en
                          ? 'Reply unconfirmed'
                          : '回信待核查'}
                    </span>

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
          {snapshot && board && (
            <div className={page === 'chat' ? 'body talk' : page === 'approval' ? 'body inbox' : 'body'}>
              {boardPage && !covered && (
                <Workspace
                  key={page === 'results' ? page + run : page}
                  c={board}
                  channel={channel}
                  access={access}
                  tools={controls}
                  delivery={delivery}
                  attach={addReference}
                />
              )}
              {page === 'approval' && !covered && <Decisions c={board} />}
              <div hidden={page !== 'chat'} className="thread">
                {session && unavailable === session ? (
                  <div className="empty" role="alert">
                    <p>{en ? 'This conversation is unavailable.' : '会话已清除或不可访问。'}</p>
                    <button type="button" className="outline" onClick={() => openChat('')}>
                      {en ? 'New conversation' : '新建会话'}
                    </button>
                  </div>
                ) : (
                  (loaded || !session) && (
                    <Chat
                      replyFiles={channel.replyFile && !covered}
                      openReplyFile={(kind, index, item) => {
                        shortcuts.openFile(kind, index, item);
                        if (!panel) showInspector();
                      }}
                      turnPreview={channel.turnPreview}
                      longTurns={channel.longTurns}
                      projectResults={channel.projectResults}
                      key={editorKey}
                      active={page === 'chat'}
                      obscured={obscured}
                      build={build}
                      workMode={channel.workMode}
                      onMode={setComposerMode}
                      onBusy={setChatBusy}
                      defaultMode={preferences.value?.mode ?? 'build'}
                      defaultPermission={preferences.value?.permission ?? 'ask'}
                      defaultFollowUp={preferences.value?.followUp ?? 'queue'}
                      sendKey={preferences.value?.send ?? 'enter'}
                      recovery={channel.recovery}
                      targetRun={channel.recovery && page === 'chat' ? threadRun : ''}
                      releaseTarget={() => {
                        if (
                          window.location.hash.endsWith(
                            '/c/' + session + '/' + (panel ?? 'closed') + '/' + threadRun,
                          )
                        )
                          navigate({ ...view, run: '' }, true);
                      }}
                      environment={() => openSettings('environment')}
                      preserveComposer={created?.id === session && editorKey === created.key}
                      menu={{
                        trigger: actionsButton,
                        open: conversation && actionsOpen,
                        toggle: showActions,
                      }}
                      direct={channel.models}
                      permissions={permissions}
                      modes={modes}
                      drafts={drafts}
                      branch={branch}
                      followChat={followChat}
                      commands={commands}
                      delivery={delivery}
                      bookmarks={bookmarks}
                      bookmarkChanged={bookmarkChanged}
                      unavailable={missing}
                      title={setTitle}
                      reviews={available}
                      session={session}
                      epoch={epoch}
                      snapshot={snapshot}
                      tools={controls}
                      events={events}
                      editFeedback={attach}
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
                      openDelegated={(id) => void openEventChat(id, null)}
                      projects={() => show('projects')}
                      files={() => {
                        shortcuts.visit('files', undefined, !!shortcuts.current?.path.length);
                        showInspector();
                      }}
                      connectModel={() => openSettings('providers')}
                      models={models}
                      tuning={tuning}
                      setModelSelection={setSessionModel}
                      enterCreated={enterCreated}
                      inbox={() => route('approval')}
                      openTeam={(run, members) => {
                        shortcuts.openTeam(session, run, members);
                        showInspector();
                      }}
                      worker={
                        channel.workerThread
                          ? (id, reviewer, workerId) => {
                              if (workerId) {
                                shortcuts.openView('worker', { session, run: id, workerId });
                                if (!panel) showInspector();
                              } else if (reviewer) {
                                shortcuts.openView('worker', { session, run: id, reviewer: true });
                                if (!panel) showInspector();
                              } else if (panel === 'worker' && run === id)
                                shortcuts.openView('worker', { session, run: id });
                              else navigate({ ...home, session, run: id, panel: 'worker' });
                            }
                          : undefined
                      }
                      inspect={(id) => {
                        if (threadRun) {
                          shortcuts.openView('changes', { session, run: id });
                          if (!panel) showInspector();
                        } else if (panel === 'changes' && id === run)
                          shortcuts.openView('changes', { session, run: id });
                        else navigate({ ...view, run: id, panel: 'changes' });
                      }}
                    />
                  )
                )}
              </div>
              {page === 'files' && (
                <Files
                  projects={() => show('projects')}
                  scan={scan}
                  key={snapshot.index}
                  index={snapshot.index}
                  file={
                    location?.page === 'files' && location.index === snapshot.index
                      ? location.item
                      : undefined
                  }
                  expired={!!view.point && (location?.page !== 'files' || location.index !== snapshot.index)}
                  open={(item) => remember(item ? { page: 'files', index: snapshot.index, item } : undefined)}
                  tools={controls}
                  attach={addReference}
                />
              )}
              {page === 'events' && !channel.externalEvents && (
                <p className="empty">
                  {en ? 'Open this project from the local workbench.' : '请从本机工作台打开项目。'}
                </p>
              )}
              {page === 'events' && channel.externalEvents && !covered && (
                <ExternalEvents
                  expanded={channel.eventSearch}
                  communityEvents={channel.communityEvents}
                  taskActions={channel.externalTasks === true}
                  key={project.id + ':' + project.trust}
                  clearEvent={() => navigate({ ...view, point: undefined }, true)}
                  event={view.point ? (location?.page === 'events' ? location.event : '') : undefined}
                  directory={directory.rows}
                  openChat={openEventChat}
                  cursor={snapshot.cursor}
                  request={request}
                  project={project}
                  generation={generation}
                  epoch={epoch}
                  en={en}
                  session={session}
                  refresh={refresh}
                />
              )}
              {page === 'approval' &&
                !covered &&
                (!run || selectedApproval.data || selectedApproval.error) && (
                  <Inbox
                    cursor={snapshot.cursor}
                    source={(id: string) => <ApprovalSource c={board} id={id} />}
                    {...(run ? { initial: selectedApproval.data?.items[0]?.approval ?? 0 } : {})}
                    key={run + ':' + (selectedApproval.data?.items[0]?.approval ?? 0)}
                    tools={controls}
                    epoch={epoch}
                    decisions={decisions}
                    returnToChat={returnToChat}
                  />
                )}
              {!covered && page === 'approval' && <InterruptedTurns c={board} />}
              {page === 'recovery' && (
                <Recovery
                  tools={controls}
                  epoch={epoch}
                  delivery={delivery}
                  board={board}
                  selected={run ? { session, run } : undefined}
                  openChat={(session, id) => navigate({ ...home, session, run: id })}
                />
              )}
              {(page === 'collaboration' || page === 'intervention') && (
                <Collaboration
                  edits={edits}
                  key={page + (view.point ?? '')}
                  initial={
                    page === 'intervention'
                      ? 'pending'
                      : location?.page === 'collaboration'
                        ? 'graph'
                        : 'list'
                  }
                  start={location?.page === 'collaboration' ? location.query : undefined}
                  expired={!!view.point && location?.page !== 'collaboration'}
                  locate={(query) => remember({ page: 'collaboration', query })}
                  tools={controls}
                  session={session}
                />
              )}
            </div>
          )}
          {board && (
            <nav className="wb-bottom" aria-label={en ? 'Quick navigation' : '底部导航'}>
              {destinations
                .filter(([p]) => ['board', 'chat', 'approval'].includes(p))
                .map((row) => button(row))}
            </nav>
          )}
        </MainPane>
        {board && (
          <InspectorGroupLayout
            workspace={shortcuts}
            visible={inspectorOpen}
            blocked={covered || menuOpen}
            hide={hideInspector}
            closeInspector={closeInspector}
            en={en}
            render={(group, active) => (
              <InspectorPages
                visible={active && !covered}
                obscured={obscured}
                onPaneSettings={setPaneSettings}
                group={group}
                access={access}
                projects={projectPicker}
                modelSettings={(editor, close) => renderSettings(editor, 'providers', close)}
                main={session}
                reply={(target, hidePanel) => {
                  shortcuts.select(0);
                  navigate({
                    ...home,
                    session,
                    ...(hidePanel ? {} : { panel: 'tabs' as const }),
                    run: target,
                  });
                  document
                    .querySelector<HTMLTextAreaElement>('main .thread .composer textarea')
                    ?.focus({ preventScroll: true });
                }}
                epoch={epoch}
                synced={synced}
                tools={controls}
                snapshot={board.snapshot}
                channel={channel}
                board={board}
                models={models}
                preferences={preferences}
                commands={commands}
                delivery={delivery}
                scan={scan}
                edits={edits}
                events={events}
                reviewIds={reviewIds}
                candidate={reviewIds.includes(run) ? run : (reviewIds[0] ?? '')}
                attach={addReference}
                close={closeInspector}
              />
            )}
          />
        )}
      </WorkspaceFrame>
      {board && target && !covered && (
        <Details
          key={trail.length + target.run + target.task}
          c={board}
          target={target}
          tools={controls}
          close={() => focus((stack) => stack.slice(0, -1))}
        />
      )}
      {modal && !covered && (
        <Modal
          title={
            modal === 'projects'
              ? en
                ? 'Projects & folders'
                : '项目与工作目录'
              : en
                ? 'Quick access'
                : '快速访问'
          }
          close={() => show('')}
        >
          {modal === 'projects' ? (
            projectPicker(route)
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
              {commandsList
                .filter(([key]) => key !== 'events' || channel.externalEvents)
                .filter((n) => n.join(' ').toLowerCase().includes(query.toLowerCase()))
                .map((row) => button(row))}
              {snapshot && (
                <ConversationMatches tools={controls} query={query} items={snapshot.items} open={openChat} />
              )}
            </>
          )}
        </Modal>
      )}
      {settingsOpen && !covered && renderSettings(tuning, settingsSection, closeSettings)}
    </div>
  );
}

function App() {
  const { start, manualPairing, nativePairing, watchPending } = useHost();
  const [en, language] = useState(false),
    [dark, theme] = useState(matchMedia('(prefers-color-scheme: dark)').matches);
  const [session, set] = useState<Channel>(),
    [reason, fail] = useState(''),
    [access, accept] = useState<Access>(),
    [binding, bind] = useState<Awaited<ReturnType<Channel['bind']>>>();
  const [retry, setRetry] = useState<() => void>();
  const [attempt, requestConfirmation] = useState(0);
  const [code, showCode] = useState('');
  const { hash, write } = useAddress();
  const [layoutSaves] = useState(() => new Map<string, Promise<void>>());
  const target = access && locate(hash, access.projects, session?.direct ? 'chat' : 'board');
  const launchProjectId =
    /^#\/p\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(?:\/|$)/.exec(hash)?.[1];
  const project = target?.project;
  const bound = binding?.project === project ? binding : undefined;
  // Preserve the original project objects so adding a scope never resets
  // the current binding, its composer or its pending receipts.
  const updateProjects = useCallback(
    (projects: Project[]) => {
      accept((current) => {
        if (!project || !current?.projects.includes(project)) return current;
        const extra = projects.filter((p) => !current.projects.some((known) => known.id === p.id));
        return extra.length ? { ...current, projects: [...current.projects, ...extra] } : current;
      });
    },
    [project],
  );
  const navigate = useCallback(
    (view: Location, replace = false) => {
      if (bound) write(pathFor(bound.project, bound.generation, view), replace);
    },
    [bound, write],
  );
  useLayoutEffect(() => {
    const root = document.documentElement;
    const theme = dark ? 'dark' : 'light';
    if (root.dataset['theme'] === theme) return;
    // Apply text and background in the same frame. Restore interaction
    // transitions after the new palette has painted, without forcing layout.
    root.dataset['switchingTheme'] = '';
    root.dataset['theme'] = theme;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        delete root.dataset['switchingTheme'];
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      delete root.dataset['switchingTheme'];
    };
  }, [dark]);
  useEffect(() => {
    document.documentElement.lang = en ? 'en' : 'zh-CN';
  }, [en]);
  useEffect(() => {
    let active = true,
      connection: Channel | undefined,
      stopWatching: (() => void) | undefined,
      timer: number;
    const lock = (message: string) => {
      if (!active) return;
      clearTimeout(timer);
      if (connection) write('', true);
      showCode('');
      fail(message);
      bind(undefined);
      accept(undefined);
      set(undefined);
    };
    async function pair() {
      try {
        connection = await start(
          lock,
          attempt
            ? (value) => {
                if (active) showCode(value);
              }
            : undefined,
        );
        if (!active) {
          connection.close();
          return;
        }
        let wait = 100,
          polls = 0;
        const poll = async () => {
          if (!connection || !active) return;
          try {
            const info = await connection.claim();
            if (!active) return;
            set(connection);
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
        if (active && !attempt)
          stopWatching = watchPending(e, () => {
            fail('');
            void pair();
          });
      }
    }
    const reset = (event?: PageTransitionEvent) => {
      // A persisted page is entering the browser back/forward cache. Keep a
      // direct workbench grant and its in-memory key for the same window. The
      // page will resume its existing reads when it returns. Releasing here
      // makes the restored page look like a dead connection and cannot be
      // recovered without a second launcher window.
      if (event?.persisted && connection?.direct) return;
      stopWatching?.();
      connection?.close(!!event?.isTrusted && !event.persisted);
      if (event?.persisted) lock('LOCKED');
      active = false;
      clearTimeout(timer);
    };
    void pair();
    window.addEventListener('pagehide', reset);
    return () => {
      reset();
      window.removeEventListener('pagehide', reset);
      clearTimeout(timer);
    };
  }, [write, attempt, start, watchPending]);
  useEffect(() => {
    bind(undefined);
    setRetry(undefined);
    if (!session || !project) return;
    let live = true;
    let timer: number | undefined,
      delay = 500,
      connecting = false;
    // The page has already claimed its grant. Only repeat the read-only
    // project binding, never the launch, claim or a user operation.
    const connect = async () => {
      if (!live || connecting) return;
      connecting = true;
      clearTimeout(timer);
      try {
        const result = await session.bind(project);
        if (live) {
          setRetry(undefined);
          bind(result);
        }
      } catch (e) {
        if (!live) return;
        if (session.direct && transient(e)) {
          const resume = () => void connect();
          setRetry(() => resume);
          timer = window.setTimeout(resume, delay);
          delay = Math.min(15000, delay * 2);
          return;
        }
        session.close();
        fail(e instanceof Error ? e.message : 'UNAVAILABLE');
        accept(undefined);
        set(undefined);
      } finally {
        connecting = false;
      }
    };
    void connect();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [session, project]);
  useLayoutEffect(() => {
    if (bound && target?.generation === 0) navigate(target.view, true);
  }, [bound, target, navigate]);
  if (!reason && !session)
    return (
      <div className="curtain" role="status">
        <Mark />
        {code ? (
          <div className="browser-confirm">
            <h2>{en ? 'Confirm on this computer' : '在本机窗口确认连接'}</h2>
            <strong className="digits">{code}</strong>
            <div className="mono">{location.origin}</div>
            <p>
              {en
                ? 'Check that the address and code match the system prompt. No typing needed.'
                : '请核对系统窗口中的地址与核对码，一致后点「允许连接」，无需输入。'}
            </p>
          </div>
        ) : en ? (
          'Connecting to your workspace…'
        ) : (
          '正在连接本机工作台…'
        )}
      </div>
    );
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
    if (!bound && retry) return <Reconnect en={en} direct={session.direct} retry={retry} />;
    if (!bound)
      return (
        <div className="curtain" role="status">
          <Mark />
          {en ? 'Checking project access…' : '正在复核项目权限…'}
        </div>
      );
    return (
      <ProjectView
        startAtHome={target.generation === 0}
        layoutSaves={layoutSaves}
        key={project.id + ':' + project.trust + ':' + bound.generation}
        channel={session}
        generation={bound.generation}
        request={bound.request}
        access={access}
        updateProjects={updateProjects}
        project={project}
        view={target.view}
        navigate={navigate}
        select={(p) => {
          if (p.id !== project.id) write(projectPath(p));
        }}
        lang={en}
        language={language}
        dark={dark}
        theme={theme}
      />
    );
  }
  const manual = manualPairing();
  const heading = manual
    ? reason
      ? ['连接已锁定', 'Connection locked']
      : ['连接本机工作台', 'Pair this browser']
    : reason === 'DISCONNECTED'
      ? ['已断开此窗口', 'Window disconnected']
      : reason === 'DISCONNECT_UNKNOWN'
        ? ['断开结果待确认', 'Disconnection not confirmed']
        : ['连接本机工作台', 'Connect to the local workbench'];
  const native = nativePairing() && reason !== 'DISCONNECT_UNKNOWN' && reason !== 'VERSION';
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
          <Icon name={manual ? 'shield' : 'board'} size={29} />
        </span>
        <h1>{heading[en ? 1 : 0]}</h1>
        {!manual ? (
          <>
            <p>
              {reason === 'DISCONNECTED'
                ? en
                  ? 'You can close this window. Your tasks will continue.'
                  : '可以关闭此窗口了，正在执行的任务会继续。'
                : reason === 'DISCONNECT_UNKNOWN'
                  ? en
                    ? 'Check access in the launch terminal with pages before leaving.'
                    : '本页已停止访问。请在启动终端用 pages 核对是否已断开。'
                  : reason === 'OPEN_LOCAL' && native
                    ? en
                      ? 'Confirm once on this computer. This browser will reconnect automatically while the workbench runs.'
                      : '首次使用这个浏览器时，请在本机确认一次。工作台运行期间，再次打开地址会自动连接。'
                    : reason === 'CANCELLED'
                      ? en
                        ? 'Connection cancelled. No access was granted.'
                        : '已取消连接，未授予访问权限。'
                      : reason === 'BUDGET'
                        ? en
                          ? 'A confirmation is pending or there are too many windows. Wait a few seconds or close an unused window.'
                          : '请先完成已打开的确认，或关闭不用的工作台窗口，稍等几秒后再试。'
                        : describe(reason, en)}
            </p>
            {native ? (
              <button
                type="button"
                className="primary"
                onClick={() => {
                  fail('');
                  showCode('');
                  requestConfirmation((i) => i + 1);
                }}
              >
                <Icon name="unlock" />
                {en ? 'Connect this browser' : '连接此浏览器'}
              </button>
            ) : (
              reason !== 'DISCONNECT_UNKNOWN' && (
                <button type="button" className="primary" onClick={() => location.reload()}>
                  <Icon name="refresh" />
                  {en ? 'Retry connection' : '重新连接'}
                </button>
              )
            )}
            <LaunchHelp en={en} projectId={launchProjectId} />
          </>
        ) : reason ? (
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
            <p>
              {en ? 'On a local desktop, enter ' : '在有桌面的本机启动终端输入 '}
              <code>open</code>
              {en
                ? ' in the launch terminal to open the full workbench. For multiple projects, include the project ID.'
                : ' 打开完整工作台。有多个项目时，请附上项目编号。'}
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
        {en ? 'Local access only.' : '仅限本机访问。'}
        {manual &&
          (en ? ' Manually paired tabs need approval after refresh.' : '手动配对的页面刷新后需重新授权。')}
      </footer>
    </div>
  );
}
export function mountWorkbench(element: HTMLElement, host: HostServices) {
  const root = createRoot(element);
  root.render(
    <Host value={host}>
      <App />
    </Host>,
  );
  return () => root.unmount();
}
