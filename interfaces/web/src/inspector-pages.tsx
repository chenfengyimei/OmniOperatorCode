import {
  Activity,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { type Board, type Link, usePage } from './board/data.js';
import { Flows } from './board/execution.js';
import { ApprovalSource, Decisions, InterruptedTurns, Overview, Team } from './board/home.js';
import { DetailContent, Results } from './board/index.js';
import { Tasks } from './board/tasks.js';
import { ActivityFeed } from './board/timeline.js';
import { appendReference } from './change-feedback.js';
import type { Access, Channel, Reference, Run, Snapshot, Timeline, Tools } from './channel.js';
import type { Grant } from './chat-approval.js';
import { Collaboration, type GraphRequest } from './collaboration.js';
import { Chat } from './conversation.js';
import { type Bookmark, mergeTimeline } from './history.js';
import { Files, Inbox, Recovery, ReviewPane } from './inspect.js';
import { type GroupTabs, InspectorStart, placeLabel } from './inspector-tabs.js';
import { type Models, type ModelTuning, type SessionModel, useModels, useTuning } from './model-config.js';
import { isPage, type Page } from './navigation.js';
import type { ProfileControls } from './preferences.js';
import { Health } from './privacy.js';
import {
  useBranchCreation,
  type useChatCommands,
  type useDelivery,
  type useOperationReceipt,
} from './receipt.js';
import type { SessionMenuState } from './session-menu.js';
import { ProviderSettings } from './settings.js';
import { EnvironmentSettings } from './settings-build.js';
import { describe, Icon } from './ui.js';
import { WorkerChat, type WorkerSource } from './worker-chat.js';
import type { InspectorTab, Place } from './workspace-model.js';

type Context = {
  tools: Tools;
  snapshot: Snapshot;
  epoch: number;
  synced: number;
  channel: Channel;
  access: Access;
  projects: (go: (page: Page) => void, embedded: boolean) => ReactNode;
  board: Board;
  models: Models;
  modelSettings: (editor: ModelTuning, close: () => void) => ReactNode;
  preferences: ProfileControls;
  scan: ReturnType<typeof useOperationReceipt>;
  edits: ReturnType<typeof useOperationReceipt>;
  commands: ReturnType<typeof useChatCommands>;
  delivery: ReturnType<typeof useDelivery>;
  group: GroupTabs;
  main: string;
  reply: (run: string, hidePanel?: boolean) => void;
  events: Timeline['events'];
  candidate: string;
  reviewIds: string[];
  attach: (quote: Reference, origin?: string) => boolean;
  close: RefObject<HTMLButtonElement | null>;
};
type PaneProps = Context & {
  actions: ReactNode;
  place: Place;
  tab: InspectorTab;
  active: boolean;
  menu: SessionMenuState;
};

export function InspectorPages({ visible, ...ctx }: Context & { visible: boolean }) {
  const {
    group,
    tools: { lang: en, project },
    snapshot,
  } = ctx;
  const tab = visible ? group.current : undefined;
  const page = tab?.path[tab.at];
  const back = useRef<HTMLButtonElement>(null);
  const position = page?.id;
  const trigger = useRef<HTMLButtonElement>(null);
  const [menu, toggle] = useState(false);
  const editable = page?.page === 'chat' && page.source?.session && page.source.session !== ctx.main;
  const previous = useRef(position);
  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = position;
    if (old !== position) toggle(false);
    if (position !== undefined && old !== position && document.activeElement === document.body)
      back.current?.focus({ preventScroll: true });
  }, [position]);
  const reading = page?.file?.index === snapshot.index;
  const reviewing = page?.page === 'changes' || (page?.page === 'results' && !!page.source?.run);
  const actions = tab && (
    <>
      {page && (
        <button
          type="button"
          className="pane-refresh"
          title={en ? 'Refresh' : '刷新'}
          aria-label={en ? 'Refresh tab' : '刷新标签页'}
          onClick={() => {
            if (page.page === 'settings') return ctx.models.reload();
            if (page.page === 'files' || page.page === 'web')
              group.patch(page.id, { refresh: (page.refresh ?? 0) + 1 });
            ctx.tools.refresh();
          }}
        >
          <Icon name="refresh" size={14} />
        </button>
      )}
      <button
        type="button"
        disabled={!page}
        aria-label={en ? 'Tab home' : '返回快捷入口'}
        title={en ? 'Tab home' : '返回快捷入口'}
        onClick={() => group.update({ at: -1 })}
      >
        <Icon name="board" size={15} />
      </button>
    </>
  );
  const navigation = tab && (page || tab.path.length > 0) && (
    <div className="pane-toolbar">
      <button
        type="button"
        ref={back}
        aria-label={en ? 'Back in tab' : '标签页后退'}
        title={en ? 'Back' : '后退'}
        disabled={!page}
        onClick={() => group.update({ at: tab.at - 1 })}
      >
        <Icon name="arrow" size={15} />
      </button>
      <button
        type="button"
        aria-label={en ? 'Forward in tab' : '标签页前进'}
        title={en ? 'Forward' : '前进'}
        disabled={tab.at + 1 >= tab.path.length}
        onClick={() => group.update({ at: tab.at + 1 })}
      >
        <Icon name="arrow" size={15} />
      </button>
      <b dir="auto">{page ? placeLabel(page, en) : en ? 'Shortcuts' : '快捷入口'}</b>
      {editable && (
        <button
          ref={trigger}
          type="button"
          aria-label={en ? 'Side chat actions' : '侧栏会话操作'}
          aria-haspopup="menu"
          aria-expanded={menu}
          onClick={() => toggle(!menu)}
        >
          <Icon name="more" />
        </button>
      )}
      {actions}
    </div>
  );
  return (
    <>
      {!reading && !reviewing && navigation}
      {tab && !page && (
        <InspectorStart
          key={tab.id}
          tab={tab}
          update={group.update}
          en={en}
          project={project}
          items={snapshot.items}
          visit={(destination, source) =>
            group.visit(
              destination,
              destination === 'tasks' || destination === 'agents'
                ? { session: ctx.main, run: '' }
                : destination === 'changes' ||
                    destination === 'evidence' ||
                    (destination === 'results' && ctx.candidate)
                  ? { session: ctx.main, run: ctx.candidate }
                  : source,
            )
          }
        />
      )}
      {group.tabs.flatMap((t) =>
        t.path.map((item) => {
          const active = page?.id === item.id;
          return (
            <RetainedPane
              key={item.id}
              {...ctx}
              place={item}
              tab={t}
              active={active}
              actions={active ? (reading ? actions : reviewing ? navigation : null) : null}
              menu={{ trigger, open: active && menu, toggle }}
            />
          );
        }),
      )}
    </>
  );
}

