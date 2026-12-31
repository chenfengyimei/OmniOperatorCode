import { engineeringMode, type modes as modeChoices, modeInfo } from '@omnioperator/workbench-client';
import { useLayoutEffect, useState } from 'react';
import { AutomaticBuildDelivery } from './automatic-delivery.js';
import { isPlanReply, planDraft, questionFor, requestHeading } from './board/progress.js';
import { defaultBuildText } from './build-preflight.js';
import { Composer } from './composer.js';
import { useComposerDraft } from './composer-draft.js';
import { useComposerMenus } from './composer-menus.js';
import { useComposerModel } from './composer-model.js';
import { useComposerPreview } from './composer-preview.js';
import { useComposerSend } from './composer-send.js';
import { displayTurns } from './conversation-feed.js';
import { Turn } from './conversation-turn.js';
import type { ChatProps } from './conversation-types.js';
import { useHistory } from './history.js';
import { MessageTurn } from './message-turn.js';
import { WorkingFolder } from './projects.js';
import { ReplyResources } from './reply-resources.js';
import type { Restore } from './resume-turn.js';
import { BranchContext, MergedMessages, SessionActions } from './session-history.js';
import { referenceStart } from './turn-recovery.js';
import { Icon, Mark } from './ui.js';

export function Chat(props: ChatProps) {
  return (
    <ReplyResources
      value={{
        tools: props.tools,
        index: props.snapshot.index,
        active: props.active && !props.obscured,
        open: props.openReplyFile,
        supported: props.replyFiles,
      }}
    >
      <ChatBody {...props} />
    </ReplyResources>
  );
}

