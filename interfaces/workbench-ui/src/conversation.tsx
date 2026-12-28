import { useHost } from './host.js';
import type {
  BranchPage,
  MergedHistory,
  BuildOptions,
  ClearPreview,
  Readiness,
  ThreadPage,
  WebCommand,
} from '@omnioperator/wb-contracts';
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AutomaticBuildDelivery } from './automatic-delivery.js';
import type { ChatLinks } from './board/data.js';
import { label } from './board/data.js';
import {
  choiceIntro,
  isPlanReply,
  planChoices,
  planDraft,
  questionFor,
  requestHeading,
} from './board/progress.js';
import { BudgetRequest } from './budget-request.js';
import {
  type AutoBuild,
  type BuildPreflightIssue,
  buildPreflightIssue,
  buildPreflightText,
  defaultBuildText,
  preparing,
} from './build-preflight.js';
import { ReviewAttachment, reviewNotes } from './change-feedback.js';
import { ChangeSummary } from './changes.js';
import {
  type Anchor,
  type Conversation,
  key,
  matchesSource,
  NotSent,
  type Reference,
  type Run,
  type Snapshot,
  type SourcePage,
  type Timeline,
  type Tools,
} from './channel.js';
import { type Grant, type PermissionMode, rememberSubmission } from './chat-approval.js';
import { ContextMeter } from './context-meter.js';
import { type Bookmark, checkPage, useHistory } from './history.js';
import {
  bindWrite,
  matchesRun,
  matchesSave,
  type RecentIntent,
  recoverIntent,
  verifiedIntent,
  type WriteBinding,
} from './intent.js';
import { Text } from './markdown.js';
import { MessageQueue } from './message-queue.js';
import {
  activeMode,
  engineeringMode,
  modes as modeChoices,
  modeInfo,
  textModes,
} from '@omnioperator/workbench-client';
import {
  effortLabel,
  type Models,
  type ModelTuning,
  providerName,
  type SessionModel,
} from './model-config.js';
import { EffortMenu, ModelMenu } from './model-picker.js';
import { ToolObservation } from './observations.js';
import { PermissionPicker } from './permission-picker.js';
import { WorkingFolder } from './projects.js';
import type { useBranchCreation, useChatCommands, useDelivery } from './receipt.js';
import { type OpenReplyFile, ReplyPage, ReplyResources } from './reply-resources.js';
import { conversationName, discussion, requestText } from './request-text.js';
import { type Restore, ResumeTurn } from './resume-turn.js';
import { SessionMenu, type SessionMenuState } from './session-menu.js';
import { type Member, SubagentActivity, WorkerLinks } from './team-activity.js';
import { mainQuery, ToolActivity, toolEvent, useTurnTrace } from './tool-activity.js';
import { TurnApproval } from './turn-approval.js';
import { Preview, useTurnPreview } from './turn-preview.js';
import { interrupted, reasonText, recoverableTurn, referenceStart } from './turn-recovery.js';
import { Confirm, Detail, describe, format, Icon, Mark, Modal, Status, when } from './ui.js';

type Mode = Run['mode'];
type Saved = { text: string; revision: number };
type Save = {
  key: string;
  action: 'save';
  base: number;
  text: string;
  purpose: 'manual' | 'submitted' | 'cleanup';
  notSent?: NotSent;
};
type DraftOutcome = number | Save | undefined;
type Submission = {
  key: string;
  action: 'submit' | 'feedback';
  family?: 'super' | 'direct';
  binding: WriteBinding;
  target: string;
  text: string;
  source?: Anchor;
  draft: number | undefined | Promise<DraftOutcome>;
  created?: boolean;
  title?: string;
};
type Pending = { key: string; action: 'create'; binding: WriteBinding } | Submission | Save;
export type ComposerDraft = {
  dirty?: boolean;
  text: string;
  mode: Mode;
  base: number | undefined;
  pending?: Pending;
};
type Props = {
  openReplyFile: OpenReplyFile;
  replyFiles: boolean;
  projectResults: boolean;
  turnPreview: boolean;
  longTurns: boolean;
  mirror?: boolean;
  retained?: RefObject<boolean>;
  build: AutoBuild;
  defaultMode: Mode;
  defaultPermission: PermissionMode;
  defaultFollowUp: 'queue' | 'steer';
  workerRunning?: boolean;
  workMode: boolean;
  onMode?: (mode: Mode) => void;
  onBusy?: (busy: boolean) => void;
  sendKey: 'enter' | 'modifier';
  obscured: boolean;
  tools: Tools;
  active: boolean;
  direct: boolean;
  preserveComposer: boolean;
  recovery: boolean;
  targetRun: string;
  releaseTarget: () => void;
  workerSource?: NonNullable<Extract<WebCommand, { action: 'create' }>['worker']>;
  intro?: ReactNode;
  environment: () => void;
  menu: SessionMenuState;
  permissions: Map<string, Grant>;
  modes: Map<string, Mode>;
  snapshot: Snapshot;
  session: string;
  epoch: number;
  anchor: Reference | undefined;
  editFeedback: (ref: Reference) => void;
  expired: boolean;
  expire: (source: Anchor, target: string) => void;
  drafts: Map<string, ComposerDraft>;
  branch: ReturnType<typeof useBranchCreation>;
  followChat: (operation: Promise<string | undefined>) => Promise<void>;
  commands: ReturnType<typeof useChatCommands>;
  delivery: ReturnType<typeof useDelivery>;
  bookmarks: Map<string, Bookmark>;
  bookmarkChanged: (point: Bookmark | undefined) => void;
  unavailable: () => void;
  title: (name: string) => void;
  clear: () => void;
  choose: (id: string) => void;
  inspect: (id: string) => void;
  reviews: (r: ChatLinks) => void;
  inbox: () => void;
  openTeam: (run: string, members: Member[]) => void;
  worker: ((run: string, reviewer?: boolean, workerId?: string) => void) | undefined;
  files: () => void;
  projects: () => void;
  connectModel: () => void;
  models: Models;
  tuning: ModelTuning;
  setModelSelection: (id: SessionModel | undefined) => void;
  enterCreated: (target: string, title?: string) => void;
  events: Timeline['events'];
};
const saveLabels = {
  manual: ['草稿保存待核查', 'Draft save unconfirmed'],
  submitted: ['消息已受理，原草稿保存待核查', 'Message accepted. Original draft save unconfirmed.'],
  cleanup: ['消息已受理，草稿清理待核查', 'Message accepted. Draft cleanup unconfirmed.'],
};
const checkLabels = {
  manual: ['核查原保存', 'Check original save'],
  submitted: ['核查原保存并清理已发送的草稿', 'Check save and clear sent draft'],
  cleanup: ['核查草稿清理', 'Check draft cleanup'],
};

function ModelWait({ started, en }: { started: boolean; en: boolean }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 12000);
    return () => window.clearTimeout(timer);
  }, []);
  if (started && !slow) return null;
  return (
    <p className="muted" role="status">
      {slow
        ? en
          ? 'Still waiting for the model. You can cancel this run and switch models. The request may already be billed.'
          : '模型响应较慢，可继续等待，或取消运行后切换模型。已发出的请求可能产生费用。'
        : en
          ? 'Waiting for the model…'
          : '正在等待模型回复…'}
    </p>
  );
}

export function CopyMessage({
  text,
  en,
  question = false,
}: {
  text: string;
  en: boolean;
  question?: boolean;
}) {
  const { writeText } = useHost();
  const [result, show] = useState<'copied' | 'failed'>();
  useEffect(() => {
    if (!result) return;
    const id = setTimeout(() => show(undefined), 2500);
    return () => clearTimeout(id);
  }, [result]);
  async function copy() {
    try {
      await writeText(text);
      show('copied');
    } catch {
      show('failed');
    }
  }
  const label = question ? (en ? 'Copy message' : '复制消息') : en ? 'Copy answer' : '复制回答';
  const manual = question
    ? en
      ? 'Copy manually'
      : '请手动复制'
    : en
      ? 'Select the text to copy it manually.'
      : '复制受限，请选中文字手动复制。';
  return (
    <>
      <button type="button" aria-label={label} title={label} onClick={() => void copy()}>
        <Icon name={result === 'copied' ? 'check' : 'copy'} size={15} />
      </button>
      <small role="status">
        {result === 'copied' ? (en ? 'Copied' : '已复制') : result === 'failed' ? manual : ''}
      </small>
    </>
  );
}

// The model lane reports delegation and tool requests separately. Never
// infer that a requested edit was applied or that a review passed.
function coordination(kind: string, en: boolean, mode?: Run['mode']) {
  if (kind === 'model.plan') return en ? 'Main returned a task plan' : '主会话返回分工方案';
  if (kind === 'model.dispatch') return en ? 'Work session started' : '工作会话开始执行';
  if (kind === 'main.repair')
    return en ? 'Main asked the Worker to investigate a failed check' : 'Main 已安排原 Worker 排查失败原因';
  if (kind === 'main.reporting')
    return en ? 'Main started summarizing the verified changes' : '主会话开始汇总已核对的变更';
  if (kind === 'model.reviewer') return en ? 'Independent review received' : '已收到独立评审意见';
  if (kind === 'model.response' && engineeringMode(mode))
    return mode === 'work'
      ? en
        ? 'Work session completed'
        : '工作会话已完成'
      : en
        ? 'Work returned its result to Main'
        : 'Work 已向主会话回报结果';
  return;
}

const messageClock = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function MessageTurn({
  id,
  en,
  created,
  sender,
  question,
  reference,
  children,
}: {
  id: string;
  en: boolean;
  created?: number;
  sender?: ReactNode;
  question: string;
  reference?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <article className="turn" data-turn={id}>
      {sender && <div className="message-sender">{sender}</div>}
      {question && (
        <div className="question-group">
          <div className="question">
            {question}
            {reference}
          </div>
          <div className="question-actions">
            {created !== undefined && (
              <time dateTime={new Date(created).toISOString()} title={when(created)}>
                {messageClock.format(created)}
              </time>
            )}
            <CopyMessage text={question} en={en} question />
          </div>
        </div>
      )}
      {children}
    </article>
  );
}

function GuidedMessage({ run, en }: { run: Run; en: boolean }) {
  return (
    <div className="guided-message">
      <MessageTurn
        id={run.id}
        en={en}
        created={run.created}
        question={run.input}
        sender={
          <small>
            <Icon name="guide" size={13} />
            {en ? 'Guidance submitted to Worker' : '已向 Worker 提交引导'}
          </small>
        }
      />
    </div>
  );
}