// Hidden pages pause their subscriptions. A reply already in flight still
// belongs to its original editor until that page is dropped from history.
function RetainedPane(props: PaneProps) {
  const retained = useRef(false);
  useLayoutEffect(() => {
    retained.current = !props.place.cleared;
    return () => {
      retained.current = false;
    };
  }, [props.place.cleared]);
  return (
    <Activity mode={props.active ? 'visible' : 'hidden'}>
      <Pane {...props} retained={retained} />
    </Activity>
  );
}

type LivePane = PaneProps & { retained: RefObject<boolean> };

function Pane(props: LivePane) {
  const {
    place,
    tab,
    group,
    snapshot,
    epoch,
    board,
    models,
    preferences,
    scan,
    edits,
    commands,
    delivery,
    main,
    candidate,
    close,
  } = props;
  const { source, page } = place;
  const { visit, patch } = group;
  const [failure, report] = useState('');
  const en = props.tools.lang;
  const error = useCallback((reason: unknown) => report(describe(reason, en)), [en]);
  const feedbackDirty = useCallback(
    (editing: boolean) => patch(place.id, { feedbackDirty: editing }),
    [patch, place.id],
  );
  const tools: Tools = {
    ...props.tools,
    error,
    feedbackDirty,
    ...(props.channel.reading && {
      reviewReading: {
        point: place.reviewPoint,
        save: (reviewPoint) =>
          patch(place.id, {
            reviewPoint,
            ...(!source?.run &&
              main &&
              page === 'changes' && { source: { session: main, run: reviewPoint.run } }),
          }),
      },
    }),
  };
  const file = place.file;
  const [graph, locate] = useState<GraphRequest>();
  const session = source?.session ?? '',
    run = source?.run ?? '';
  const choose = (id: string, run = '') => visit('chat', { session: id, run });
  const folders = () => visit('projects');
  const c: Board = {
    ...board,
    session,
    run,
    page: isPage(page) ? page : 'board',
    folders,
    ...(props.channel.workerThread && {
      worker: ({ session, run }: Link, profile?: string) =>
        visit('worker', { session, run, reviewer: profile === 'reviewer' }),
    }),
    reply: (target) =>
      target.session === main ? props.reply(target.run) : choose(target.session, target.run),
    open: (destination, link) => {
      const target = link && { session: link.session, run: link.run };
      if (destination === 'results' && target && ['tasks', 'agents', 'tree', 'approval'].includes(page)) {
        // Keep the queue and its filters open. Only a change in the active
        // thread may use its editor. Other sessions retain their own source.
        const local = target.session === main && props.reviewIds.includes(target.run);
        return group.openView(local ? 'changes' : 'results', target);
      }
      visit(destination, target);
    },
    inspect: ({ run, session, task, tab }) =>
      visit('details', { run, session, ...(task && { task }), ...(tab !== undefined && { tab }) }),
  };
  // File and preview tabs opened by another editor must keep their caller,
  // even after reordering tabs. Never redirect a closed editor's quote.
  const editorId =
    place.editor ?? tab.path.slice(0, tab.at).findLast((p) => p.page === 'chat' || p.page === 'worker')?.id;
  const attach = (ref: Reference, origin?: string) => {
    if (origin && origin === main) return props.attach(ref, origin);
    // A review belongs to the session that produced it. A Worker showing
    // its parent's changes is not the recipient of the parent's reference.
    const destination = origin
      ? group.allTabs
          .flatMap((t) => t.path)
          .find(
            (p) =>
              !p.cleared &&
              ((p.page === 'chat' && p.source?.session === origin) ||
                (p.page === 'worker' && p.workerSession === origin)),
          )?.id
      : editorId;
    if (!destination) return props.attach(ref, origin);
    const owner = group.allTabs.find((t) => t.path.some((p) => p.id === destination));
    const at = owner?.path.findIndex((p) => p.id === destination) ?? -1;
    const editor = owner?.path[at];
    if (!owner || !editor || editor.cleared) {
      report(
        en
          ? 'The original chat is closed. Open a file from the destination chat.'
          : '原对话已关闭，请从需要引用的对话重新打开文件。',
      );
      return false;
    }
    const target = editor.page === 'worker' ? editor.workerSession : editor.source?.session;
    if (target && target === main) return props.attach(ref);
    const quote = appendReference(editor.quote, ref, en, report);
    if (!quote) return false;
    group.select(owner.id);
    group.update({ at }, owner.id);
    patch(editor.id, { quote });
    return true;
  };
  const identify = useCallback(
    (memberId: string, title: string) => patch(place.id, { memberId, title }),
    [patch, place.id],
  );
  const name = useCallback((title: string) => patch(place.id, { title }), [patch, place.id]);
  const selected = usePage(
    {
      request: tools.request,
      project: tools.project,
      generation: c.generation,
      epoch,
      cursor: snapshot.cursor,
    },
    { action: 'overview', run, session },
    page === 'approval' && !!run && !!session,
  );
  function content() {
    switch (page) {
      case 'projects':
        return props.projects(visit, true);
      case 'changes':
      case 'evidence': {
        // A retained review is usable only in its original conversation and
        // while the authoritative thread still contains the selected run.
        const selected = session === main && props.reviewIds.includes(run) ? run : '';
        const latest = !run && (!session || session === main) ? candidate : '';
        const historyLink = (
          <button type="button" onClick={() => visit('results')}>
            <Icon name="history" size={15} />
            {en ? 'Project history' : '项目修改记录'}
          </button>
        );
        if (page === 'changes' && !run && !latest)
          return (
            <>
              {props.actions}
              <div className="empty">
                <Icon name="diff" size={24} />
                <span>
                  {en ? 'No verified changes in this conversation yet.' : '当前会话暂无已验证的变更。'}
                </span>
                {historyLink}
              </div>
            </>
          );
        return (
          <ReviewPane
            key={selected || latest}
            session={session || main}
            tools={tools}
            delivery={delivery}
            run={selected || latest}
            closeInspector={close}
            epoch={epoch}
            attach={attach}
            evidence={page === 'evidence'}
            navigation={{
              actions: props.actions,
              historical: (selected || latest) !== props.reviewIds[0],
              history: (
                <>
                  {props.reviewIds.length > 1 &&
                    props.reviewIds.map((id, i) => {
                      const heading = c.topics?.session === main ? c.topics.names.get(id) : undefined;
                      return (
                        <button
                          key={id}
                          type="button"
                          aria-pressed={id === (selected || latest)}
                          onClick={() => {
                            if (id !== (selected || latest)) visit('changes', { session: main, run: id });
                          }}
                        >
                          <Icon name={i ? 'history' : 'diff'} size={15} />
                          <span>
                            {!i
                              ? en
                                ? 'Latest changes'
                                : '最近一次变更'
                              : (heading ??
                                (i === 1
                                  ? en
                                    ? 'Previous changes'
                                    : '上一次变更'
                                  : en
                                    ? i + ' earlier'
                                    : i + ' 次之前的变更'))}
                          </span>
                          {id === (selected || latest) && <Icon name="tick" size={14} />}
                        </button>
                      );
                    })}
                  {historyLink}
                </>
              ),
            }}
          />
        );
      }
      case 'web':
      case 'files':
        return (
          <Files
            actions={props.actions}
            webOnly={page === 'web'}
            openTab={(item, preview) =>
              group.openFile(preview ? 'web' : 'files', snapshot.index, item, editorId)
            }
            key={snapshot.index}
            prefix={'inspector-' + place.id + '-'}
            refresh={place.refresh ?? 0}
            tools={tools}
            scan={scan}
            projects={folders}
            index={snapshot.index}
            file={file?.index === snapshot.index ? file.item : undefined}
            expired={!!file && file.index !== snapshot.index}
            scroll={place.scroll}
            onRead={(scroll) => patch(place.id, { scroll })}
            open={(item) =>
              patch(place.id, { file: item ? { index: snapshot.index, item } : undefined, scroll: undefined })
            }
            attach={attach}
          />
        );
      case 'worker':
        return (
          session &&
          run && (
            <WorkerChat
              key={place.id}
              board={c}
              initialReviewer={!!source?.reviewer}
              supported={props.channel.workerSession}
              steps={props.channel.workerStep}
              teams={props.channel.teams}
              workerId={source?.workerId}
              identify={identify}
              openRun={(run, workerId) => visit('worker', { session, run, workerId })}
              switchRole={() => visit('worker', { session, run, reviewer: !source?.reviewer })}
              editor={(worker, initial, intro, workerRunning) => (
                <SideChat
                  {...props}
                  tools={tools}
                  title={ignoreReviews}
                  worker={worker}
                  workerRunning={workerRunning}
                  initial={initial}
                  intro={intro}
                />
              )}
              back={() => (session === main ? props.reply(run, true) : choose(session, run))}
              inspect={() =>
                visit(session === main && props.reviewIds.includes(run) ? 'changes' : 'results', {
                  session,
                  run,
                })
              }
            />
          )
        );
      case 'chat':
        if (place.cleared)
          return (
            <p className="contents" role="status">
              {en ? 'Conversation unavailable.' : '会话已清除或不可访问。'}
            </p>
          );
        return <SideChat {...props} tools={tools} title={name} />;
      case 'settings':
        return <ProviderSettings en={en} models={models} snapshotModel={snapshot.model} />;
      case 'environment':
        return (
          <EnvironmentSettings
            project={tools.project}
            request={tools.request}
            en={en}
            setup={preferences.enabled}
            controls={preferences}
            model={snapshot.model}
            ready={!!models.data?.ready}
            providers={() => visit('settings')}
            refresh={tools.refresh}
          />
        );
      case 'health':
        return (
          <section className="contents">
            <div className="wrap">
              <b>{tools.project.name}</b>
              <span className="spacer" />
              <button type="button" onClick={() => visit('files')}>
                <Icon name="folder" />
                {en ? 'Browse files' : '浏览文件'}
              </button>
            </div>
            <Health tools={tools} epoch={epoch} snapshot={snapshot} synced={props.synced} />
            <div className="wrap">
              <button type="button" className="outline" onClick={() => visit('settings')}>
                {en ? 'Models & providers' : '模型与供应商'}
              </button>
              <button type="button" className="outline" onClick={() => visit('environment')}>
                {en ? 'Build environment' : '构建环境'}
              </button>
            </div>
          </section>
        );
      case 'results':
        return <Results c={c} tools={tools} delivery={delivery} attach={attach} actions={props.actions} />;
      case 'activity':
        return (
          <div className="wb-card">
            <ActivityFeed c={c} />
          </div>
        );
      case 'details':
        return source && <DetailContent c={c} tools={tools} target={source} />;
      case 'board':
        return <Overview c={c} />;
      case 'team':
        return <Team c={c} channel={props.channel} access={props.access} />;
      case 'execution':
        return (
          <div className="wb-card">
            <Flows c={c} />
          </div>
        );
      case 'agents':
        return <Tasks key={session || main} c={{ ...c, session: session || main }} scoped agents />;
      case 'tree':
        return <Tasks c={c} />;
      case 'tasks':
        return <Tasks key={main} c={{ ...c, session: session || main }} scoped />;
      case 'recovery':
        return (
          <Recovery
            board={c}
            tools={tools}
            delivery={delivery}
            epoch={epoch}
            selected={run ? { session, run } : undefined}
            openChat={choose}
          />
        );
      case 'approval':
        return (
          <>
            <Decisions c={c} />
            {(!run || selected.data || selected.error) && (
              <Inbox
                key={selected.data?.items[0]?.approval ?? 0}
                tools={tools}
                epoch={epoch}
                cursor={snapshot.cursor}
                decisions={commands.decisions}
                initial={selected.data?.items[0]?.approval ?? 0}
                source={(id) => <ApprovalSource c={c} id={id} />}
                returnToChat={close}
              />
            )}
            {c.recovery && <InterruptedTurns c={c} />}
          </>
        );
      case 'intervention':
      case 'collaboration':
        return (
          <Collaboration
            key={JSON.stringify(graph)}
            formId={'inspector-' + place.id + '-'}
            edits={edits}
            initial={page === 'intervention' ? 'pending' : graph ? 'graph' : 'list'}
            start={graph}
            expired={false}
            locate={locate}
            tools={tools}
            session={session || main}
          />
        );
    }
  }
  return (
    <div className={'inspector-page pane-' + page} data-pane={page}>
      {failure && (
        <div className="warning wrap" role="alert">
          {failure}
          <button
            type="button"
            onClick={() => {
              report('');
              tools.refresh();
            }}
          >
            {en ? 'Refresh' : '刷新'}
          </button>
        </div>
      )}
      {content()}
    </div>
  );
}