function ChatBody(props: ChatProps) {
  const {
    tools,
    snapshot,
    session,
    epoch,
    choose,
    events,
    anchor,
    title,
    bookmarks,
    unavailable: missing,
  } = props;
  const { lang: en } = tools;
  const history = useHistory({
    session,
    epoch,
    tools,
    events,
    title,
    bookmarks,
    bookmarkChanged: props.bookmarkChanged,
    introRun: props.workerSource?.run,
    unavailable: missing,
    targetRun: props.targetRun,
  });
  const { scroller, scroll, thread, headPage, more, page, paging, latest: followLatest } = history;
  function latest() {
    if (props.targetRun) props.releaseTarget();
    followLatest();
  }
  const { reviews } = props;
  useLayoutEffect(() => {
    const last =
      headPage?.current.id === session && headPage.current.state === 'open' ? headPage.items[0] : undefined;
    const question = last && questionFor(last);
    const plan = !!last && isPlanReply(last, headPage?.items[1]);
    const names = new Map<string, string>();
    if (thread && thread.current.id === session && thread.cursor === headPage?.cursor) {
      for (const run of thread.items) {
        const name = run.session === session && requestHeading(run);
        if (name && name !== thread.current.title) names.set(run.id, name);
      }
    }
    reviews({
      session,
      ids: thread?.items.filter((r) => r.review).map((r) => r.id) ?? [],
      ...(headPage && { cursor: headPage.cursor }),
      ...(names.size && { topics: { session, names } }),
      ...(last &&
        (question || plan) && { prompt: { session, run: last.id, plan, ...(question && { question }) } }),
    });
  }, [session, thread, headPage, reviews]);

  const editor = useComposerDraft(props, history, latest);
  const model = useComposerModel(props, editor);
  const menus = useComposerMenus();
  const preparation = useComposerPreview(props, history, editor, model);
  const delivery = useComposerSend(props, history, editor, model, preparation);
  const { branch, followChat, commands } = props;
  const { modelButton, setModelOpen } = menus;
  const { starter, needsEnvironment, queue } = preparation;
  const { models, grant, hasModelMenu } = model;
  const {
    unavailable,
    mode,
    value,
    family,
    worker,
    canRestore,
    archived,
    canArchive,
    recoverRun,
    current,
    conflict,
    waitingForDraft,
    pending,
    sent,
    write,
    sending,
    input,
    rev,
    savingDraft,
    allowedModes,
  } = editor;
  const { shown, guidance } = displayTurns(session, thread?.items ?? [], events, family, queue);
  const enIndex = en ? 1 : 0;
  // Keep the summary attached to the latest candidate even after automatic
  // delivery settles. Older hosts did not always persist the review flag on
  // the saved projection, so a saved delivery is a valid fallback identity.
  const reviewRun = thread?.items.find((item) => item.review || item.delivery === 'saved')?.id;
  const latestBuild = headPage?.items[0];
  const previousPlan =
    thread && headPage?.cursor === thread.cursor && thread.items[0]?.id === latestBuild?.id
      ? thread.items[1]
      : undefined;
  const restore: Restore = {
    supported: props.recovery,
    active: props.active,
    enabled: canRestore,
    archived,
    ...(archived && canArchive && { reopen: () => void change('resume') }),
    text: value,
    hasReference: !!anchor,
    insert: recoverRun,
    ...(models.enabled &&
      !unavailable &&
      !models.busy && {
        chooseModel: () => {
          modelButton.current?.focus({ preventScroll: true });
          if (hasModelMenu) setModelOpen('model');
          else props.connectModel();
        },
      }),
  };
  async function change(state: 'archive' | 'resume') {
    if (!current) return;
    await followChat(
      commands.change(current, state).then((accepted) => (accepted && state !== 'resume' ? '' : undefined)),
    );
  }
  const [startedBlank] = useState(() => !session);
  const keepComposer = props.preserveComposer && startedBlank && !!session && !current;
  const tips: Record<(typeof modeChoices)[number], string[]> = {
    ask: ['解释当前问题，先列出需要补充的信息', 'Explain this problem and identify missing information'],
    work: starter
      ? ['创建一个简洁的欢迎页面，检查页面结构', 'Create a welcome page and check the markup']
      : ['修复当前功能中的一个问题并运行检查', 'Fix a small issue and run the checks'],
    build: starter
      ? [
          '创建一个个人主页，包含自我介绍、作品展示和联系方式',
          'Create a personal homepage with an introduction, projects and contact details',
        ]
      : [
          '分析需求，安排开发和检查，汇总完成的改动和验证结果',
          'Plan and assign the work, then summarize the changes and checks',
        ],
  };
  return (
    <section
      className={worker ? 'chat worker-chat' : 'chat'}
      aria-label={worker ? (en ? 'Worker conversation' : 'Worker 会话') : undefined}
    >
      <div ref={scroller} onScroll={scroll} className="scroll">
        <div className="feed">
          {props.intro}
          {current && thread && props.active && (
            <div className="session-notices">
              <SessionActions
                key={current.revision}
                menu={props.menu}
                thread={thread}
                tools={tools}
                commands={commands}
                followChat={followChat}
                branch={branch}
                choose={choose}
                change={change}
                canBranch={!unavailable && tools.allow('chat')}
                canArchive={canArchive}
                worker={!!worker || !!tools.workerLinked?.(session)}
                draftRevision={rev}
                disabled={
                  unavailable ||
                  savingDraft ||
                  !!conflict ||
                  (!archived && waitingForDraft) ||
                  commands.hasControl(session) ||
                  !tools.allow('chat')
                }
              />
              {branch.pending && (
                <div className="wrap" role="status">
                  <span>
                    {branch.pending.state === 'sending'
                      ? en
                        ? 'Creating branch…'
                        : '正在创建分支…'
                      : en
                        ? 'Branch unconfirmed'
                        : '分支待核查'}{' '}
                  </span>
                  {branch.pending.state !== 'sending' && (
                    <button
                      type="button"
                      data-testid="branch-lookup"
                      disabled={branch.pending.state === 'checking'}
                      onClick={() => void followChat(branch.inspect())}
                    >
                      {en ? 'Check original branch' : '核查原分支'}
                    </button>
                  )}
                </div>
              )}
              {archived && pending && (
                <span role="status">
                  {en
                    ? 'Restore to check the original request. Nothing will be resent.'
                    : '恢复会话后可核查原请求，不会重发。'}
                </span>
              )}
            </div>
          )}
          {thread?.next != null && (
            <button type="button" className="older" disabled={paging} onClick={() => void page(true)}>
              {en ? 'Load earlier' : '加载更早记录'} ↑
            </button>
          )}
          {thread && thread.next === null && tools.isMerged?.(session) && (
            <MergedMessages
              key={session}
              session={session}
              tools={tools}
              choose={choose}
              cursor={thread.cursor}
            />
          )}
          {thread && <BranchContext key={session + '-' + thread.cursor} thread={thread} tools={tools} />}
          {sent?.session === session && !thread && (
            <MessageTurn id={'pending-' + sent.session} en={en} question={sent.text} />
          )}
          {shown?.map((r) => (
            <Turn
              key={r.id}
              {...(props.openDelegated && { openDelegated: props.openDelegated })}
              guidance={guidance.get(r.id)}
              waitingForBudget={headPage?.budgetRequest?.run === r.id}
              family={family}
              run={r}
              previous={previousPlan}
              followUp={
                props.active &&
                !archived &&
                (r.state === 'completed' || (r.state === 'failed' && r.reason === 'BRIDGE_LOST')) &&
                (headPage?.items[0]?.id === r.id ||
                  (r.delivery === 'conflict' &&
                    headPage?.items.find((item) => item.reason !== 'CONFLICT')?.id === r.id)) &&
                r.session === session &&
                tools.allow('chat')
                  ? (choice, option) => {
                      if (
                        !choice &&
                        r.delivery === 'conflict' &&
                        canRestore &&
                        !value &&
                        !anchor &&
                        engineeringMode(r.mode) &&
                        referenceStart(r.input) < 0
                      )
                        write(r.input, r.mode);
                      if (choice) {
                        const text = option
                          ? (en ? 'I choose ' : '我选择') + option
                          : planDraft(r, choice === 'build', en, previousPlan);
                        if (!text || !canRestore || sending.current || document.hidden || value || anchor)
                          return;
                        write(text, choice === 'build' && family === 'direct' ? 'work' : choice);
                      }
                      input.current?.focus();
                    }
                  : undefined
              }
              commands={commands}
              tools={tools}
              inbox={props.inbox}
              worker={props.worker}
              openTeam={props.openTeam}
              projectResults={props.projectResults}
              canApprove={props.active && tools.allow('approval')}
              summary={props.active && r.id === reviewRun}
              cursor={snapshot.cursor}
              epoch={epoch}
              grant={props.active ? grant : undefined}
              inspect={props.inspect}
              restore={restore}
              environment={props.environment}
              events={events}
            >
              {!r.delivery && r.id === reviewRun && (
                <AutomaticBuildDelivery
                  tools={tools}
                  delivery={props.delivery}
                  decisions={commands.decisions}
                  grant={grant}
                  run={reviewRun}
                  session={session}
                  revise={
                    r.session === session &&
                    engineeringMode(r.mode) &&
                    r.state === 'completed' &&
                    latestBuild?.session === session &&
                    engineeringMode(latestBuild.mode) &&
                    (latestBuild.state === 'completed' || latestBuild.state === 'failed') &&
                    thread?.cursor === headPage?.cursor &&
                    !archived &&
                    tools.allow('chat')
                      ? {
                          latest: latestBuild.id,
                          ready: canRestore && !value && !anchor,
                          draft: () => {
                            if (!canRestore || value || anchor || sending.current || document.hidden) return;
                            const heading = requestHeading(r);
                            const start = en
                              ? 'Please revise the changes. My requirements are '
                              : '请调整上次的修改。我的补充要求是';
                            write(heading ? heading + '\n\n' + start : start, mode);
                            input.current?.focus();
                          },
                        }
                      : undefined
                  }
                  epoch={epoch}
                  enabled={props.direct}
                  active={props.active}
                />
              )}
            </Turn>
          ))}
          {!worker && !tools.isMerged?.(session) && (!session || thread?.items.length === 0) && (
            <div className="welcome">
              <Mark size={46} />
              <h1>
                {starter && engineeringMode(mode)
                  ? en
                    ? 'What would you like to create?'
                    : '想创建什么项目？'
                  : en
                    ? 'What would you like to work on?'
                    : '今天想完成什么？'}
              </h1>
              <p
                className="mode-description"
                data-measure={starter ? defaultBuildText('starter', en) : modeInfo.build[enIndex]}
              >
                <span>
                  {starter && needsEnvironment ? defaultBuildText('starter', en) : modeInfo[mode][enIndex]}
                </span>
              </p>
              <div className="workspace-links">
                <WorkingFolder name={tools.project.name} en={en} show={props.projects} />
                <button type="button" onClick={props.files}>
                  {en ? 'Browse files' : '浏览文件'}
                  <Icon name="arrow" size={14} />
                </button>
              </div>
              <div className="prompts">
                {allowedModes.map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={unavailable || (m === 'work' && !props.workMode)}
                    title={modeInfo[m][enIndex]}
                    onClick={() => {
                      write(value || (tips[m][enIndex] ?? ''), m);
                      input.current?.focus();
                    }}
                  >
                    <Icon name={m === 'ask' ? 'chat' : m === 'work' ? 'code' : 'task'} />
                    {
                      [
                        {
                          ask: '讨论方案',
                          work: starter ? '新建页面' : '快速修复',
                          build: starter ? '创建个人主页' : '安排开发',
                        },
                        {
                          ask: 'Discuss ideas',
                          work: starter ? 'New page' : 'Quick fix',
                          build: starter ? 'Build a homepage' : 'Delegate work',
                        },
                      ][enIndex]?.[m]
                    }
                  </button>
                ))}
              </div>
            </div>
          )}
          {[...commands.decisions.entries.values()].map(
            (item) =>
              item.state !== 'sending' &&
              thread?.items.some((r) => r.id === item.run) && (
                <div key={item.key} className="wrap warning" role="status">
                  {en ? 'Decision unconfirmed' : '决定待核查'}
                  <button
                    type="button"
                    className="outline"
                    disabled={item.state === 'checking'}
                    onClick={() => void commands.decisions.inspect(item.approval)}
                  >
                    {en ? 'Check original decision' : '核查原决定'}
                  </button>
                </div>
              ),
          )}
          {!!thread?.offset && (
            <button className="older" type="button" disabled={paging} onClick={() => void page(false)}>
              {en ? 'Load newer' : '加载较新记录'} ↓
            </button>
          )}
        </div>
      </div>
      {(more || !!thread?.offset) && (
        <button type="button" className="latest" onClick={latest}>
          ↓ {en ? 'Latest' : '回到最新'}
        </button>
      )}
      {session && !current && !keepComposer && (
        <p role="status" className="muted">
          {en ? 'Checking conversation…' : '正在读取会话…'}
        </p>
      )}
      {!props.mirror && !archived && (!session || !!current || keepComposer) && (
        <Composer
          options={props}
          editor={editor}
          menus={menus}
          history={history}
          model={model}
          preparation={preparation}
          delivery={delivery}
          reviewRun={reviewRun}
        />
      )}
    </section>
  );
}