function Turn({
  children,
  guidance,
  waitingForBudget,
  family,
  run,
  previous,
  followUp,
  commands,
  tools,
  events,
  inspect,
  restore,
  environment,
  inbox,
  worker,
  openTeam,
  canApprove,
  projectResults,
  summary,
  cursor,
  epoch,
  grant,
}: Pick<Props, 'tools' | 'events' | 'inspect' | 'inbox' | 'worker' | 'openTeam' | 'commands' | 'epoch'> & {
  children: ReactNode;
  guidance: Run[] | undefined;
  waitingForBudget: boolean;
  family: 'super' | 'direct' | undefined;
  run: Run;
  previous: Run | undefined;
  followUp: ((choice?: 'build' | 'ask', option?: string) => void) | undefined;
  restore: Restore;
  environment: Props['environment'];
  canApprove: boolean;
  projectResults: boolean;
  summary: boolean;
  cursor: number;
  grant: Grant | undefined;
}) {
  const { lang: en } = tools;
  const blocked =
    !tools.allow('chat') || commands.clearing(run.session) || commands.busy('control', run.id, run.revision);
  const [observing, observe] = useState(false);
  const [history, showHistory] = useState(false);
  const relevant = events.filter((e) => e.run === run.id && e.session === run.session);
  const reading = relevant.some((e) => e.kind === 'inspection.started' || e.kind === 'inspection.completed');
  const diff = run.input.indexOf('\n\n[Diff reference ');
  const split = referenceStart(run.input);
  const streamed = relevant.map((e) => e.text ?? '').join('');
  const recoverable = recoverableTurn(run);
  const bridgeStopped = engineeringMode(run.mode) && run.reason === 'BRIDGE_LOST' && run.state === 'failed';
  const checked =
    engineeringMode(run.mode) &&
    run.state === 'completed' &&
    /^Verified isolated candidate [a-f0-9]{64}$/.test(run.answer);
  const text = checked
    ? run.review
      ? en
        ? 'No detailed reply was recorded. Inspect the changes and checks below.'
        : '本轮缺少详细回复，请核对下方变更和检查记录。'
      : en
        ? 'Tests passed again. The original changes show the current review status.'
        : '复验通过。可在原修改下查看验收状态。'
    : run.answer || (run.state === 'running' ? streamed : '');
  const engineering = engineeringMode(run.mode) && !reading && (!checked || run.review);
  const started = relevant.some(
    (e) =>
      [
        'model.plan',
        'model.dispatch',
        'model.assigned',
        'model.reported',
        'model.reviewer',
        'main.reporting',
      ].includes(e.kind) || toolEvent(e.kind),
  );
  // Older failures may have rolled out of the short project event window.
  // Only expose a Worker link if a transcript or handoff actually exists.
  const historical =
    run.state === 'review' ||
    run.state === 'cancelled' ||
    (run.state === 'failed' &&
      (bridgeStopped ||
        run.reason?.startsWith('MODEL_') ||
        ['NO_CHANGE', 'NO_PROGRESS', 'REQUEST_LIMIT', 'TARGET_MISMATCH', 'TARGET_CONTENT'].includes(
          run.reason ?? '',
        )));
  const {
    trace,
    team,
    pending: teamPending,
    failed: teamFailed,
    reload: reloadTeam,
  } = useTurnTrace(
    tools,
    run,
    relevant,
    !!worker && !run.routed && engineering && (started || run.review || historical),
  );
  const hasWorker =
    engineering &&
    (bridgeStopped ||
      run.review ||
      started ||
      !!trace?.developer.assignment ||
      !!trace?.reviewer?.assignment ||
      !!trace?.hasTools);
  const activity =
    (family === 'super' && run.mode === 'ask' && relevant.some((e) => mainQuery(e.kind))) ||
    (engineering &&
      !teamPending &&
      !teamFailed &&
      (!!trace?.hasTools ||
        !!trace?.developer.assignment ||
        !!trace?.reviewer?.assignment ||
        (started && run.state === 'running') ||
        relevant.some((e) => toolEvent(e.kind))));
  const timeline = relevant.filter(
    (e) =>
      !e.text && !toolEvent(e.kind) && !['model.step', 'model.assigned', 'model.reported'].includes(e.kind),
  );
  const answered = run.state === 'completed' && !!run.answer;
  const question = followUp && questionFor(run);
  const plan = followUp && isPlanReply(run, previous);
  const choices = question ? planChoices(run) : [];
  const canInsert = restore.enabled && !restore.text && !restore.hasReference;
  const disabledHint =
    restore.text || restore.hasReference
      ? en
        ? 'Finish your current draft or reference first.'
        : '请先处理当前草稿或引用。'
      : en
        ? 'Waiting for the composer…'
        : '正在准备输入框…';
  function eventName(kind: string) {
    if (family === 'super' && kind === 'run.queued')
      return en ? 'Main received the message' : 'Main 已收到消息';
    if (kind === 'main.guided')
      return en ? 'Main updated the Worker’s instructions' : 'Main 已向 Worker 补充要求';
    if (kind === 'message.guided') return en ? 'Guidance submitted' : '已提交引导';
    if (kind === 'inspection.started') return en ? 'Reading approved snapshots' : '开始分析已批准的文件快照';
    if (kind === 'inspection.completed') return en ? 'Read-only analysis completed' : '只读分析完成';
    const step = coordination(kind, en, run.mode);
    if (step) return step;
    const [type, state] = kind.split('.');
    if (type === 'organization') {
      if (run.mode === 'work') return en ? 'Execution updated' : '执行进度已更新';
      return en ? 'Assignments updated' : '任务分工已更新';
    }
    if (
      type === 'run' ||
      type === 'task' ||
      type === 'approval' ||
      type === 'delivery' ||
      type === 'assignment'
    ) {
      const subject = type === 'approval' ? (en ? 'Permission' : '审批') : label(type, en);
      return subject + ' · ' + label(state, en);
    }
    return en ? 'Progress updated' : '进度已更新';
  }
  const records = timeline.map((e) => (
    <p key={e.sequence}>
      {eventName(e.kind)} · {when(e.at)}
    </p>
  ));
  const traceLabel = en ? 'Observe terminal' : '终端观察';
  const historyLabel = en ? 'Timeline' : '执行时间线';
  const cancellable = ['queued', 'running', 'approval', 'paused'].includes(run.state);
  // Keep the control's space while the first events catch up with the thread.
  const historyButton = !(projectResults && engineeringMode(run.mode)) &&
    (timeline.length > 0 || cancellable) && (
      <button
        type="button"
        className="history-trigger"
        aria-label={historyLabel}
        title={historyLabel + (timeline.length ? ' · ' + timeline.length : '')}
        disabled={!timeline.length}
        aria-expanded={history && !!timeline.length}
        onClick={() => showHistory(!history)}
      >
        <Icon name="history" size={16} />
      </button>
    );
  const historyDetails = history && records.length > 0 && <div className="timeline">{records}</div>;
  async function control(command: 'pause' | 'resume' | 'cancel') {
    await commands.control(run, command);
  }
  if (run.dispatch) {
    const who = run.dispatch.workerId ? 'Worker · ' + run.dispatch.workerId.slice(0, 8) : 'Worker';
    const reply =
      run.dispatch.state === 'included'
        ? en
          ? 'I passed your update to ' + who + '.'
          : '已把补充要求交给 ' + who + '。'
        : run.dispatch.state === 'updating'
          ? en
            ? 'I’ll pass this to ' + who + ' at the next step.'
            : '我会在下一步把这条补充要求交给 ' + who + '。'
          : en
            ? 'I’ll arrange this as a separate task when the current work is done.'
            : '我会在当前工作完成后，单独安排这项任务。';
    return (
      <MessageTurn id={run.id} en={en} created={run.created} question={requestText(run.input, en)}>
        <div className="main-dispatch" data-dispatch={run.dispatch.state}>
          <Text value={reply} />
        </div>
        <div className="response-actions">
          <small className="turn-mode">Super</small>
          <CopyMessage text={reply} en={en} />
        </div>
      </MessageTurn>
    );
  }
  if (run.routed === 'guided') return <GuidedMessage run={run} en={en} />;
  return (
    <MessageTurn
      id={run.id}
      en={en}
      created={run.created}
      question={split < 0 ? requestText(run.input, en) : run.input.slice(0, split)}
      reference={
        split >= 0 && (
          <details>
            <summary>
              {split === diff ? (en ? 'Diff reference' : '差异引用') : en ? 'Source reference' : '源码引用'}
            </summary>
            {requestText(run.input.slice(split + 2), en)}
          </details>
        )
      }
    >
      {guidance?.map((item) => (
        <GuidedMessage key={item.id} run={item} en={en} />
      ))}
      {!answered && !(activity && run.state === 'running') && (
        <header>
          <small className="turn-mode">
            {family === 'super' && run.mode === 'ask' ? 'Super' : textModes[run.mode]}
          </small>
          <small>{when(run.created)}</small>
          {waitingForBudget && run.state === 'queued' ? (
            <span className="status" data-state="pending">
              {en ? 'Awaiting your Worker limit decision' : '等待你确认本轮并发数'}
            </span>
          ) : family === 'super' && run.state === 'queued' ? (
            <span className="status" data-state="running">
              {en ? 'Main is processing…' : 'Main 正在处理…'}
            </span>
          ) : run.delivery === 'working' ? (
            <span className="status" data-state="running">
              {en ? 'Working…' : '正在处理…'}
            </span>
          ) : engineeringMode(run.mode) && run.state === 'review' ? (
            <span className="status" data-state="review">
              {en ? 'Unconfirmed outcome' : '结果未确认'}
            </span>
          ) : interrupted(run) ? (
            <span className="status" data-state={run.state}>
              {en ? 'Interrupted' : '已中断'}
            </span>
          ) : (
            <Status state={run.state} en={en} />
          )}
          {!run.delivery && historyButton}
        </header>
      )}
      {activity && (
        <ToolActivity
          trace={trace}
          events={relevant}
          state={run.state}
          delivery={run.delivery}
          actor={run.mode === 'work' ? 'work' : 'main'}
          request={tools.workerStep && run.mode === 'work' ? tools.request : undefined}
          {...(team && { team })}
          {...(worker && {
            openWorker: (reviewer: boolean, workerId?: string) => worker(run.id, reviewer, workerId),
          })}
          en={en}
        />
      )}
      {run.mode === 'work' && (
        <SubagentActivity team={team} member={team?.members[0]} request={tools.request} en={en} />
      )}
      {text && !(activity && run.delivery === 'working') && <Text value={choiceIntro(text, choices)} />}
      {followUp && (question || plan) && (
        <div className="turn-options">
          {choices.length > 0 && (
            <fieldset className="plan-choices" aria-label={en ? 'Choose a plan' : '选择方案'}>
              {choices.map((option) => (
                <button
                  type="button"
                  key={option}
                  disabled={!canInsert}
                  onClick={() => followUp('ask', option)}
                >
                  <span>{option}</span>
                  <Icon name="arrow" size={14} />
                </button>
              ))}
              <small>
                {canInsert
                  ? en
                    ? 'Choose an option to draft a reply. Review before sending.'
                    : '选择后填入草稿，核对后再发送。'
                  : disabledHint}
              </small>
            </fieldset>
          )}
          {question && (
            <button type="button" className="outline" onClick={() => followUp()}>
              <Icon name="chat" size={14} />
              {run.delivery === 'conflict'
                ? en
                  ? 'Edit the request'
                  : '调整需求'
                : en
                  ? 'Reply'
                  : '补充信息'}
            </button>
          )}
          {plan && !question && (
            <>
              {planDraft(run, true, en, previous) ? (
                <>
                  <button
                    type="button"
                    className="outline"
                    disabled={!canInsert}
                    onClick={() => followUp('build')}
                  >
                    <Icon name="bolt" size={14} />
                    {family === 'direct'
                      ? en
                        ? 'Continue in Work'
                        : '交给 Work 实施'
                      : en
                        ? 'Continue in Super'
                        : '交给 Super 实施'}
                  </button>
                  <button type="button" disabled={!canInsert} onClick={() => followUp('ask')}>
                    {en ? 'Revise plan' : '调整计划'}
                  </button>
                  <small>
                    {canInsert
                      ? en
                        ? 'Edit the draft before sending.'
                        : '先填入草稿，确认发送后才开始。'
                      : disabledHint}
                  </small>
                </>
              ) : (
                <small>
                  {en
                    ? 'Plan too long for a draft. Select the steps to build in your next message.'
                    : '规划较长，请在输入框说明先做哪些步骤。'}
                </small>
              )}
            </>
          )}
        </div>
      )}
      {recoverable && !bridgeStopped && (
        <ResumeTurn key={run.revision} tools={tools} run={run} restore={restore} streamed={streamed} />
      )}
      {bridgeStopped && followUp && (
        <div className="wrap">
          <button type="button" className="outline" onClick={() => followUp()}>
            <Icon name="chat" size={14} />
            {en ? 'Reply' : '回复'}
          </button>
          <button
            type="button"
            className="outline"
            disabled={!canInsert}
            onClick={() => restore.insert(run, split < 0 ? run.input : run.input.slice(0, split))}
          >
            {en ? 'Edit original request' : '编辑原需求'}
          </button>
        </div>
      )}
      {engineeringMode(run.mode) && run.reason && !recoverable && !bridgeStopped && (
        <p className="warning">
          {reading && run.state === 'review'
            ? en
              ? 'Read-only analysis was interrupted. No project program or edit was requested. Usage is unconfirmed, so I did not resubmit.'
              : '只读分析中断了，没有执行项目程序或请求修改。本次用量尚未确认，我没有重复发送。'
            : run.reason === 'CONFLICT' && run.state === 'failed'
              ? en
                ? 'The project changed or the file name is taken. I left your files untouched.'
                : '项目内容有变化或文件名已被占用。我没有覆盖原文件。'
              : run.reason === 'TEST_FAILED'
                ? en
                  ? 'The changes failed the checks. I did not save them.'
                  : '修改没有通过检查，未保存到项目。'
                : run.state === 'review' || run.reason === 'REVIEW'
                  ? (run.reason.startsWith('MODEL_') || run.reason === 'REQUEST_LIMIT'
                      ? reasonText(run.reason, en) + ' '
                      : '') +
                    (en
                      ? 'I could not confirm the outcome, so I stopped to avoid repeating the operation. You can continue chatting here.'
                      : '我还不能确认结果。为避免重复修改，我已暂停操作。你可以在这里继续提问。')
                  : run.reason === 'UNAVAILABLE'
                    ? en
                      ? 'I could not start the task. Your project files are unchanged.'
                      : '我暂时无法开始修改，项目文件保持原样。'
                    : reasonText(run.reason, en)}
        </p>
      )}
      {run.state === 'running' &&
        !run.delivery &&
        !activity &&
        (engineeringMode(run.mode) ? (
          <p className="muted">
            {reading
              ? en
                ? 'Analyzing approved snapshots…'
                : '正在只读分析已批准的文件快照…'
              : run.mode === 'work'
                ? en
                  ? 'Working directly in this conversation…'
                  : '正在当前会话中执行开发任务…'
                : relevant.some((event) => event.kind === 'main.reporting')
                  ? en
                    ? 'Main is summarizing the verified changes…'
                    : '主会话正在汇总已核对的变更…'
                  : en
                    ? 'Main is coordinating the work…'
                    : '主会话正在协调开发任务…'}
          </p>
        ) : (
          <ModelWait key={text.length} started={!!text} en={en} />
        ))}
      {answered && run.delivery === 'saved' && run.webPage && <ReplyPage page={run.webPage} />}
      {teamFailed && (
        <button type="button" className="outline worker-link" onClick={reloadTeam}>
          {en ? 'Reload Worker' : '重新读取 Worker'}
        </button>
      )}
      {worker &&
        run.mode === 'build' &&
        hasWorker &&
        !teamPending &&
        !teamFailed &&
        (team && team.members.length > 1 ? (
          <WorkerLinks
            team={team}
            state={run.state}
            en={en}
            open={(id) => worker(run.id, false, id)}
            compare={() => openTeam(run.id, team.members)}
          />
        ) : (
          <button type="button" className="outline worker-link" onClick={() => worker(run.id)}>
            <Icon name="chat" size={15} />
            {en ? 'View Worker conversation' : '查看 Worker 会话'}
            <Icon name="arrow" size={13} />
          </button>
        ))}
      {!answered && historyDetails}
      {canApprove && run.state === 'approval' && (
        <TurnApproval
          tools={tools}
          run={run}
          epoch={epoch}
          cursor={cursor}
          decisions={commands.decisions}
          projectResults={projectResults}
          grant={grant}
        />
      )}
      {summary && (
        <ChangeSummary
          key={'changes:' + run.revision}
          tools={tools}
          run={run.id}
          inspect={inspect}
          saved={run.delivery === 'saved'}
        />
      )}
      {children}
      <div className={answered ? 'response-actions' : 'wrap'}>
        {answered && (
          <>
            <small className="turn-mode">
              {family === 'super' && run.mode === 'ask' ? 'Super' : textModes[run.mode]}
            </small>
            <CopyMessage text={text} en={en} />
            {!run.delivery && historyButton}
          </>
        )}
        {run.review && !summary && run.delivery !== 'working' && (
          <button type="button" className="outline" onClick={() => inspect(run.id)}>
            <Icon name="diff" />
            {run.delivery ? (en ? 'View changes' : '查看变更') : en ? 'Inspect changes' : '审查差异与证据'}
          </button>
        )}
        {!run.delivery &&
          engineeringMode(run.mode) &&
          run.state === 'failed' &&
          !recoverable &&
          !bridgeStopped &&
          run.reason !== 'TEST_FAILED' && (
            <button type="button" className="outline" onClick={environment}>
              {en ? 'Check environment' : '检查执行环境'}
            </button>
          )}
        {!run.delivery &&
          run.terminal &&
          !reading &&
          engineeringMode(run.mode) &&
          (!answered || checked || run.review) && (
            <button
              type="button"
              className={answered ? undefined : 'outline'}
              aria-label={traceLabel}
              title={traceLabel}
              aria-expanded={observing}
              onClick={() => observe((v) => !v)}
            >
              {answered ? <Icon name="code" size={16} /> : traceLabel}
            </button>
          )}
        {!canApprove && run.state === 'approval' && (
          <button type="button" className="primary" onClick={inbox}>
            {en ? 'View approval' : '查看审批范围'}
          </button>
        )}
        {!(family === 'super' && run.state === 'queued') && ['queued', 'paused'].includes(run.state) && (
          <button
            type="button"
            className="outline"
            disabled={blocked}
            onClick={() => void control(run.state === 'paused' ? 'resume' : 'pause')}
          >
            {run.state === 'paused' ? (en ? 'Resume' : '继续') : en ? 'Pause' : '暂停'}
          </button>
        )}
        {cancellable && !(canApprove && run.state === 'approval') && (
          <Confirm
            label={en ? 'Cancel run' : '取消运行'}
            title={en ? 'Cancel this run?' : '取消本次运行？'}
            disabled={blocked}
            run={() => control('cancel')}
          >
            <p>
              {when(run.created)} ·{' '}
              {en
                ? 'Disclosed content cannot be recalled. Unknown effects remain under review.'
                : '已经外发的内容无法撤回。效果未明的工程操作仍需核查。'}
            </p>
          </Confirm>
        )}
        {answered && <time dateTime={new Date(run.created).toISOString()}>{when(run.created)}</time>}
      </div>
      {answered && historyDetails}
      {observing && <ToolObservation key={'trace:' + run.revision} tools={tools} run={run.id} />}
    </MessageTurn>
  );
}
function MergedMessages({
  session,
  tools,
  choose,
  cursor,
}: {
  session: string;
  tools: Tools;
  choose: (id: string) => void;
  cursor: number;
}) {
  const { request, project, generation, lang: en } = tools;
  const [trail, move] = useState([0]);
  const [result, set] = useState<MergedHistory>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    const after = trail.at(-1) ?? 0;
    const controller = new AbortController();
    const { signal } = controller;
    fail(false);
    void request<MergedHistory>(
      { action: 'mergedHistory', session, watermark: after ? cursor : 0, after },
      signal,
    )
      .then((page) => {
        if (signal.aborted) return;
        if (
          page.project !== project.id ||
          page.trust !== project.trust ||
          page.generation !== generation ||
          page.session !== session ||
          (after > 0 && page.cursor !== cursor) ||
          (page.next !== null && page.next <= after)
        )
          throw Error('CONFLICT');
        set(page);
      })
      .catch(() => {
        if (!signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, [request, project.id, project.trust, generation, session, trail, cursor]);
  const after = trail.at(-1) ?? 0;
  if (failed)
    return (
      <button
        type="button"
        onClick={() => {
          move([0]);
          tools.refresh();
        }}
      >
        {en ? 'Reload merged history' : '重新读取合并记录'}
      </button>
    );
  if (!result) return <p className="muted">{en ? 'Loading messages…' : '正在读取合并记录…'}</p>;
  const next = result.next;
  return (
    <section className="merged-history" aria-label={en ? 'Merged history' : '合并记录'}>
      {next !== null && (
        <button
          type="button"
          className="older"
          onClick={() => {
            set(undefined);
            move([...trail, next]);
          }}
        >
          {en ? 'Earlier messages' : '更早的合并消息'} ↑
        </button>
      )}
      {result.items.toReversed().map((item) => {
        const user = item.role === 'user';
        const id = item.run + '-' + item.role;
        const name = tools.mergedSessions?.get(item.session) ?? (en ? 'Source conversation' : '来源会话');
        return (
          <MessageTurn
            key={id}
            id={'merged-' + id}
            en={en}
            created={item.at}
            question={user ? requestText(item.text, en) : ''}
            sender={
              <button
                type="button"
                className="merged-source"
                title={when(item.at)}
                onClick={() => choose(item.session)}
              >
                <Icon name="history" size={13} />
                <span>{name}</span> · {user ? (en ? 'You' : '你') : 'Super'} · {messageClock.format(item.at)}
                <Icon name="arrow" size={12} />
              </button>
            }
          >
            {!user &&
              (item.text ? (
                <>
                  <Text value={item.text} />
                  <div className="response-actions">
                    <CopyMessage text={item.text} en={en} />
                  </div>
                </>
              ) : (
                <Status state={item.state} en={en} />
              ))}
          </MessageTurn>
        );
      })}
      {after > 0 && (
        <button
          type="button"
          className="older"
          onClick={() => {
            set(undefined);
            move(trail.slice(0, -1));
          }}
        >
          {en ? 'Newer messages' : '较新的合并消息'} ↓
        </button>
      )}
      <div className="merge-line">{en ? 'Merged history ends here' : '以上为合并记录'}</div>
    </section>
  );
}

function BranchContext({ thread, tools }: { thread: ThreadPage; tools: Tools }) {
  const { lang: en, request, error, refresh } = tools;
  const count = thread.branchCount ?? thread.branch.length;
  const [rows, show] = useState(() => thread.branch.map((exchange, n) => ({ ordinal: n + 1, exchange })));
  const [busy, pending] = useState(false);
  const sequence = useRef(0);
  const loading = useRef(false);
  useLayoutEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  async function load() {
    if (loading.current || rows.length >= count) return;
    loading.current = true;
    const token = ++sequence.current;
    pending(true);
    try {
      const row = await request<BranchPage>({
        action: 'branchHistory',
        session: thread.current.id,
        after: rows.length,
        watermark: thread.cursor,
      });
      if (token !== sequence.current) return;
      checkPage(row, rows.length, count, thread.cursor);
      show([...rows, ...row.items.map((exchange, n) => ({ ordinal: rows.length + n + 1, exchange }))]);
    } catch (e) {
      if (token === sequence.current) {
        error(e);
        refresh();
      }
    } finally {
      if (token === sequence.current) {
        loading.current = false;
        pending(false);
      }
    }
  }
  if (!count) return null;
  return (
    <details
      className="branch-context"
      onToggle={(e) => {
        if (e.currentTarget.open && !rows.length) void load();
      }}
    >
      <summary>
        {en ? 'Branch context' : '分支来源'} · {count}
      </summary>
      {rows.map(({ ordinal, exchange }) => (
        <details key={ordinal}>
          <summary>
            {ordinal} · {Array.from(requestText(exchange.input, en)).slice(0, 64).join('')}
            {exchange.input.length > 64 ? '…' : ''}
          </summary>
          <Detail
            data={{
              [en ? 'You' : '你']: requestText(exchange.input, en),
              [en ? 'Assistant' : '回复']: requestText(exchange.answer, en),
            }}
          />
        </details>
      ))}
      {rows.length < count && (
        <button type="button" disabled={busy} onClick={() => void load()}>
          {busy ? (en ? 'Loading…' : '加载中…') : en ? 'Load more context' : '继续加载分支'} · {rows.length} /{' '}
          {count}
        </button>
      )}
    </details>
  );
}

function SessionActions({
  menu,
  branch,
  choose,
  canBranch,
  canArchive,
  worker,
  change,
  thread,
  tools,
  draftRevision,
  disabled,
  commands,
  followChat,
}: Pick<Props, 'tools' | 'commands' | 'followChat' | 'menu' | 'branch' | 'choose'> & {
  canBranch: boolean;
  canArchive: boolean;
  worker: boolean;
  change: (state: 'archive' | 'resume') => Promise<void>;
  thread: ThreadPage;
  draftRevision: number | undefined;
  disabled: boolean;
}) {
  const { request, project, lang: en } = tools;
  const current = thread.current;
  type Target = Extract<WebCommand, { action: 'clearPreview' }>;
  const [review, show] = useState<{ target: Target; preview?: ClearPreview | null }>();
  const preview = review?.preview;
  const label = en ? 'Clear' : '清除';
  async function open() {
    const target: Target = {
      action: 'clearPreview',
      session: current.id,
      revision: current.revision,
      watermark: thread.cursor,
    };
    show({ target });
    // An identical session and watermark may be opened twice. Only the
    // response belonging to this particular opening can enable confirmation.
    const receive = (value: ClearPreview | null) =>
      show((visible) => (visible?.target === target ? { target, preview: value } : visible));
    try {
      const result = await request<ClearPreview>(target);
      if (
        result.project !== project.id ||
        result.trust !== project.trust ||
        result.session !== target.session ||
        result.revision !== target.revision ||
        result.watermark !== target.watermark ||
        !Number.isSafeInteger(result.draftRevision) ||
        result.draftRevision < 0 ||
        typeof result.hasDraft !== 'boolean' ||
        (result.hasDraft && !result.draftRevision) ||
        typeof result.intervention !== 'boolean' ||
        typeof result.digest !== 'string' ||
        !/^[0-9a-f]{64}$/.test(result.digest)
      )
        throw Error('REVIEW');
      receive(result);
    } catch {
      receive(null);
    }
  }
  const close = () => show(undefined);
  const changed =
    preview === null || (!!preview && current.state === 'open' && preview.draftRevision !== draftRevision);
  const ready = preview && !disabled && !changed;
  const archived = current.state === 'archived';
  function dismiss() {
    menu.toggle(false);
    menu.trigger.current?.focus({ preventScroll: true });
  }
  const actions = (
    <>
      {current.parent && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            dismiss();
            if (current.parent) choose(current.parent);
          }}
        >
          <Icon name="history" size={16} />
          {en ? 'Parent conversation' : '返回父会话'}
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        disabled={!canBranch}
        onClick={() => {
          dismiss();
          void followChat(branch.create(current));
        }}
      >
        <Icon name="branch" size={16} />
        {en ? 'Branch' : '分支'}
      </button>
      {!worker && (
        <>
          {' '}
          <button
            type="button"
            role="menuitem"
            disabled={!canArchive}
            onClick={() => {
              dismiss();
              void change(archived ? 'resume' : 'archive');
            }}
          >
            <Icon name={archived ? 'restore' : 'archive'} size={16} />
            {archived ? (en ? 'Restore' : '恢复') : en ? 'Archive' : '归档'}
          </button>
          <button
            type="button"
            role="menuitem"
            className="clear-action"
            disabled={disabled}
            onClick={() => {
              dismiss();
              void open();
            }}
          >
            <Icon name="trash" size={16} />
            {label}
          </button>
        </>
      )}
    </>
  );
  return (
    <>
      {menu.open && (
        <SessionMenu trigger={menu.trigger} toggle={menu.toggle} en={en}>
          {actions}
        </SessionMenu>
      )}
      {review && (
        <Modal title={en ? 'Clear session content?' : '清除会话内容？'} close={close}>
          <b>{conversationName(current, en)}</b>
          <p>
            {en
              ? 'This permanently clears conversation text, drafts and eligible candidate data.'
              : '这将永久清除会话正文、草稿与符合条件的候选数据。'}
          </p>
          <p>
            {en
              ? 'Copies of earlier exchanges in other branches will remain. Clear those branches separately to remove them.'
              : '其他分支仍会保留已复制的问答副本。如需删除，请分别清除这些分支。'}
          </p>
          <p role="status">
            {changed ? (
              en ? (
                'Could not confirm the current version. Reopen the session and check the draft.'
              ) : (
                '无法确认当前版本。请重新打开会话并核对草稿。'
              )
            ) : !preview ? (
              en ? (
                'Checking session…'
              ) : (
                '正在核对会话…'
              )
            ) : (
              <>
                <span data-session-revision={preview.revision} data-draft-revision={preview.draftRevision}>
                  {preview.hasDraft
                    ? en
                      ? 'Your saved draft will also be deleted.'
                      : '已保存的草稿也会一起删除。'
                    : en
                      ? 'No saved draft.'
                      : '没有已保存的草稿。'}
                </span>
                {preview.intervention &&
                  (en ? ' · This also removes the next intervention.' : ' · 将同时移除下一次介入设置。')}
              </>
            )}
          </p>
          <footer>
            <button type="button" onClick={close}>
              取消 / Cancel
            </button>
            <button
              type="button"
              className="primary"
              disabled={!ready}
              onClick={() => {
                if (!ready) return;
                close();
                void followChat(
                  commands.clearSession(preview).then((accepted) => (accepted ? '' : undefined)),
                );
              }}
            >
              {label}
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}

export function Chat(props: Props) {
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

function ChatBody(props: Props) {
  const { tools, snapshot, session, epoch, choose, events, anchor, clear } = props;
  const { request, error, lang: en, refresh } = tools;
  const { drafts, modes, title, bookmarks, unavailable: missing } = props;
  const [cached] = useState(() => drafts.get(session));
  const [pending, track] = useState<Pending | undefined>(cached?.pending);
  const [conflict, compare] = useState<Saved>();
  const sending = useRef(false),
    mounted = useRef(true);
  const receiving = () => mounted.current || props.retained?.current;
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const {
    scroller,
    scroll,
    thread,
    headPage,
    more,
    page,
    paging,
    latest: followLatest,
  } = useHistory({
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
  const [value, edit] = useState(cached?.text ?? ''),
    [selectedMode, select] = useState<Mode | undefined>(modes.get(session) ?? cached?.mode),
    [sent, setSent] = useState<{ session: string; text: string }>();
  const [newPermission, setNewPermission] = useState<PermissionMode>(props.defaultPermission);
  const newPermissionTouched = useRef(false);
  useLayoutEffect(() => {
    if (session) {
      newPermissionTouched.current = false;
      return;
    }
    if (!newPermissionTouched.current) setNewPermission(props.defaultPermission);
  }, [session, props.defaultPermission]);
  const worker = props.workerSource;
  const [acceptedFamily, lockFamily] = useState<{ session: string; family: 'super' | 'direct' }>();
  const family = worker
    ? 'direct'
    : ((headPage?.current.id === session ? headPage.family : undefined) ??
      (acceptedFamily?.session === session ? acceptedFamily.family : undefined));
  const allowedModes = modeChoices.filter((m) =>
    worker
      ? m === 'ask' || (worker.role === 'developer' && m === 'work')
      : !family || (family === 'super' ? m === 'build' : m !== 'build'),
  );
  const loadingModes = !!(session && tools.families && !family && headPage?.current.id !== session);
  const preferred = activeMode(
    selectedMode ?? modes.get(session) ?? cached?.mode ?? headPage?.items[0]?.mode ?? props.defaultMode,
  );
  const mode = allowedModes.includes(preferred) ? preferred : (allowedModes[0] ?? 'ask');
  const { onMode } = props;
  useLayoutEffect(() => {
    onMode?.(mode);
  }, [mode, onMode]);
  const [buildCheck, setBuildCheck] = useState<
    { status: 'idle' | 'checking' | 'error' } | { status: 'ready'; readiness: Readiness }
  >({ status: 'idle' });
  const canRead = props.active && tools.allow('chat');
  // Super and Work share the same environment. Switching between them must
  // not invalidate a result (or a read in flight). Sending still checks afresh.
  const needsEnvironment = engineeringMode(mode);
  const checkSequence = useRef(0);
  const { state: buildState, check: recheckDefaults } = props.build;
  // Paired pages can read an existing declaration but never receive the
  // direct window's automatic setup projection.
  const awaitingDefaults = props.build.enabled && buildState === undefined;
  const checkBuild = useCallback(async () => {
    const id = ++checkSequence.current;
    setBuildCheck({ status: 'checking' });
    try {
      const readiness = await request<Readiness>({ action: 'readiness' });
      if (id !== checkSequence.current) return undefined;
      setBuildCheck({ status: 'ready', readiness });
      if (readiness.state === 'expiring' || readiness.state === 'expired') recheckDefaults();
      return readiness;
    } catch {
      if (id === checkSequence.current) setBuildCheck({ status: 'error' });
      return undefined;
    }
  }, [request, recheckDefaults]);
  useEffect(() => {
    if (!needsEnvironment || !canRead || props.obscured || awaitingDefaults || preparing(buildState)) {
      checkSequence.current++;
      setBuildCheck({ status: 'idle' });
      return;
    }
    void checkBuild();
  }, [needsEnvironment, canRead, props.obscured, checkBuild, awaitingDefaults, buildState]);
  useEffect(() => {
    if (buildCheck.status !== 'ready' || buildCheck.readiness.state !== 'declared') return;
    const until = buildCheck.readiness.expires - Date.now() - 15000;
    const timer = window.setTimeout(
      () => void checkBuild(),
      Math.max(1000, Math.min(2147483647, until + 10)),
    );
    return () => window.clearTimeout(timer);
  }, [buildCheck, checkBuild]);
  const [modelOpen, setModelOpen] = useState<'model' | 'effort'>();
  const pickerId = useId();
  const effortButton = useRef<HTMLButtonElement>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const [permissionOpen, setPermissionOpen] = useState(false);
  const permissionButton = useRef<HTMLButtonElement>(null);
  const permissionMenu = useRef<HTMLDivElement>(null);
  const [, permissionChanged] = useState(0);
  const [composing, setComposing] = useState(false);
  const [phase, setPhase] = useState<'checking' | 'sending'>(),
    [rev, revision] = useState<number | undefined>(cached?.base);
  const busy = !!phase;
  const { onBusy } = props;
  useLayoutEffect(() => onBusy?.(busy || !!pending), [busy, pending, onBusy]);
  const saving = useRef<Promise<DraftOutcome> | undefined>(undefined);
  const [savingDraft, setSavingDraft] = useState(false);
  const draftRead = useRef(0);
  // Reverting an unsaved edit to the current draft must not create a new
  // revision. Only a matching read or confirmed save establishes that baseline.
  const savedDraft = useRef<(Saved & { session: string }) | undefined>(undefined);
  const [failedRead, setFailedRead] = useState<string>();
  const input = useRef<HTMLTextAreaElement>(null);
  const quote = useRef<HTMLButtonElement>(null);
  const modelButton = useRef<HTMLButtonElement>(null);
  const contextButton = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const contextMenu = useRef<HTMLDivElement>(null);
  const checkButton = useRef<HTMLButtonElement>(null);
  const comparison = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(false);
  useLayoutEffect(() => {
    if (!returnFocus.current || pending || busy) return;
    returnFocus.current = false;
    if (document.hidden || document.activeElement !== document.body) return;
    const target = comparison.current ?? input.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [pending, busy]);
  function releaseSave() {
    returnFocus.current = document.activeElement === checkButton.current && !document.hidden;
    track(undefined);
  }
  useEffect(() => {
    if (anchor) quote.current?.focus();
  }, [anchor]);
  useLayoutEffect(() => {
    if (!modelOpen && !contextOpen && !permissionOpen) return;
    const trigger =
      modelOpen === 'effort'
        ? effortButton.current
        : modelOpen
          ? modelButton.current
          : permissionOpen
            ? permissionButton.current
            : contextButton.current;
    const menu = modelOpen ? picker.current : permissionOpen ? permissionMenu.current : contextMenu.current;
    if (!trigger || !menu) return;
    function dismiss() {
      setModelOpen(undefined);
      setContextOpen(false);
      setPermissionOpen(false);
    }
    const place = () => {
      const rect = trigger.getBoundingClientRect();
      const w = document.documentElement.clientWidth;
      menu.style.left =
        Math.max(
          8,
          Math.min(w - menu.offsetWidth - 8, modelOpen ? rect.right - menu.offsetWidth : rect.left),
        ) + 'px';
      if (rect.top > innerHeight - rect.bottom) {
        menu.style.bottom = innerHeight - rect.top + 6 + 'px';
        menu.style.top = 'auto';
        menu.style.maxHeight = Math.max(56, rect.top - 14) + 'px';
      } else {
        menu.style.top = rect.bottom + 6 + 'px';
        menu.style.bottom = 'auto';
        menu.style.maxHeight = Math.max(56, innerHeight - rect.bottom - 14) + 'px';
      }
    };
    place();
    const search = menu.querySelector<HTMLInputElement>('input[type=search]');
    const buttons = () =>
      Array.from(
        menu.querySelectorAll<HTMLButtonElement>(search ? '[role=menuitemradio]:enabled' : 'button:enabled'),
      );
    const initial = menu.querySelector<HTMLButtonElement>('[aria-checked=true]:enabled') ?? buttons()[0];
    (search ?? initial)?.focus({ preventScroll: true });
    initial?.scrollIntoView({ block: 'nearest' });
    const close = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
        trigger.focus({ preventScroll: true });
      } else if (modelOpen === 'effort' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        const levels = buttons().filter((button) => button.hasAttribute('data-effort'));
        const n = levels.indexOf(document.activeElement as HTMLButtonElement);
        if (n < 0) return;
        e.preventDefault();
        levels[(n + (e.key === 'ArrowLeft' ? -1 : 1) + levels.length) % levels.length]?.focus();
      } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
        if (search && e.target === search && (e.key === 'Home' || e.key === 'End')) return;
        e.preventDefault();
        const items = buttons();
        if (search && e.target === search) {
          (e.key === 'ArrowDown' ? items[0] : items.at(-1))?.focus();
          return;
        }
        const n = items.indexOf(document.activeElement as HTMLButtonElement);
        const target =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : (n + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
        items[target]?.focus();
      }
    };
    const outside = (e: Event) => {
      if (e.target instanceof Node && !menu.contains(e.target) && !trigger.contains(e.target)) dismiss();
    };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    window.addEventListener('keydown', close, true);
    window.addEventListener('pointerdown', outside);
    window.addEventListener('focusin', outside);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('keydown', close, true);
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('focusin', outside);
    };
  }, [modelOpen, contextOpen, permissionOpen]);
  const current = thread?.current,
    ime = useRef(false);
  const enIndex = en ? 1 : 0;
  const loadDraft = useCallback(async () => {
    const row = await request<Saved & { trust: number }>({ action: 'draft', session });
    if (
      row.trust !== tools.project.trust ||
      typeof row.text !== 'string' ||
      !Number.isSafeInteger(row.revision) ||
      row.revision < 0
    )
      throw Error('REVIEW');
    return row;
  }, [request, session, tools.project.trust]);
  useEffect(() => {
    if (props.mirror || !session || current?.state !== 'open' || failedRead === session) return;
    const read = ++draftRead.current;
    void loadDraft()
      .then((d) => {
        if (read !== draftRead.current) return;
        const local = drafts.get(session);
        if (local?.pending?.action === 'save') return;
        // Typing during the first read can overtake a previously cleared
        // draft. An empty slot is safe to adopt only before we have a base.
        const firstEmpty = local?.base === undefined && !d.text;
        if (local && !firstEmpty && (local.base ?? 0) !== d.revision && local.text !== d.text) {
          compare(d);
          return;
        }
        savedDraft.current = { session, text: d.text, revision: d.revision };
        if (!local) edit(d.text);
        else local.base = d.revision;
        revision(d.revision);
      })
      .catch(() => {
        if (read === draftRead.current) setFailedRead(session);
      });
    return () => {
      draftRead.current++;
    };
  }, [loadDraft, session, current?.state, failedRead, drafts, props.mirror]);
  useLayoutEffect(() => {
    if (!session || pending || drafts.has(session) || selectedMode !== undefined) return;
    const remembered = modes.get(session) ?? cached?.mode ?? headPage?.items[0]?.mode;
    if (remembered) {
      modes.set(session, remembered);
      select(remembered);
    }
  }, [session, pending, drafts, modes, selectedMode, cached, headPage]);
  useEffect(() => {
    if (sent?.session === session && thread) setSent(undefined);
  }, [sent, session, thread]);
  function write(text: string, selection: Mode, base = rev) {
    showNotSent(undefined);
    const requested = activeMode(selection);
    const choice = allowedModes.includes(requested) ? requested : mode;
    // Editing while the original save is in flight must not discard its key.
    const dirty = text !== value || drafts.get(session)?.dirty || !!conflict;
    const stored = savedDraft.current;
    if (
      !pending &&
      !conflict &&
      ((!session && !text) ||
        (stored?.session === session && stored.revision === base && stored.text === text))
    )
      drafts.delete(session);
    else drafts.set(session, { text, mode: choice, base, ...(pending && { pending }), dirty });
    modes.set(session, choice);
    edit(text);
    select(choice);
  }
  function recoverRun(run: Run, text: string) {
    if (
      run.session !== session ||
      !recoverableTurn(run) ||
      !canRestore ||
      sending.current ||
      document.hidden ||
      value ||
      anchor ||
      !text.trim()
    )
      return;
    write(text, activeMode(run.mode));
    input.current?.focus({ preventScroll: true });
  }
  function resolve(row: Saved, keep: boolean) {
    compare(undefined);
    revision(row.revision);
    if (keep) write(value, mode, row.revision);
    else {
      drafts.delete(session);
      edit(row.text);
    }
  }
  async function persist(command: Save): Promise<Saved> {
    const { text, key, base } = command;
    const body = { action: 'save', key, revision: base, text, session } satisfies WebCommand;
    const result = await request<{ revision: number }>(body).catch(async (error: unknown) => {
      if (!props.projectResults || error instanceof NotSent || !receiving()) throw error;
      // A draft acknowledgement can be lost independently of a submit.
      // Adopt only the original accepted revision, never a newer writer's text.
      const receipt = await recoverIntent(request, command, bindWrite(tools.project, body));
      if (!receipt || receipt.reference !== undefined || !receiving()) throw error;
      if (receipt.state === 'declined') {
        if (receipt.reason === 'CONFLICT') throw Error('CONFLICT');
        throw new NotSent(receipt.reason ?? 'DENIED');
      }
      const saved = await loadDraft();
      if (saved.revision !== receipt.revision || saved.text !== text) throw Error('CONFLICT');
      return saved;
    });
    if (result.revision !== base + 1) throw Error('REVIEW');
    return { text, revision: result.revision };
  }
  function finishSave(command: Save, base: number, next?: Saved) {
    if (!active(command)) return;
    draftRead.current++;
    const local = drafts.get(session);
    if (
      local &&
      base === command.base + 1 &&
      local.text === command.text &&
      (!next || next.revision === base)
    )
      drafts.delete(session);
    else if (local) {
      delete local.pending;
      local.base = base;
    }
    if (base === command.base + 1) savedDraft.current = { session, revision: base, text: command.text };
    // Never promote a concurrent revision to the base of a local edit.
    compare(next && next.revision > base ? next : undefined);
    revision(base);
    releaseSave();
  }
  async function save(command: Save): Promise<DraftOutcome> {
    try {
      const result = await persist(command);
      if (active(command)) finishSave(command, result.revision);
      else if (receiving()) {
        // A submit may have overtaken this save. Its own key stays pinned.
        const local = drafts.get(session);
        if (local?.pending?.action === 'submit' || local?.pending?.action === 'feedback') {
          draftRead.current++;
          local.base = result.revision;
          revision(result.revision);
        }
      }
      return result.revision;
    } catch (e) {
      if (e instanceof NotSent) {
        command.notSent = e;
        if (active(command)) {
          finishSave(command, command.base);
          error(e);
        }
        return undefined;
      }
      // A transport error labelled CONFLICT is not proof of refusal.
      // Only the host's original receipt can release the edit for comparison.
      if (active(command) && e instanceof Error && e.message === 'CONFLICT') {
        setSavingDraft(false);
        setPhase('checking');
        try {
          await inspectSave(command);
        } finally {
          if (receiving()) setPhase(undefined);
        }
      }
      return command;
    }
  }
  const draftFits = props.longTurns ? Array.from(value).length <= 32768 : value.length <= 4096;
  function saveDraft() {
    if (
      rev === undefined ||
      failedRead === session ||
      current?.state !== 'open' ||
      conflict ||
      saving.current ||
      sending.current ||
      pending ||
      !tools.allow('chat') ||
      !draftFits ||
      ime.current
    )
      return;
    const command: Save = { action: 'save', purpose: 'manual', key: key(), text: value, base: rev };
    pin(command);
    setSavingDraft(true);
    saving.current = save(command)
      .catch((e) => {
        if (active(command)) error(e);
        return command;
      })
      .finally(() => {
        saving.current = undefined;
        if (receiving()) setSavingDraft(false);
      });
  }
  function active(command: Pending) {
    return receiving() && drafts.get(session)?.pending === command;
  }
  function finishCleanup(command: Save, next: Saved) {
    if (!active(command)) return;
    draftRead.current++;
    // A refused clear leaves the submitted revision on the host. Keep the
    // empty local edit in this binding until a newer revision is observed.
    if (next.revision === command.base) {
      drafts.set(session, { text: '', mode, base: command.base });
      edit('');
    } else {
      drafts.delete(session);
      edit(next.text);
      savedDraft.current = { session, revision: next.revision, text: next.text };
    }
    compare(undefined);
    revision(next.revision);
    releaseSave();
  }
  async function accepted(command: Submission) {
    // Pin the revision at dispatch, even if the save acknowledgement was
    // overtaken by the run. A later read can describe another writer's draft.
    if (command.family && active(command)) lockFamily({ session: command.target, family: command.family });
    const base = await command.draft;
    if (!active(command)) return;
    draftRead.current++;
    compare(undefined);
    edit('');
    clear();
    latest();
    refresh();
    if (typeof base === 'object') {
      // The message is already accepted. Resolve its independent save first.
      const original: Save = { ...base, purpose: 'submitted' };
      drafts.set(session, { text: '', mode, base: base.base, pending: original });
      track(original);
      return;
    }
    if (!session && command.target) {
      // Keep the submitted turn and the mounted editor in place while the
      // first authoritative thread page is read. This avoids a blank frame
      // and lets the new session inherit its selected choices atomically.
      setSent({ session: command.target, text: command.text });
      props.permissions.delete('');
      props.enterCreated(command.target, command.created ? command.title : undefined);
      drafts.delete(session);
      track(undefined);
      return;
    }
    // Revision zero means there was no persisted draft to clear. Keep the
    // same no-op path for an unknown outcome instead of creating a save.
    if (base === undefined || base === 0) {
      drafts.delete(session);
      track(undefined);
      return;
    }
    await cleanupDraft(base);
  }
  async function cleanupDraft(base: number) {
    // Acknowledging the run never acknowledges the separate draft write.
    // Switch keys before dispatch so a remount can only query this save.
    const cleanup: Save = { action: 'save', purpose: 'cleanup', key: key(), base, text: '' };
    drafts.set(session, { text: '', mode, base, pending: cleanup });
    track(cleanup);
    try {
      finishCleanup(cleanup, await persist(cleanup));
    } catch (e) {
      if (!active(cleanup)) return;
      if (e instanceof NotSent) {
        finishCleanup(cleanup, { text: '', revision: base });
        error(e);
      } else if (e instanceof Error && e.message === 'CONFLICT') {
        try {
          await inspectSave(cleanup);
        } catch (reason) {
          if (active(cleanup)) error(reason);
        }
      } else error(Error('REVIEW'));
    }
  }
  // Pin the command before sending. A lost reply or remounted composer must
  // reconcile the original key and must never silently create a second run.
  function pin(command?: Pending) {
    if (command) drafts.set(session, { text: value, mode, base: rev, pending: command });
    else {
      const local = drafts.get(session);
      if (local) delete local.pending;
    }
    if (receiving()) track(command);
  }
  // A session can exist even if its first message was not dispatched. Keep
  // the draft there for a deliberate send, without creating another session.
  function keepDraft(target?: string, source?: Anchor) {
    pin();
    if (!target || target === session) return;
    if (!session) props.permissions.delete('');
    if (drafts.has(target)) {
      // The user may already have selected the newly listed conversation
      // and edited its draft while the original receipt was pending.
      error(Error('CONFLICT'));
      return;
    }
    drafts.set(target, { text: value, mode, base: 0 });
    drafts.delete(session);
    // A refused first submit can still have created its conversation. Keep
    // the original selection visible, but never transfer it as ready to send.
    if (source) props.expire(source, target);
    else clear();
    props.enterCreated(target);
    refresh();
  }
  async function inspectSave(command: Save) {
    if (command.notSent) {
      finishSave(command, command.base);
      error(command.notSent);
      return;
    }
    const { intent } = await request<{ intent: RecentIntent | null }>({
      action: 'lookup',
      intent: command.key,
    });
    if (!intent || !(await matchesSave(tools.project, session, command, intent))) throw Error('REVIEW');
    if (!active(command)) return;
    const row = await loadDraft();
    if (!active(command)) return;
    const accepted = intent.state === 'accepted';
    const base = command.base + (accepted ? 1 : 0);
    if (row.revision < base || (accepted && row.revision === base && row.text !== command.text))
      throw Error('REVIEW');
    if (command.purpose === 'manual') finishSave(command, base, row);
    else if (command.purpose === 'submitted' && accepted && row.revision === base) await cleanupDraft(base);
    else finishCleanup(command, row);
    if (!accepted && intent.reason && intent.reason !== 'CONFLICT') error(Error(intent.reason));
  }
  async function keepAfterRefusal(command: Submission) {
    const outcome = await command.draft;
    if (!active(command)) return;
    if (command.source && command.target === session) props.expire(command.source, session);
    if (typeof outcome === 'object') pin(outcome);
    else keepDraft(command.target, command.source);
  }
  async function reconcile() {
    if (!pending || busy) return;
    setPhase('checking');
    try {
      if (pending.action === 'save') {
        await inspectSave(pending);
        return;
      }
      const { intent } = await request<{ intent: RecentIntent | null }>({
        action: 'lookup',
        intent: pending.key,
      });
      if (!active(pending)) return;
      const result = await verifiedIntent(pending, pending.binding, intent);
      if (!active(pending)) return;
      if (!result) throw Error('REVIEW');
      if (result.state === 'declined') {
        if (pending.action === 'create') keepDraft();
        else await keepAfterRefusal(pending);
        if (result.reason) error(Error(result.reason));
        return;
      }
      if (pending.action === 'create') {
        keepDraft(result.reference, source);
        return;
      }
      await accepted(pending);
    } catch (e) {
      if (receiving()) error(e);
    } finally {
      setPhase(undefined);
    }
  }
  const { branch, followChat, commands } = props;
  useLayoutEffect(() => {
    if (!props.mirror) commands.observe(thread);
  });
  const changing = !!current && commands.busy('change', session, current.revision);
  const inFlight = savingDraft && pending?.action === 'save' && pending.purpose === 'manual';
  const unavailable = busy || (!!pending && !inFlight) || !!branch.pending || changing;
  // Preview the instructions including review notes. The host independently
  // rebuilds the attributions and reads all excerpts from verified contents.
  const batch = anchor && 'run' in anchor && anchor.note !== undefined ? anchor : undefined;
  const notes = batch ? reviewNotes(batch) : [];
  const subjects = [...new Set(notes.map((note) => note.file))].join(en ? ', ' : '、');
  const prompt = engineeringMode(mode)
    ? en
      ? 'Update ' + subjects + ' according to these review comments.'
      : '请按以下代码反馈修改 ' + subjects + '。'
    : en
      ? 'Review the following comments on ' + subjects + '.'
      : '请分析以下关于 ' + subjects + ' 的代码反馈。';
  const messageText = batch ? prompt + (value.trim() ? '\n' + value : '') : value;
  const previewText = batch
    ? messageText +
      '\n\n' +
      notes
        .map(({ file, side, line, end, workerId, note }, i) => {
          const range = (side === 'base' ? '−' : '+') + 'L' + line + (end > line ? '–' + end : '');
          const owner = workerId ? ' · Worker · ' + workerId.slice(0, 8) : '';
          return i + 1 + '. ' + file + ' (' + range + owner + ') ' + note.trim();
        })
        .join('\n')
    : messageText;
  const annotationsInvalid = notes.some((note) => !note.note.trim());
  const turnLimit = props.longTurns ? 32768 : 8000;
  const length = props.longTurns ? Array.from(previewText).length : previewText.length;
  const extraBytes = props.longTurns ? 0 : new TextEncoder().encode(previewText).byteLength - 16384;
  const tooLong = length > turnLimit || extraBytes > 0;
  const waitingForDraft = !!session && (!current || rev === undefined || failedRead === session);
  const openSession = !!session && current?.id === session && current.state === 'open' && !loadingModes;
  const loadingDraft = openSession && rev === undefined && failedRead !== session && !pending;
  const source = anchor && !('run' in anchor) ? anchor : undefined;
  const expired = source && (props.expired || source.index !== snapshot.index);
  const { models, tuning } = props;
  const { activeModel, selectedModel } = tuning;
  // A send may wait for the visible default's matching directory. An open
  // session must still resolve its own binding, tuning and permission before
  // the command can leave this editor. A display-only directory grants nothing.
  const loadingDefault = !!(
    (!session || openSession) &&
    models.enabled &&
    !models.data &&
    (!models.display || openSession) &&
    !models.error &&
    !models.busy &&
    !models.pending &&
    !tuning.selected &&
    snapshot.model &&
    activeModel?.provider === snapshot.model.provider &&
    activeModel.model === snapshot.model.model
  );
  const hasModelMenu = !!(models.data ?? models.display)?.items.length;
  const modelOverride =
    !!props.tuning.selected &&
    !!snapshot.model &&
    (activeModel?.provider !== snapshot.model.provider || activeModel?.model !== snapshot.model.model);
  const queue =
    tools.routing && family !== 'super' && mode !== 'build' && headPage?.current.id === session
      ? (headPage.queue ?? []).filter((item) => !item.byMain)
      : [];
  // Use a recorded association only. History windows can start after the
  // original turn, and the Worker panel can belong to another session.
  const included = new Map(
    events
      .filter((e) => e.session === session && e.kind === 'message.included' && e.run && e.subject)
      .map((e) => [e.run, e.subject]),
  );
  const guidance = new Map<string, Run[]>();
  const shown = thread?.items.toReversed().filter((r) => {
    if (r.routed === 'removed' || (r.state === 'queued' && queue.some((item) => item.id === r.id)))
      return false;
    const parent = family !== 'super' && r.routed === 'guided' && included.get(r.id);
    if (!parent || !thread.items.some((t) => t.id === parent && t.session === r.session && !t.routed))
      return true;
    const group = guidance.get(parent) ?? [];
    group.push(r);
    guidance.set(parent, group);
    return false;
  });
  const activeJob = (r: Run) =>
    r.session === session &&
    engineeringMode(r.mode) &&
    (r.state === 'running' ||
      r.state === 'approval' ||
      (r.state === 'completed' && r.delivery === 'working')) &&
    !!r.delivery;
  const activeWork =
    headPage?.current.id === session
      ? (headPage.items.find(activeJob) ??
        (thread?.cursor === headPage.cursor ? thread.items.find(activeJob) : undefined))
      : undefined;
  const targetWork =
    (headPage?.current.id === session ? headPage.activeWork : undefined) ??
    activeWork?.id ??
    (props.workerRunning ? worker?.run : undefined) ??
    queue[0]?.target;
  const discussing = !!(
    tools.teams &&
    mode === 'build' &&
    !worker &&
    !anchor &&
    discussion(value) &&
    (tools.families ||
      !!targetWork ||
      headPage?.items.some((r) => r.session === session && r.delivery === 'working'))
  );
  const sendMode = discussing ? 'ask' : mode;
  const preflight = useTurnPreview(
    request,
    props.turnPreview &&
      canRead &&
      !loadingDefault &&
      !props.obscured &&
      !tooLong &&
      !annotationsInvalid &&
      messageText.trim() &&
      (sendMode === 'build' || sendMode === 'work') &&
      activeModel
      ? {
          action: 'turnPreview',
          text: previewText,
          mode: sendMode,
          ...(models.data && {
            binding: {
              revision: models.data.revision,
              ...props.tuning.selected,
              ...(props.longTurns && tuning.contextWindow && { contextWindow: tuning.contextWindow }),
            },
          }),
        }
      : undefined,
    JSON.stringify([
      tools.project.id,
      tools.project.trust,
      tools.routing && targetWork && !anchor ? targetWork : epoch,
      session,
      snapshot.index,
      buildState,
      snapshot.model?.revision,
    ]),
  );
  const preview = preflight.view;
  const inspect = preview?.kind === 'inspect';
  const showInspection = preflight.layout?.kind === 'inspect';
  const concurrent = !!(
    tools.routing &&
    targetWork &&
    engineeringMode(sendMode) &&
    !anchor &&
    !inspect &&
    models.data
  );
  const followUp =
    concurrent && targetWork && sendMode === 'work'
      ? { target: targetWork, mode: props.defaultFollowUp }
      : undefined;
  const previewBlocked =
    preflight.pending || preview === null || (!!preview && preview.issue !== 'none') || (inspect && !!anchor);
  const buildIssue: BuildPreflightIssue | undefined = engineeringMode(sendMode)
    ? buildPreflightIssue(
        buildCheck.status === 'ready' ? buildCheck.readiness : undefined,
        modelOverride,
        buildCheck.status === 'error',
      )
    : undefined;
  const waitingForBuild = awaitingDefaults || preparing(buildState);
  const starter = buildState === 'starter';
  const autoHint =
    !starter && buildState !== 'ready' && buildState !== 'manual' ? defaultBuildText(buildState, en) : '';
  const buildBlocked =
    canRead &&
    engineeringMode(sendMode) &&
    !concurrent &&
    (previewBlocked ||
      (!inspect &&
        (!!buildIssue ||
          waitingForBuild ||
          buildState === 'failed' ||
          buildState === 'error' ||
          buildState === 'review')));
  const ready =
    !!activeModel &&
    (!models.enabled ||
      (!!models.data && (selectedModel?.ready ?? models.data.ready) && !models.pending && !models.busy));
  const needsSetup = models.enabled && !!models.data && !ready && !models.pending && !models.busy;
  const { permissions } = props;
  const chosen = permissions.get(session);
  const connection = props.tuning.selected?.connection ?? (models.data ?? models.display)?.current ?? null;
  const saved = models.data?.permission;
  const savingPermission = models.savingPermission || models.permissionPending;
  const pickerDisabled =
    unavailable ||
    !models.enabled ||
    models.busy ||
    savingPermission ||
    ((!!session || hasModelMenu) && !models.data);
  const bound =
    saved?.session === session &&
    saved.revision > 0 &&
    saved.mode !== 'ask' &&
    saved.model === activeModel?.model &&
    saved.provider === activeModel?.provider &&
    (saved.connection ?? null) === connection;
  const displayGrant =
    chosen &&
    chosen.connection === connection &&
    chosen.model === activeModel?.model &&
    chosen.provider === activeModel.provider &&
    chosen.revision === snapshot.model?.revision &&
    (!session ||
      !models.data ||
      (bound && chosen.permissionRevision === saved.revision && chosen.mode === saved.mode))
      ? chosen
      : undefined;
  const grant =
    props.direct && models.remember && ready && !savingPermission && (!session || bound)
      ? displayGrant
      : undefined;
  // Only the mode survives a reload. Keep the submission maps if and only
  // if this window already owns the very same permission revision.
  useLayoutEffect(() => {
    if (!session || !models.data || !saved || savingPermission || !ready) return;
    if (bound && activeModel && saved.mode !== 'ask') {
      if (displayGrant) return;
      permissions.set(session, {
        mode: saved.mode,
        connection,
        provider: activeModel.provider,
        model: activeModel.model,
        revision: models.data.revision,
        permissionRevision: saved.revision,
        runs: new Map(),
      });
    } else if (!permissions.delete(session)) return;
    permissionChanged((n) => n + 1);
  }, [
    session,
    models.data,
    saved,
    savingPermission,
    ready,
    bound,
    activeModel,
    displayGrant,
    permissions,
    connection,
  ]);
  // A profile default applies only to the blank composer. Keep it in the
  // same in-memory grant used by the first submission, without persisting a
  // permission for a session that does not exist yet.
  useLayoutEffect(() => {
    if (
      session ||
      !props.direct ||
      !models.remember ||
      !ready ||
      !activeModel ||
      !models.data ||
      savingPermission
    )
      return;
    const existing = permissions.get('');
    const matches =
      existing &&
      existing.mode === newPermission &&
      existing.connection === connection &&
      existing.provider === activeModel.provider &&
      existing.model === activeModel.model &&
      existing.revision === snapshot.model?.revision;
    if (newPermission === 'ask') {
      if (existing) {
        permissions.delete('');
        permissionChanged((n) => n + 1);
      }
      return;
    }
    if (matches) return;
    permissions.set('', {
      mode: newPermission,
      provider: activeModel.provider,
      model: activeModel.model,
      connection,
      revision: models.data.revision,
      runs: new Map(),
    });
    permissionChanged((n) => n + 1);
  }, [
    session,
    props.direct,
    models.remember,
    models.data,
    ready,
    activeModel,
    savingPermission,
    newPermission,
    connection,
    snapshot.model?.revision,
    permissions,
  ]);
  function changePermission(next: PermissionMode) {
    if (
      !props.direct ||
      !models.remember ||
      !tools.allow('work') ||
      !activeModel ||
      !models.data ||
      !ready ||
      savingPermission
    )
      return;
    if (!session) {
      newPermissionTouched.current = true;
      setNewPermission(next);
    }
    if (session) {
      void models
        .savePermission({
          mode: next,
          binding: { revision: models.data.revision, ...props.tuning.selected },
        })
        .catch(error);
      return;
    }
    if (next === 'ask') permissions.delete('');
    else
      permissions.set('', {
        mode: next,
        provider: activeModel.provider,
        model: activeModel.model,
        connection,
        revision: models.data.revision,
        runs: new Map(),
      });
    permissionChanged((n) => n + 1);
  }
  function changeModel(next: SessionModel | undefined) {
    if (
      savingPermission ||
      (props.tuning.selected?.connection === next?.connection && props.tuning.selected?.model === next?.model)
    )
      return;
    if (session && models.data && saved && saved.mode !== 'ask')
      void models
        .savePermission({ mode: 'ask', binding: { revision: models.data.revision, ...next } })
        .catch(error);
    else if (!session) {
      newPermissionTouched.current = true;
      setNewPermission('ask');
    }
    props.setModelSelection(next);
  }
  // Keep the summary attached to the latest candidate even after automatic
  // delivery settles. Older hosts did not always persist the review flag on
  // the saved projection, so a saved delivery is a valid fallback identity.
  const reviewRun = thread?.items.find((item) => item.review || item.delivery === 'saved')?.id;
  const latestBuild = headPage?.items[0];
  const previousPlan =
    thread && headPage?.cursor === thread.cursor && thread.items[0]?.id === latestBuild?.id
      ? thread.items[1]
      : undefined;
  const archived = current?.state === 'archived';
  const canArchive = !changing && !busy && !branch.pending && (archived || !pending) && canRead;
  const canRestore =
    canRead &&
    !unavailable &&
    !waitingForDraft &&
    current?.state === 'open' &&
    !pending &&
    !conflict &&
    !composing &&
    !savingDraft &&
    !commands.clearing(session);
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
  // Only a deliberate text edit schedules a save. A lost save stays pinned
  // to its original key. A declined write never schedules another attempt.
  const autosave =
    props.direct &&
    !!session &&
    canRead &&
    current?.state === 'open' &&
    rev !== undefined &&
    !unavailable &&
    !conflict &&
    !waitingForDraft &&
    !savingDraft &&
    !composing &&
    !pending &&
    draftFits &&
    !!drafts.get(session)?.dirty;
  const persistEdit = useEffectEvent((text: string) => {
    if (autosave && text === value && !document.hidden) saveDraft();
  });
  useEffect(() => {
    if (!autosave) return;
    const timer = window.setTimeout(() => persistEdit(value), 900);
    return () => window.clearTimeout(timer);
  }, [autosave, value]);
  // Enter during a read-only preflight belongs to this exact composer.
  // Drop it on edits, navigation, changes of authority, or a hidden page.
  const [notSent, showNotSent] = useState<string>();
  const visit = useRef(0);
  // A retained pane disconnects layout effects while hidden. A delayed
  // Enter must not be revived when the same editor becomes visible again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each visit owns its read-only checks.
  useLayoutEffect(() => {
    const invalidate = () => {
      visit.current++;
    };
    document.addEventListener('visibilitychange', invalidate);
    return () => {
      invalidate();
      document.removeEventListener('visibilitychange', invalidate);
    };
  }, [canRead, props.obscured, session, request]);
  const [queuedSend, queueSend] = useState<{
    visit: number;
    scope: string;
    restoring?: { session: string; text: string };
    request: Tools['request'];
    deadline: number;
    after: string | undefined;
    rescanFrom?: number;
  }>();
  const previousChange =
    props.projectResults && engineeringMode(sendMode) && !inspect
      ? headPage?.items.find(
          (r) => r.session === session && (r.delivery === 'working' || r.delivery === 'ask'),
        )
      : undefined;
  const queueAtHost =
    concurrent ||
    (tools.teams && !anchor && previousChange?.delivery === 'working' && preview?.issue === 'none');
  const waitForChange =
    !queueAtHost && previousChange?.delivery === 'working' && previousChange.state !== 'paused'
      ? previousChange.id
      : undefined;
  const sendScope = JSON.stringify([
    tools.project.id,
    tools.project.trust,
    tools.generation,
    session,
    current?.revision,
    worker,
    mode,
    sendMode,
    props.sendKey,
    props.defaultFollowUp,
    value,
    anchor,
    props.tuning.selected,
    tuning.binding,
    activeModel?.provider,
    activeModel?.model,
    loadingDefault ? snapshot.model?.revision : models.data?.revision,
    grant?.mode ?? (!session ? newPermission : undefined),
    grant?.permissionRevision,
    saved?.revision ?? (loadingDefault && openSession && models.remember ? 0 : undefined),
    anchor ? snapshot.index : undefined,
  ]);
  // Waiting for the directory or a draft may legitimately change readiness.
  // Once final checks start, every input to the write must stay current.
  const checking = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: invalidate the in-flight read on a changed selection or authority.
  useLayoutEffect(() => {
    return () => {
      checking.current++;
    };
  }, [sendScope, snapshot.index, conflict, expired, ready, savingPermission]);
  // A previous save can finish between two defaults polls. Retain this
  // exact send while the host checks the new file state, including when
  // the previous turn stopped to protect an external edit.
  const staleBusy =
    props.projectResults &&
    !anchor &&
    !previousChange &&
    !concurrent &&
    buildState === 'busy' &&
    preview?.kind === 'change' &&
    preview.issue === 'stale';
  const starting = !inspect && (waitingForBuild || buildIssue === 'checking' || staleBusy);
  // A deliberate send can refresh a stale automatic scope once. Manual
  // scopes and attached source locations need their original revision.
  const canRescan =
    props.projectResults &&
    !anchor &&
    !previousChange &&
    !concurrent &&
    !buildIssue &&
    buildState === 'ready' &&
    preview?.kind === 'change' &&
    preview.issue === 'stale';
  const rescan = useEffectEvent(() => void props.build.rescan());
  const preparingSend =
    loadingDefault ||
    loadingDraft ||
    !!(
      engineeringMode(sendMode) &&
      preview !== null &&
      (preflight.pending ||
        canRescan ||
        (!concurrent &&
          (starting || waitForChange) &&
          (!preview || ['environment', 'stale', 'none'].includes(preview.issue))))
    );
  useEffect(() => {
    if (staleBusy && queuedSend) recheckDefaults();
  }, [staleBusy, queuedSend, recheckDefaults]);
  const finishSend = useEffectEvent(() => void send());
  const stopWaiting = useEffectEvent((code: string) => {
    queueSend(undefined);
    showNotSent(code);
  });
  const previousOutcome = queuedSend?.after
    ? headPage?.items.find((r) => r.session === session && r.id === queuedSend.after)?.delivery
    : undefined;
  const invalidSend =
    !canRead ||
    props.obscured ||
    !!expired ||
    unavailable ||
    !!conflict ||
    (!ready && !loadingDefault) ||
    savingPermission ||
    (waitingForDraft && !loadingDraft) ||
    composing;
  useEffect(() => {
    if (!queuedSend) return;
    if (queuedSend.visit !== visit.current) return queueSend(undefined);
    const same = queuedSend.scope === sendScope && queuedSend.request === request;
    if (
      !same &&
      queuedSend.restoring?.session === session &&
      queuedSend.restoring.text === value &&
      queuedSend.request === request &&
      !invalidSend &&
      !document.hidden
    )
      return stopWaiting('SEND_SETTINGS_CHANGED');
    if (!same || invalidSend || document.hidden) return queueSend(undefined);
    const remaining = queuedSend.deadline - Date.now();
    if (remaining <= 0) return stopWaiting('SEND_TIMEOUT');
    if (
      queuedSend.after &&
      waitForChange !== queuedSend.after &&
      previousOutcome !== 'saved' &&
      !(queueAtHost && previousChange?.id === queuedSend.after && previousOutcome === 'working')
    )
      return stopWaiting('PREVIOUS_STOPPED');
    if (canRescan && queuedSend.rescanFrom === undefined) {
      queueSend({ ...queuedSend, rescanFrom: snapshot.index });
      rescan();
      return;
    }
    if (
      queuedSend.rescanFrom !== undefined &&
      !starting &&
      !preflight.pending &&
      (canRescan || buildState !== 'ready' || snapshot.index <= queuedSend.rescanFrom)
    )
      return stopWaiting('PROJECT_CHANGED');
    if (!preparingSend) {
      queueSend(undefined);
      if (!buildBlocked) finishSend();
      return;
    }
    const cancel = () => queueSend(undefined);
    const timer = window.setTimeout(() => stopWaiting('SEND_TIMEOUT'), remaining);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', cancel);
    };
  }, [
    queuedSend,
    session,
    value,
    sendScope,
    invalidSend,
    preparingSend,
    buildBlocked,
    request,
    waitForChange,
    queueAtHost,
    previousChange?.id,
    previousOutcome,
    canRescan,
    snapshot.index,
    buildState,
    starting,
    preflight.pending,
  ]);
  async function send() {
    showNotSent(undefined);
    if (invalidSend || document.hidden) return;
    if (
      preparingSend &&
      !tooLong &&
      !ime.current &&
      messageText.trim() &&
      !annotationsInvalid &&
      !sending.current
    ) {
      queueSend(
        (queued) =>
          queued ?? {
            visit: visit.current,
            scope: sendScope,
            request,
            deadline: Date.now() + 120000,
            after: waitForChange,
            ...((loadingDraft || (openSession && loadingDefault)) && { restoring: { session, text: value } }),
          },
      );
      return;
    }
    if (
      sending.current ||
      !messageText.trim() ||
      annotationsInvalid ||
      tooLong ||
      ime.current ||
      !ready ||
      buildBlocked ||
      waitingForDraft
    )
      return;
    // A pointer click moves focus to the submit button before the form event.
    // Keep the editor focused while the request is in flight so the composer
    // never loses its caret when the session is promoted.
    input.current?.focus({ preventScroll: true });
    sending.current = true;
    setPhase('sending');
    const origin = visit.current;
    const selection = checking.current;
    const stale = () => origin !== visit.current || selection !== checking.current || document.hidden;
    const draft = saving.current ?? rev;
    let target: Conversation | undefined = current;
    let submission: Submission | undefined;
    try {
      if (engineeringMode(sendMode) && !inspect && !concurrent) {
        if (previousChange && !queueAtHost) throw new NotSent('PREVIOUS_PENDING');
        const readiness = await checkBuild();
        if (stale()) return;
        const issue = buildPreflightIssue(readiness, modelOverride, !readiness);
        if (issue) throw new NotSent(issue === 'model' ? 'BUILD_MODEL' : 'BUILD_ENVIRONMENT');
      }
      if (source) {
        const { file, digest, index, line, end } = source;
        try {
          const page = await request<SourcePage>({
            action: 'source',
            file,
            digest,
            index,
            after: line - 1,
          });
          if (stale()) return;
          if (!matchesSource(source, line - 1, end, page)) throw Error('CONFLICT');
        } catch (reason) {
          if (stale()) return;
          if (reason instanceof Error && ['CONFLICT', 'DENIED'].includes(reason.message)) {
            props.expire(source, session);
            refresh();
          } else error(reason);
          return;
        }
      }
      let created = false;
      if (!target) {
        const create = {
          action: 'create',
          title:
            (worker ? (worker.role === 'developer' ? 'Worker · ' : 'Reviewer · ') : '') +
            Array.from(value.trim().replace(/\s+/g, ' ')).slice(0, 48).join(''),
          ...(worker && { worker }),
          key: key(),
        } satisfies WebCommand;
        const creating = {
          key: create.key,
          action: 'create' as const,
          binding: bindWrite(tools.project, create),
        };
        pin(creating);
        const opened = await request<Conversation & { project: string }>(create).catch(
          async (error: unknown) => {
            if (!props.projectResults || error instanceof NotSent || !active(creating)) throw error;
            const receipt = await recoverIntent(request, creating, creating.binding);
            if (receipt?.state === 'declined') throw new NotSent(receipt.reason ?? 'DENIED');
            if (!receipt?.reference || !active(creating)) throw error;
            const { current } = await request<ThreadPage>({
              action: 'thread',
              session: receipt.reference,
              after: 0,
              watermark: 0,
            });
            if (
              !active(creating) ||
              current.id !== receipt.reference ||
              current.revision !== receipt.revision ||
              current.state !== 'open'
            )
              throw error;
            return { ...current, project: tools.project.id };
          },
        );
        if (
          !opened.id ||
          (worker &&
            (opened.id === worker.session || opened.project !== tools.project.id || opened.state !== 'open'))
        )
          throw Error('REVIEW');
        target = opened;
        created = true;
      }
      if (!mounted.current) return;
      const body = {
        key: key(),
        text: messageText,
        mode: sendMode,
        ...(tools.families && { family: mode === 'build' ? ('super' as const) : ('direct' as const) }),
        revision: target.revision,
        session: target.id,
        ...(props.projectResults &&
          models.data &&
          (concurrent || (preview?.kind === 'change' && preview.issue === 'none')) &&
          engineeringMode(sendMode) && {
            ...(tools.budgets && sendMode === 'build' && { budgetPrompt: true as const }),
            saveToProject: grant?.mode === 'full' ? (session ? (grant.permissionRevision ?? 0) : 1) : 0,
          }),
        ...(models.data && {
          binding: {
            revision: models.data.revision,
            ...props.tuning.selected,
            ...tuning.binding,
            ...(!session && grant && { initialPermission: grant.mode }),
          },
        }),
      };
      let message: Extract<WebCommand, { action: 'submit' | 'feedback' }>;
      if (anchor && 'run' in anchor) {
        const { run, ...change } = anchor;
        message = { action: 'feedback', ...body, run, change };
      } else
        message = { action: 'submit', ...body, ...(followUp && { followUp }), ...(anchor ? { anchor } : {}) };
      const command: Submission = {
        key: body.key,
        action: message.action,
        ...(body.family && { family: body.family }),
        binding: bindWrite(tools.project, message),
        target: target.id,
        text: value,
        ...(created && { created: true, title: target.title }),
        ...(source && { source }),
        draft,
      };
      submission = command;
      pin(command);
      const result = await request<Record<string, unknown>>(message).catch(async (error: unknown) => {
        if (!props.projectResults || error instanceof NotSent || !active(command)) throw error;
        const receipt = await recoverIntent(request, command, command.binding);
        if (receipt?.state === 'declined') throw new NotSent(receipt.reason ?? 'DENIED');
        if (receipt?.state !== 'accepted' || !active(command)) throw error;
        return { id: receipt.reference, session: command.target };
      });
      if (!matchesRun(command.target, result)) throw Error('REVIEW');
      if (active(command) && grant && props.permissions.get(session) === grant) {
        if (!session) {
          props.permissions.delete('');
          grant.permissionRevision = 1;
          if (!props.permissions.has(command.target)) props.permissions.set(command.target, grant);
        }
        if (
          message.saveToProject === undefined &&
          props.permissions.get(command.target) === grant &&
          typeof result['id'] === 'string' &&
          (grant.provider !== 'local' || engineeringMode(sendMode))
        ) {
          rememberSubmission(grant, message, result['id'], command.binding);
          permissionChanged((n) => n + 1);
        }
      }
      await accepted(command);
    } catch (e) {
      if (receiving()) {
        if (e instanceof NotSent) {
          if (submission) await keepAfterRefusal(submission);
          else keepDraft(target?.id, source);
          // A simultaneous edit from another session can win after preflight.
          // Only classify a confirmed refusal. Never retry the submission.
          const busyProject =
            submission &&
            props.projectResults &&
            engineeringMode(sendMode) &&
            e.message === 'CONFLICT' &&
            (await request<BuildOptions>({ action: 'buildOptions' }).catch(() => undefined))?.busy;
          if (busyProject) showNotSent('PROJECT_BUSY');
          else if (['PREVIOUS_PENDING', 'BUILD_ENVIRONMENT', 'BUILD_MODEL'].includes(e.message))
            showNotSent(e.message);
          else error(e);
        } else error(Error('REVIEW'));
      }
      refresh();
    } finally {
      sending.current = false;
      setPhase(undefined);
    }
  }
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
        <div className="composeWrap">
          {!props.direct && canRead && (
            <p className="muted">
              {!snapshot.model
                ? en
                  ? 'No model bound. Connect one in the full local workbench.'
                  : '尚未绑定模型。请在本机完整工作台中连接模型。'
                : en
                  ? 'To change models, permissions or build settings, enter open in the launcher terminal.'
                  : '如需切换模型、调整权限或配置构建环境，请在启动终端输入 open 打开完整工作台。'}
            </p>
          )}
          {models.enabled && (models.error === 'READ' || models.pending) && (
            <button
              type="button"
              className="model-help"
              onClick={models.pending ? props.connectModel : models.reload}
            >
              {models.pending
                ? en
                  ? 'Check model change'
                  : '核查模型更改'
                : en
                  ? 'Refresh model connections'
                  : '刷新模型连接'}
            </button>
          )}
          {notSent && (
            <p className="build-preflight warning" role="status">
              {notSent === 'SEND_TIMEOUT' && !preparingSend && !buildBlocked
                ? en
                  ? 'Ready. Send your message when you’re ready.'
                  : '现在可以发送了。刚才的内容还在输入框里。'
                : describe(notSent, en)}
            </p>
          )}
          {mode !== 'build' && queuedSend?.after && waitForChange && (
            <p className="muted" role="status">
              {en
                ? 'I’ll send this when the previous change is saved.'
                : '上一条修改保存后会自动发送这条消息。'}
            </p>
          )}
          {props.projectResults && needsSetup && value.trim() ? (
            <p className="muted" role="status">
              {en
                ? 'Connect a model below to send this message.'
                : '请先在输入框右下角连接模型，再发送这条消息。'}
            </p>
          ) : !concurrent && preview === null ? (
            <div className="build-preflight warning" role="status">
              <span>
                {preflight.invalid
                  ? en
                    ? 'The workbench couldn’t process this message. Your draft is still here.'
                    : '工作台暂时无法处理这条消息，内容已保留。'
                  : en
                    ? 'Connection interrupted before sending. Your draft is still here.'
                    : '暂时无法发送，草稿已保留。'}
              </span>
              <button type="button" className="outline" onClick={preflight.retry}>
                {en ? 'Try again' : '重新核对'}
              </button>
            </div>
          ) : inspect && anchor ? (
            <p className="warning" role="status">
              {en
                ? 'Remove the attached reference before read-only analysis.'
                : '请先移除附加引用，只读调查仅接受消息中列出的文件。'}
            </p>
          ) : (
            !concurrent &&
            preview &&
            (showInspection || (!starting && !canRescan && preview.issue !== 'none')) &&
            (showInspection || !buildIssue) && (
              <Preview
                view={preflight.layout ?? undefined}
                openBudget={tools.budgets && tools.allow('work') ? tools.openBudget : undefined}
                pending={preflight.pending}
                en={en}
                automatic={
                  grant?.mode === 'full' && !preflight.layout?.writable.some((file) => /\.txt$/i.test(file))
                }
              />
            )
          )}
          {inspect && !anchor && (preview.issue === 'scope' || preview.issue === 'stale') && (
            <button
              type="button"
              className="outline"
              disabled={buildState === 'busy' || buildState === 'prepare' || buildState === 'review'}
              onClick={() => void props.build.rescan()}
            >
              {en ? 'Rescan project' : '重新扫描项目'}
            </button>
          )}
          {buildBlocked &&
            (!props.projectResults || (!!value.trim() && ready)) &&
            !waitingForBuild &&
            buildIssue !== 'checking' &&
            preview !== null &&
            !showInspection &&
            (!previewBlocked || !!buildIssue) && (
              <div
                className={waitingForBuild ? 'build-preflight muted' : 'build-preflight warning'}
                role="status"
              >
                <Icon name="shield" size={15} />
                <span>{autoHint || buildPreflightText(buildIssue ?? 'checking', en)}</span>
                {buildState === 'empty' && (
                  <>
                    <span className="spacer" />
                    <button type="button" className="outline" onClick={props.environment}>
                      {en ? 'Build settings' : '构建设置'}
                    </button>
                    <button type="button" className="outline" onClick={() => void props.build.rescan()}>
                      {en ? 'Rescan' : '重新扫描'}
                    </button>
                  </>
                )}
                {buildState !== 'empty' && (
                  <>
                    <span className="spacer" />
                    <button
                      type="button"
                      aria-label={en ? 'Check again' : '重新核对'}
                      title={en ? 'Check again' : '重新核对'}
                      disabled={buildCheck.status === 'checking'}
                      onClick={() => {
                        if (props.build.enabled) recheckDefaults();
                        void checkBuild();
                      }}
                    >
                      <Icon name="refresh" size={15} />
                    </button>
                    {buildState === 'model' ? (
                      <button type="button" className="outline" onClick={props.connectModel}>
                        {en ? 'Connect model' : '连接模型'}
                      </button>
                    ) : (
                      <button type="button" className="outline" onClick={props.environment}>
                        {props.direct
                          ? en
                            ? 'Configure builds'
                            : '配置构建环境'
                          : en
                            ? 'View environment'
                            : '查看构建环境'}
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          {props.active &&
            tools.budgets &&
            !worker &&
            family === 'super' &&
            headPage?.current.id === session &&
            headPage.budgetRequest &&
            headPage.budgetRequest.run === headPage.activeWork && (
              <BudgetRequest
                key={headPage.budgetRequest.run}
                session={session}
                offer={headPage.budgetRequest}
                tools={tools}
              />
            )}
          {queue.length > 0 && (
            <MessageQueue key={session} rows={queue} tools={tools} session={session} thread={thread} />
          )}
          {!tools.allow('chat') ? (
            <p className="muted">{en ? 'No chat access for this page' : '当前页面未授予会话操作权限'}</p>
          ) : (
            <form
              autoComplete="off"
              className="composer"
              data-draft-ready={!!session && !waitingForDraft && !pending && !conflict}
              data-saving={savingDraft}
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              {models.permissionPending && (
                <div className="draft-conflict" role="status">
                  <p>
                    {en
                      ? 'Permission change unconfirmed. Automatic approvals are paused.'
                      : '权限修改尚未确认，自动批准已暂停。'}
                  </p>
                  <button
                    type="button"
                    disabled={models.savingPermission}
                    onClick={() => void models.savePermission().catch(error)}
                  >
                    {en ? 'Check permission' : '核查权限'}
                  </button>
                </div>
              )}
              {failedRead === session && !pending && (
                <div className="draft-conflict" role="status">
                  <p>
                    {en
                      ? 'Saved draft unavailable. You can keep typing. Reload the draft before sending.'
                      : '未能读取已保存的草稿。可继续输入，发送前请重新读取。'}
                  </p>
                  <button type="button" onClick={() => setFailedRead(undefined)}>
                    {en ? 'Reload draft' : '重新读取草稿'}
                  </button>
                </div>
              )}
              {pending && !inFlight && (!busy || (pending.action === 'save' && phase === 'checking')) && (
                <div className="draft-conflict">
                  <p role="status">
                    {pending.action === 'save'
                      ? saveLabels[pending.purpose][enIndex]
                      : en
                        ? 'Awaiting confirmation'
                        : '等待确认受理结果'}{' '}
                  </p>
                  <button
                    ref={checkButton}
                    type="button"
                    aria-disabled={busy || undefined}
                    aria-busy={busy || undefined}
                    onKeyDown={(e) => {
                      if (e.repeat && e.key === 'Enter') e.preventDefault();
                    }}
                    onClick={() => void reconcile()}
                  >
                    {pending.action === 'save'
                      ? checkLabels[pending.purpose][enIndex]
                      : en
                        ? 'Inspect original request'
                        : '按原请求核查'}
                  </button>
                </div>
              )}
              {!pending && conflict && (
                <div className="draft-conflict" ref={comparison} tabIndex={-1} role="alert">
                  <strong>{en ? 'Draft updated elsewhere' : '另一个客户端已保存新草稿'}</strong>
                  <pre>{conflict.text || (en ? 'Empty draft' : '空草稿')}</pre>
                  <div className="bar">
                    <button type="button" onClick={() => resolve(conflict, false)}>
                      {en ? 'Use saved draft' : '使用已保存的草稿'}
                    </button>
                    <button type="button" onClick={() => resolve(conflict, true)}>
                      {en ? 'Keep my edits' : '保留本地编辑'}
                    </button>
                  </div>
                </div>
              )}
              {batch && (
                <ReviewAttachment
                  key={batch.run}
                  anchor={batch}
                  en={en}
                  change={(next) => {
                    if (unavailable) return;
                    if (next) props.editFeedback(next);
                    else clear();
                  }}
                />
              )}
              {anchor && !batch && (
                <button
                  className="chip"
                  type="button"
                  ref={quote}
                  aria-description={en ? 'Remove reference' : '移除引用'}
                  onClick={() => {
                    clear();
                    input.current?.focus();
                  }}
                >
                  {'run' in anchor &&
                    (anchor.side === 'base' ? (en ? 'Base · ' : '基准 · ') : en ? 'Candidate · ' : '候选 · ')}
                  {anchor.file} · L{anchor.line}
                  {anchor.end > anchor.line ? '–' + anchor.end : ''}
                  <Icon name="close" />
                </button>
              )}
              {expired && (
                <p className="warning" role="status">
                  {en
                    ? 'Reference expired. Rescan and select the lines again, or remove the reference.'
                    : '引用已失效。请重新扫描并选行，或移除引用。'}
                </p>
              )}
              {annotationsInvalid && (
                <p className="warning" role="status">
                  {en ? 'Fill in or remove empty comments.' : '请填写或删除空白批注。'}
                </p>
              )}
              {(!draftFits || tooLong) && (
                <p className={tooLong ? 'warning' : 'muted'} role="status">
                  {tooLong
                    ? (en ? 'Shorten by ' : '请缩短 ') +
                      format(length > turnLimit ? length - turnLimit : extraBytes) +
                      (length > turnLimit
                        ? en
                          ? ' characters before sending.'
                          : ' 个字符，原文已保留。'
                        : en
                          ? ' UTF-8 bytes before sending.'
                          : ' 个 UTF-8 字节，原文已保留。')
                    : en
                      ? 'This server saves drafts up to 4,096 characters.'
                      : '当前服务最多保存 4,096 个字符的草稿。'}
                </p>
              )}
              <textarea
                autoComplete="off"
                ref={input}
                aria-label={en ? 'Message' : '消息'}
                placeholder={
                  batch
                    ? en
                      ? 'Optional instructions for this review…'
                      : '可补充总体要求，直接发送即可…'
                    : worker
                      ? worker.role === 'reviewer'
                        ? en
                          ? 'Message the reviewer…'
                          : '给评审发送消息…'
                        : en
                          ? 'Message the Worker…'
                          : '给 Worker 发送消息…'
                      : starter && engineeringMode(mode)
                        ? en
                          ? 'Describe a new project, like a personal website or a Python script…'
                          : '描述新项目，例如做一个个人主页，或写一个 Python 脚本…'
                        : mode === 'work'
                          ? en
                            ? 'Describe the change to make here…'
                            : '描述任务，当前会话会直接修改并检查…'
                          : mode === 'build'
                            ? en
                              ? 'Describe your goal for Main to plan and delegate…'
                              : '描述任务，例如帮我做一个个人主页…'
                            : en
                              ? 'Ask a question or discuss a plan…'
                              : '提问或讨论方案，Chat 不会调用工具…'
                }
                title={
                  props.sendKey === 'modifier'
                    ? en
                      ? '⌘ / Ctrl + Enter to send'
                      : '⌘ / Ctrl + Enter 发送'
                    : en
                      ? 'Shift + Enter for a new line'
                      : 'Shift + Enter 换行'
                }
                rows={2}
                value={value}
                aria-invalid={tooLong}
                onChange={(e) => {
                  write(e.target.value, mode);
                }}
                onFocus={() => {
                  // A blur can interrupt composition without compositionend.
                  // A new focus starts a new editing interval.
                  ime.current = false;
                  setComposing(false);
                }}
                onCompositionStart={() => {
                  ime.current = true;
                  setComposing(true);
                }}
                onCompositionEnd={() => {
                  ime.current = false;
                  setComposing(false);
                }}
                readOnly={phase === 'sending'}
                disabled={unavailable && phase !== 'sending'}
                onKeyDown={(e) => {
                  if (props.direct && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault();
                    if (autosave && !e.repeat && !e.nativeEvent.isComposing) saveDraft();
                    return;
                  }
                  if (
                    e.key === 'Enter' &&
                    !e.shiftKey &&
                    (props.sendKey === 'enter' || e.metaKey || e.ctrlKey) &&
                    !ime.current &&
                    !e.nativeEvent.isComposing &&
                    e.keyCode !== 229
                  ) {
                    e.preventDefault();
                    // A held Enter can outlive the focused lookup button.
                    if (!e.repeat) void send();
                  }
                }}
              />
              <div className="bar composer-actions">
                <button
                  type="button"
                  ref={contextButton}
                  aria-label={en ? 'Add a reference or review changes' : '添加引用或查看改动'}
                  aria-haspopup="menu"
                  title={en ? 'Add a reference or review changes' : '添加引用或查看改动'}
                  aria-expanded={contextOpen}
                  aria-controls={contextOpen ? 'composer-context-menu' : undefined}
                  className={contextOpen ? 'context-trigger active' : 'context-trigger'}
                  onClick={() => setContextOpen((open) => !open)}
                >
                  <Icon name="add" size={20} />
                </button>
                {contextOpen && (
                  <div
                    ref={contextMenu}
                    id="composer-context-menu"
                    className="composer-context-menu"
                    role="menu"
                    aria-label={en ? 'References & changes' : '引用与改动'}
                  >
                    <strong>{en ? 'References & changes' : '引用与改动'}</strong>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setContextOpen(false);
                        props.files();
                      }}
                    >
                      <Icon name="folder" />
                      <span>
                        <b>{en ? 'Reference source' : '引用源码'}</b>
                        <small>
                          {en
                            ? 'Select authorized lines from the current project'
                            : '从当前项目选择已授权的源码行'}
                        </small>
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      disabled={!reviewRun}
                      onClick={() => {
                        if (!reviewRun) return;
                        setContextOpen(false);
                        props.inspect(reviewRun);
                      }}
                    >
                      <Icon name="diff" />
                      <span>
                        <b>{en ? 'Open current changes' : '查看当前差异'}</b>
                        <small>
                          {reviewRun
                            ? en
                              ? 'Open the latest candidate and evidence'
                              : '打开最近候选与复验证据'
                            : en
                              ? 'Available after a candidate is created'
                              : '生成候选后可用'}
                        </small>
                      </span>
                    </button>
                    <div className="composer-context-note" role="note">
                      <Icon name="info" size={15} />
                      {en
                        ? 'Conversation history, mode and draft stay attached to this session. No files are sent until you submit.'
                        : '会话历史、模式和草稿会继续保留在当前会话中。提交前不会发送文件。'}
                    </div>
                  </div>
                )}
                <fieldset className="seg" aria-label={en ? 'Conversation mode' : '会话模式'}>
                  {!loadingModes &&
                    allowedModes.map((m) => (
                      <button
                        type="button"
                        disabled={unavailable || (m === 'work' && !props.workMode)}
                        onClick={() => write(value, m)}
                        aria-pressed={mode === m}
                        title={
                          m === 'work' && !props.workMode
                            ? en
                              ? 'Update the local gateway to use Work.'
                              : '请更新本机网关后使用 Work。'
                            : modeInfo[m][enIndex]
                        }
                        key={m}
                      >
                        {textModes[m]}
                      </button>
                    ))}
                </fieldset>
                <PermissionPicker
                  key={JSON.stringify([
                    session,
                    connection,
                    activeModel?.model,
                    models.data?.revision,
                    saved?.revision,
                  ])}
                  en={en}
                  selected={displayGrant?.mode ?? (!session ? newPermission : 'ask')}
                  choose={changePermission}
                  trigger={permissionButton}
                  menu={permissionMenu}
                  open={permissionOpen}
                  toggle={setPermissionOpen}
                  newChat={!session}
                  saving={models.savingPermission}
                  disabled={
                    !props.direct ||
                    !ready ||
                    unavailable ||
                    !models.remember ||
                    savingPermission ||
                    (!!session && !saved)
                  }
                  local={activeModel?.provider === 'local'}
                  destination={
                    activeModel
                      ? (selectedModel?.name ?? providerName(activeModel.provider, en, models.catalogue)) +
                        ' · ' +
                        activeModel.model
                      : ''
                  }
                />
                <span className="spacer" />
                <ContextMeter
                  key={'window-' + tuning.scope}
                  tuning={tuning}
                  en={en}
                  head={props.active ? headPage : undefined}
                  text={value}
                  mode={mode}
                  reference={!!anchor}
                  request={request}
                />
                {!props.direct && session && (
                  <button
                    type="button"
                    className="save-draft"
                    disabled={unavailable || savingDraft || !!conflict || waitingForDraft || !draftFits}
                    onClick={saveDraft}
                  >
                    {en ? 'Save draft' : '保存草稿'}
                  </button>
                )}
                <div className="model-picker">
                  <button
                    type="button"
                    ref={modelButton}
                    className="model-picker-trigger"
                    aria-label={en ? 'Choose model for this conversation' : '选择本会话模型'}
                    aria-haspopup="dialog"
                    aria-expanded={modelOpen === 'model'}
                    aria-controls={modelOpen === 'model' ? pickerId : undefined}
                    disabled={pickerDisabled}
                    title={
                      activeModel
                        ? (selectedModel?.name ?? providerName(activeModel.provider, en, models.catalogue)) +
                          ' · ' +
                          activeModel.model
                        : en
                          ? 'Connect model'
                          : '连接模型'
                    }
                    onClick={() => {
                      if (hasModelMenu) setModelOpen(modelOpen === 'model' ? undefined : 'model');
                      else props.connectModel();
                    }}
                  >
                    <span>
                      {needsSetup
                        ? activeModel
                          ? en
                            ? 'Reconnect'
                            : '重新连接'
                          : en
                            ? 'Connect model'
                            : '连接模型'
                        : (activeModel?.model ?? (en ? 'Choose model' : '选择模型'))}
                    </span>
                    {models.enabled && (!activeModel || needsSetup || !models.display?.fallbackWindow) && (
                      <Icon name="down" size={13} />
                    )}
                  </button>
                  {activeModel && !needsSetup && models.display?.fallbackWindow && (
                    <button
                      type="button"
                      className="effort-value"
                      ref={effortButton}
                      aria-label={
                        (en ? 'Reasoning effort · ' : '推理强度 · ') + effortLabel(tuning.reasoning, en)
                      }
                      title={en ? 'Reasoning effort' : '推理强度'}
                      aria-haspopup="menu"
                      aria-expanded={modelOpen === 'effort'}
                      aria-controls={modelOpen === 'effort' ? pickerId : undefined}
                      disabled={pickerDisabled || !tuning.enabled}
                      onClick={() => setModelOpen(modelOpen === 'effort' ? undefined : 'effort')}
                    >
                      {effortLabel(tuning.reasoning, en)}
                      <Icon name={modelOpen === 'effort' ? 'up' : 'down'} size={13} />
                    </button>
                  )}
                  {modelOpen === 'model' && (
                    <ModelMenu
                      menu={picker}
                      id={pickerId}
                      en={en}
                      models={models}
                      selected={tuning.selected}
                      choose={(next) => {
                        changeModel(next);
                        setModelOpen(undefined);
                        modelButton.current?.focus({ preventScroll: true });
                      }}
                      settings={() => {
                        setModelOpen(undefined);
                        modelButton.current?.focus({ preventScroll: true });
                        props.connectModel();
                      }}
                    />
                  )}
                  {modelOpen === 'effort' && (
                    <EffortMenu
                      menu={picker}
                      id={pickerId}
                      en={en}
                      tuning={tuning}
                      choose={(level) => {
                        tuning.setReasoning(level);
                        setModelOpen(undefined);
                        effortButton.current?.focus({ preventScroll: true });
                      }}
                    />
                  )}
                </div>
                <button
                  type="submit"
                  className="primary send"
                  aria-busy={!!queuedSend}
                  data-preparing={preparingSend}
                  title={
                    queuedSend
                      ? en
                        ? 'Sending…'
                        : '正在发送…'
                      : followUp
                        ? followUp.mode === 'steer'
                          ? en
                            ? 'Steer current task'
                            : '引导当前任务'
                          : en
                            ? 'Add to queue'
                            : '加入队列'
                        : concurrent
                          ? en
                            ? 'Send to Main'
                            : '交给 Main 调度'
                          : undefined
                  }
                  aria-label={en ? 'Send' : '发送'}
                  disabled={
                    unavailable ||
                    !!expired ||
                    !!conflict ||
                    !messageText.trim() ||
                    annotationsInvalid ||
                    tooLong ||
                    (!ready && !loadingDefault) ||
                    savingPermission ||
                    !!queuedSend ||
                    (buildBlocked && !preparingSend) ||
                    (waitingForDraft && !loadingDraft)
                  }
                >
                  {queuedSend ? (
                    <span role="status" aria-label={en ? 'Sending' : '正在发送'}>
                      …
                    </span>
                  ) : (
                    <Icon name="send" size={17} />
                  )}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </section>
  );
}