// A second chat shares host receipts and approvals with the main editor.
// Each tab owns its draft, one-shot approvals, scroll bookmark and model selection.
function SideChat({
  tools,
  modelSettings,
  group,
  place,
  main,
  commands,
  delivery,
  preferences,
  epoch,
  snapshot,
  channel,
  active,
  events,
  menu,
  retained,
  title,
  worker,
  initial,
  intro,
  workerRunning,
}: LivePane & {
  workerRunning?: boolean;
  title: (name: string) => void;
  worker?: WorkerSource;
  initial?: string;
  intro?: ReactNode;
}) {
  const { lang: en, request, project, refresh } = tools;
  const { id, source, drafts, quote } = place;
  const mismatched = !!worker && !!place.restoredSession && initial !== place.restoredSession;
  const session = worker
    ? mismatched
      ? ''
      : (place.workerSession ?? initial ?? '')
    : (source?.session ?? '');
  const mirror = !!session && session === main;
  const { visit, patch } = group;
  useLayoutEffect(() => {
    if (worker && session && !place.workerSession) patch(id, { workerSession: session });
  }, [id, patch, worker, session, place.workerSession]);
  const [modes] = useState(() => new Map<string, Run['mode']>());
  const [bookmarks] = useState(
    () => new Map<string, Bookmark>(place.bookmark ? [[session, place.bookmark]] : []),
  );
  const bookmarkChanged = useCallback(
    (bookmark: Bookmark | undefined) => patch(id, { bookmark }),
    [id, patch],
  );
  const [permissions] = useState(() => new Map<string, Grant>());
  const [model, select] = useState<SessionModel | null>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [expired, expire] = useState<Reference>();
  const [timeline, setEvents] = useState<Timeline['events']>([]);
  const branch = useBranchCreation(tools, session);
  const models = useModels(
    project,
    request,
    channel.models && tools.allow('work') && !mirror,
    session,
    snapshot.model?.revision ?? 0,
    refresh,
    channel.sessionPermissions,
    timeline,
  );
  const tuning = useTuning(
    String(id),
    models,
    snapshot.model,
    model === undefined ? models.selected : (model ?? undefined),
    channel.contextPresets,
  );
  const { forget } = group;
  const unavailable = useCallback(() => forget(session), [forget, session]);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const through = snapshot.cursor;
  const cursor = useRef(0);
  useEffect(() => {
    if (!session || mirror || through <= cursor.current) return;
    let live = true;
    const controller = new AbortController();
    async function read() {
      let after = cursor.current || Math.max(0, through - 128);
      while (live && after < through) {
        const batch = await request<Timeline>({ action: 'events', session, after }, controller.signal);
        if (!live || batch.cursor <= after) return;
        after = batch.cursor;
        cursor.current = after;
        setEvents((old) => mergeTimeline(old, batch.events, batch.cursor));
        if (!batch.more) return;
      }
    }
    void read().catch(() => {
      /* The authoritative thread also refreshes at this cursor. */
    });
    return () => {
      live = false;
      controller.abort();
    };
  }, [session, request, through, mirror]);
  const choose = (session: string) => visit('chat', { session, run: '' });
  const origin = (run: string): Link => ({ session, run });
  if (!drafts) return null;
  if (mismatched)
    return (
      <p className="pane-note" role="alert">
        {en
          ? 'The linked Worker session has changed. Reopen it from Main.'
          : 'Worker 会话绑定已变化，请关闭标签并从主会话重新打开。'}
      </p>
    );
  return (
    <>
      {mirror && (
        <p className="pane-note">
          {en ? 'Open in the main editor · read-only here' : '正在主窗口编辑 · 此处只读'}
        </p>
      )}
      <Chat
        replyFiles={channel.replyFile}
        openReplyFile={(kind, index, item) => group.openFile(kind, index, item, id)}
        tools={mirror ? { ...tools, allow: () => false } : tools}
        mirror={mirror}
        {...(worker && { workerSource: worker, workerRunning: !!workerRunning, intro })}
        retained={retained}
        session={session}
        epoch={epoch}
        snapshot={snapshot}
        events={mirror ? events : timeline}
        active={active && !mirror}
        settingsOpen={settingsOpen}
        direct={channel.models}
        preserveComposer
        recovery={channel.recovery}
        build={preferences.build}
        workMode={channel.workMode}
        turnPreview={channel.turnPreview}
        longTurns={channel.longTurns}
        projectResults={channel.projectResults}
        defaultMode={
          worker ? (worker.role === 'developer' ? 'work' : 'ask') : (preferences.value?.mode ?? 'build')
        }
        defaultPermission={preferences.value?.permission ?? 'ask'}
        defaultFollowUp={preferences.value?.followUp ?? 'queue'}
        sendKey={preferences.value?.send ?? 'enter'}
        targetRun={!worker && channel.recovery ? (source?.run ?? '') : ''}
        releaseTarget={() => patch(id, { source: origin('') })}
        commands={commands}
        delivery={delivery}
        branch={branch}
        drafts={drafts}
        modes={modes}
        bookmarks={bookmarks}
        bookmarkChanged={bookmarkChanged}
        permissions={permissions}
        menu={menu}
        title={title}
        reviews={ignoreReviews}
        unavailable={unavailable}
        models={models}
        tuning={tuning}
        setModelSelection={(choice) => {
          permissions.clear();
          select(choice ?? null);
        }}
        choose={choose}
        followChat={async (operation) => {
          const next = await operation;
          if (next !== undefined && mounted.current) choose(next);
        }}
        enterCreated={(session, label) => {
          const mode = modes.get('');
          if (mode) modes.set(session, mode);
          if (worker) return patch(id, { workerSession: session });
          patch(id, { source: { session, run: '' }, ...(label && { title: label }) });
        }}
        anchor={quote}
        editFeedback={(quote) => patch(id, { quote })}
        expired={!!quote && quote === expired}
        expire={(ref) => expire(ref)}
        clear={() => patch(id, { quote: undefined })}
        inbox={() => visit('approval')}
        openTeam={(run, members) => group.openTeam(session, run, members)}
        worker={
          channel.workerThread
            ? (run, reviewer, workerId) =>
                visit('worker', {
                  ...origin(run),
                  ...(reviewer && { reviewer }),
                  ...(workerId && { workerId }),
                })
            : undefined
        }
        projects={() => visit('projects')}
        files={() => visit('files')}
        connectModel={() => setSettingsOpen(true)}
        environment={() => visit('environment')}
        inspect={(run) => visit('results', origin(run))}
      />
      {active && settingsOpen && modelSettings(tuning, () => setSettingsOpen(false))}
    </>
  );
}
function ignoreReviews() {}
