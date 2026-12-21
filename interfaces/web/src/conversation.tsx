import type { BranchPage, ClearPreview, Readiness, ThreadPage, WebCommand } from '@omnioperator/wb-contracts';
import {
  type RefObject,
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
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
import { requestText, conversationName } from './request-text.js';
import { AutomaticBuildDelivery } from './automatic-delivery.js';
import {
  type AutoBuild,
  type BuildPreflightIssue,
  buildPreflightIssue,
  buildPreflightText,
  defaultBuildText,
  preparing,
} from './build-preflight.js';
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
  verifiedIntent,
  type WriteBinding,
} from './intent.js';
import { activeMode, engineeringMode, modes as modeChoices, modeInfo, textModes } from './mode-info.js';
import { type Models, providerName, type SessionModel } from './model-config.js';
import { ToolObservation } from './observations.js';
import { PermissionPicker } from './permission-picker.js';
import { WorkingFolder } from './projects.js';
import type { useBranchCreation, useChatCommands, useDelivery } from './receipt.js';
import { type Restore, ResumeTurn } from './resume-turn.js';
import { SessionMenu, type SessionMenuState } from './session-menu.js';
import { TurnApproval } from './turn-approval.js';
import { interrupted, reasonText, recoverableTurn, referenceStart } from './turn-recovery.js';
import { Confirm, Detail, format, Icon, Mark, Modal, Status, Text, when } from './ui.js';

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
  mirror?: boolean;
  retained?: RefObject<boolean>;
  build: AutoBuild;
  defaultMode: Mode;
  workMode: boolean;
  onMode?: (mode: Mode) => void;
  sendKey: 'enter' | 'modifier';
  settingsOpen: boolean;
  tools: Tools;
  active: boolean;
  direct: boolean;
  inline: boolean;
  preserveComposer: boolean;
  recovery: boolean;
  targetRun: string;
  releaseTarget: () => void;
  checkRun: (id: string) => void;
  environment: () => void;
  menu: SessionMenuState | undefined;
  permissions: Map<string, Grant>;
  modes: Map<string, Mode>;
  snapshot: Snapshot;
  session: string;
  epoch: number;
  anchor: Reference | undefined;
  expired: boolean;
  expire: (source: Anchor, target: string) => void;
  drafts: Map<string, ComposerDraft>;
  branch: ReturnType<typeof useBranchCreation>;
  followChat: (operation: Promise<string | undefined>) => Promise<void>;
  commands: ReturnType<typeof useChatCommands>;
  delivery: ReturnType<typeof useDelivery>;
  bookmarks: Map<string, Bookmark>;
  unavailable: () => void;
  title: (name: string) => void;
  clear: () => void;
  choose: (id: string) => void;
  inspect: (id: string) => void;
  reviews: (r: ChatLinks) => void;
  inbox: () => void;
  files: () => void;
  projects: () => void;
  connectModel: () => void;
  models: Models;
  modelSelection: SessionModel | undefined;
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

function CopyAnswer({ text, en }: { text: string; en: boolean }) {
  const [result, show] = useState<'copied' | 'failed'>();
  useEffect(() => {
    if (!result) return;
    const id = setTimeout(() => show(undefined), 2500);
    return () => clearTimeout(id);
  }, [result]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      show('copied');
    } catch {
      show('failed');
    }
  }
  const label = en ? 'Copy answer' : '复制回答';
  return (
    <>
      <button type="button" aria-label={label} title={label} onClick={() => void copy()}>
        <Icon name={result === 'copied' ? 'check' : 'copy'} size={15} />
      </button>
      <small role="status">
        {result === 'copied'
          ? en
            ? 'Copied'
            : '已复制'
          : result === 'failed'
            ? en
              ? 'Select the text to copy it manually.'
              : '复制受限，请选中文字手动复制。'
            : ''}
      </small>
    </>
  );
}

type ToolActivityEvent = Timeline['events'][number];

const toolKinds = new Set(['read', 'edit', 'test', 'skill', 'mcp_query', 'symbols', 'definition', 'other']);

function toolActivityKind(kind: string) {
  if (kind === 'terminal.attached') return 'terminal';
  if (kind === 'tool.observed') return 'observed';
  if (!kind.startsWith('model.')) return undefined;
  const step = kind.slice('model.'.length);
  return toolKinds.has(step) ? step : undefined;
}

function toolActivityLabel(kind: string, en: boolean) {
  const labels: Record<string, [string, string]> = {
    read: ['读取文件', 'Read files'],
    edit: ['修改文件', 'Edit files'],
    test: ['运行检查', 'Run checks'],
    skill: ['技能调用', 'Skill'],
    mcp_query: ['MCP 调用', 'MCP call'],
    symbols: ['符号查询', 'Symbol lookup'],
    definition: ['定义查询', 'Definition lookup'],
    other: ['其他工具', 'Other tool'],
    terminal: ['终端已连接', 'Terminal attached'],
    observed: ['工具回执已记录', 'Tool receipt recorded'],
  };
  return labels[kind]?.[Number(en)] ?? (en ? 'Tool activity' : '工具活动');
}

function formatDuration(milliseconds: number, en: boolean) {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  const restSeconds = seconds % 60;
  if (en) {
    if (hours) return `${hours}h ${restMinutes}m ${restSeconds}s`;
    if (minutes) return `${minutes}m ${restSeconds}s`;
    return `${restSeconds}s`;
  }
  if (hours) return `${hours} 小时 ${restMinutes} 分 ${restSeconds} 秒`;
  if (minutes) return `${minutes} 分 ${restSeconds} 秒`;
  return `${restSeconds} 秒`;
}

// The model lane reports delegation and tool requests separately. Never
// infer that a requested edit was applied or that a review passed.
function coordination(kind: string, en: boolean) {
  if (kind === 'model.plan') return en ? 'Main returned a task plan' : '主会话返回分工方案';
  if (kind === 'model.reviewer') return en ? 'Independent review received' : '已收到独立评审意见';
  if (kind === 'model.response') return en ? 'Work responded' : '工作会话返回消息';
  return;
}

function ToolActivity({ run, events, en }: { run: Run; events: ToolActivityEvent[]; en: boolean }) {
  const rows = events
    .map((event) => ({ event, kind: toolActivityKind(event.kind) }))
    .filter((row): row is { event: ToolActivityEvent; kind: string } => !!row.kind);
  if (!rows.length) return null;
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.kind, (counts.get(row.kind) ?? 0) + 1);
  const summary = [
    'read',
    'edit',
    'test',
    'skill',
    'mcp_query',
    'symbols',
    'definition',
    'other',
    'terminal',
    'observed',
  ]
    .filter((kind) => counts.has(kind))
    .map((kind) => `${toolActivityLabel(kind, en)} ${counts.get(kind)}${en ? '' : ' 次'}`)
    .join(' · ');
  const activity =
    run.mode === 'build'
      ? events.filter((e) => toolActivityKind(e.kind) || coordination(e.kind, en))
      : rows.map(({ event }) => event);
  const end = Math.max(run.created, ...activity.map((event) => event.at));
  return (
    <details className="tool-activity" data-testid="tool-activity">
      <summary>
        <span className="tool-activity-chevron">
          <Icon name="down" size={13} />
        </span>
        <Icon name="command" size={15} />
        <span className="tool-activity-duration">
          {en ? 'Tool activity' : '工具活动'} · {formatDuration(end - run.created, en)}
        </span>
        <span className="tool-activity-summary">{summary || (en ? 'Recorded' : '已记录')}</span>
      </summary>
      <div className="tool-activity-list">
        {activity.map((event) => {
          const kind = toolActivityKind(event.kind);
          if (!kind)
            return (
              <div className="tool-activity-row" key={event.sequence}>
                <Icon name="graph" size={14} />
                <span>{coordination(event.kind, en)}</span>
                <time dateTime={new Date(event.at).toISOString()}>{when(event.at)}</time>
              </div>
            );
          return (
            <div className="tool-activity-row" key={event.sequence}>
              <Icon
                name={
                  kind === 'read' ? 'page' : kind === 'edit' ? 'diff' : kind === 'test' ? 'check' : 'command'
                }
                size={14}
              />
              <span>
                {run.mode === 'work' ? (en ? 'Here' : '当前会话') : 'Work'} · {toolActivityLabel(kind, en)}
              </span>
              <time dateTime={new Date(event.at).toISOString()}>{when(event.at)}</time>
              <small>
                {kind === 'observed' || kind === 'terminal'
                  ? en
                    ? 'Recorded'
                    : '已记录'
                  : en
                    ? 'Requested'
                    : '已请求'}
              </small>
            </div>
          );
        })}
      </div>
    </details>
  );
}

function Turn({
  children,
  run,
  previous,
  followUp,
  commands,
  tools,
  events,
  inspect,
  restore,
  checkRun,
  environment,
  inbox,
  inline,
  modern,
  summary,
  cursor,
  epoch,
  grant,
}: Pick<Props, 'tools' | 'events' | 'inspect' | 'inbox' | 'commands' | 'inline' | 'epoch'> & {
  children: ReactNode;
  run: Run;
  previous: Run | undefined;
  followUp: ((choice?: 'build' | 'ask', option?: string) => void) | undefined;
  restore: Restore;
  checkRun: Props['checkRun'];
  environment: Props['environment'];
  modern: boolean;
  summary: boolean;
  cursor: number;
  grant: Grant | undefined;
}) {
  const { lang: en } = tools;
  const blocked =
    !tools.allow('chat') || commands.clearing(run.session) || commands.busy('control', run.id, run.revision);
  const [observing, observe] = useState(false);
  const [history, showHistory] = useState(false);
  const relevant = events.filter((e) => e.run === run.id);
  const diff = run.input.indexOf('\n\n[Diff reference ');
  const split = referenceStart(run.input);
  const streamed = relevant.map((e) => e.text ?? '').join('');
  const recoverable = recoverableTurn(run);
  const checked =
    engineeringMode(run.mode) &&
    run.state === 'completed' &&
    /^Verified isolated candidate [a-f0-9]{64}$/.test(run.answer);
  const text = checked
    ? run.review
      ? run.mode === 'work'
        ? en
          ? 'Changes made here passed the isolated checks. Review them below.'
          : '当前会话已完成修改并通过隔离检查。可在下方核对改动。'
        : en
          ? 'Main received the verified changes from Work. Review the result below.'
          : '主会话已收到 Work 的修改和检查结果。隔离检查通过，可在下方验收。'
      : en
        ? 'Tests passed again. The original changes show the current review status.'
        : '复验通过。可在原修改下查看验收状态。'
    : run.answer || (run.state === 'running' ? streamed : '');
  const timeline = relevant.filter((e) => !e.text && (!modern || !toolActivityKind(e.kind)));
  const answered = modern && run.state === 'completed' && !!run.answer;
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
    const tool = toolActivityKind(kind);
    if (tool) return toolActivityLabel(tool, en);
    const step = coordination(kind, en);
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
  const traceLabel = run.terminal ? (en ? 'Observe terminal' : '终端观察') : en ? 'Tool trace' : '工具轨迹';
  const historyLabel = en ? 'Timeline' : '执行时间线';
  const cancellable = ['queued', 'running', 'approval', 'paused'].includes(run.state);
  // Keep the control's space while the first events catch up with the thread.
  const historyButton = modern && (timeline.length > 0 || cancellable) && (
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
  const historyDetails = modern && history && records.length > 0 && <div className="timeline">{records}</div>;
  async function control(command: 'pause' | 'resume' | 'cancel') {
    await commands.control(run, command);
  }
  return (
    <article className="turn" data-turn={run.id}>
      <div className="question">
        {split < 0 ? (
          requestText(run.input, en)
        ) : (
          <>
            {run.input.slice(0, split)}
            <details>
              <summary>
                {split === diff ? (en ? 'Diff reference' : '差异引用') : en ? 'Source reference' : '源码引用'}
              </summary>
              {requestText(run.input.slice(split + 2), en)}
            </details>
          </>
        )}
      </div>
      {!answered && (
        <header>
          {!modern && (
            <>
              <Mark size={24} />
              <b>{textModes[run.mode]}</b>
            </>
          )}
          {modern && <small className="turn-mode">{textModes[run.mode]}</small>}
          <small>{when(run.created)}</small>
          {interrupted(run) ? (
            <span className="status" data-state={run.state}>
              {en ? 'Interrupted' : '已中断'}
            </span>
          ) : (
            <Status state={run.state} en={en} />
          )}
          {historyButton}
        </header>
      )}
      {modern && <ToolActivity run={run} events={relevant} en={en} />}
      {text && <Text value={choiceIntro(text, choices)} />}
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
              {en ? 'Reply' : '补充信息'}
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
                    {en ? 'Continue in Super' : '交给 Super 实施'}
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
      {recoverable && (
        <ResumeTurn key={run.revision} tools={tools} run={run} restore={restore} streamed={streamed} />
      )}
      {engineeringMode(run.mode) && run.reason && !recoverable && (
        <p className="warning">
          {run.reason === 'CONFLICT' && run.state === 'failed'
            ? en
              ? 'The project changed or the file name is taken. Rescan the files in Build settings.'
              : '项目内容有变化或文件名已被占用。请在构建设置中重新扫描文件。'
            : run.reason === 'TEST_FAILED'
              ? en
                ? 'The pinned test failed. Review the original candidate for the test result.'
                : '原测试未通过。请在原候选的差异与证据中查看复验结果。'
              : run.state === 'review' || run.reason === 'REVIEW'
                ? (run.reason.startsWith('MODEL_') ? reasonText(run.reason, en) + ' ' : '') +
                  (en
                    ? 'Check the original build, tool trace and receipts before submitting more work.'
                    : '工程执行结果待核查。请先查看原构建、工具轨迹和回执，避免重复执行。')
                : run.reason === 'UNAVAILABLE'
                  ? en
                    ? 'Build was stopped before the Worker started. Check the project isolation environment, model binding and local bridge.'
                    : '工作会话尚未启动。请检查项目的构建环境和模型设置。'
                  : reasonText(run.reason, en)}
        </p>
      )}
      {run.state === 'running' &&
        (engineeringMode(run.mode) ? (
          <p className="muted">
            {run.mode === 'work'
              ? en
                ? 'Working directly in this conversation…'
                : '正在当前会话中执行开发任务…'
              : en
                ? 'Main is coordinating the work…'
                : '主会话正在协调开发任务…'}
          </p>
        ) : (
          <ModelWait key={text.length} started={!!text} en={en} />
        ))}
      {/* The thread can arrive before its events. Keep the disclosure in place
          so the first event cannot move Cancel between pointerdown and up. */}
      {!modern && (cancellable || timeline.length > 0) && (
        <details className="timeline">
          <summary>
            {historyLabel} · {timeline.length || '—'}
          </summary>
          {!timeline.length && (
            <p>
              {en
                ? 'No timeline entries for this run in the current view.'
                : '当前视图暂无本次运行的时间线记录。'}
            </p>
          )}
          {records}
        </details>
      )}
      {!answered && historyDetails}
      {inline && run.state === 'approval' && (
        <TurnApproval
          tools={tools}
          run={run}
          epoch={epoch}
          cursor={cursor}
          decisions={commands.decisions}
          grant={grant}
        />
      )}
      {summary && (
        <ChangeSummary key={'changes:' + run.revision} tools={tools} run={run.id} inspect={inspect} />
      )}
      {children}
      <div className={answered ? 'response-actions' : 'wrap'}>
        {answered && (
          <>
            <small className="turn-mode">{textModes[run.mode]}</small>
            <CopyAnswer text={text} en={en} />
            {historyButton}
          </>
        )}
        {run.review && !summary && (
          <button type="button" className="outline" onClick={() => inspect(run.id)}>
            <Icon name="diff" />
            {en ? 'Inspect changes' : '审查差异与证据'}
          </button>
        )}
        {engineeringMode(run.mode) && (run.state === 'review' || run.reason === 'REVIEW') && (
          <button type="button" className="outline" onClick={() => checkRun(run.id)}>
            {en ? 'Check build records' : '核查工程记录'}
          </button>
        )}
        {engineeringMode(run.mode) &&
          run.state === 'failed' &&
          !recoverable &&
          run.reason !== 'TEST_FAILED' && (
            <button type="button" className="outline" onClick={environment}>
              {en ? 'Check environment' : '检查执行环境'}
            </button>
          )}
        {engineeringMode(run.mode) && (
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
        {!inline && run.state === 'approval' && (
          <button type="button" className="primary" onClick={inbox}>
            {en ? 'View approval' : '查看审批范围'}
          </button>
        )}
        {['queued', 'paused'].includes(run.state) && (
          <button
            type="button"
            className="outline"
            disabled={blocked}
            onClick={() => void control(run.state === 'paused' ? 'resume' : 'pause')}
          >
            {run.state === 'paused' ? (en ? 'Resume' : '继续') : en ? 'Pause' : '暂停'}
          </button>
        )}
        {cancellable && !(inline && run.state === 'approval') && (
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
    </article>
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
  const role = menu ? 'menuitem' : undefined;
  function dismiss() {
    menu?.toggle(false);
    menu?.trigger.current?.focus({ preventScroll: true });
  }
  const actions = (
    <>
      {current.parent && (
        <button
          type="button"
          role={role}
          onClick={() => {
            dismiss();
            if (current.parent) choose(current.parent);
          }}
        >
          <Icon name="history" size={16} />
          {en ? 'Parent conversation' : '返回父会话'}
        </button>
      )}
      {!menu && <span className="spacer" />}
      <button
        type="button"
        role={role}
        disabled={!canBranch}
        onClick={() => {
          dismiss();
          void followChat(
            branch.create(conversationName(current, en).slice(0, 96) + (en ? ' · Branch' : ' · 分支')),
          );
        }}
      >
        <Icon name="branch" size={16} />
        {en ? 'Branch' : '分支'}
      </button>
      <button
        type="button"
        role={role}
        disabled={!canArchive}
        onClick={() => {
          dismiss();
          void change(archived ? 'resume' : 'archive');
        }}
      >
        {menu && <Icon name={archived ? 'restore' : 'archive'} size={16} />}
        {archived ? (en ? 'Restore' : '恢复') : en ? 'Archive' : '归档'}
      </button>
      <button
        type="button"
        role={role}
        className={menu ? 'clear-action' : 'outline'}
        disabled={disabled}
        onClick={() => {
          dismiss();
          void open();
        }}
      >
        {menu && <Icon name="trash" size={16} />}
        {label}
      </button>
    </>
  );
  return (
    <>
      {menu
        ? menu.open && (
            <SessionMenu trigger={menu.trigger} toggle={menu.toggle} en={en}>
              {actions}
            </SessionMenu>
          )
        : actions}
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
  const mode = activeMode(
    selectedMode ?? modes.get(session) ?? cached?.mode ?? headPage?.items[0]?.mode ?? props.defaultMode,
  );
  const { onMode } = props;
  useLayoutEffect(() => {
    onMode?.(mode);
  }, [mode, onMode]);
  const [buildCheck, setBuildCheck] = useState<
    { status: 'idle' | 'checking' | 'error' } | { status: 'ready'; readiness: Readiness }
  >({ status: 'idle' });
  const canRead = props.active && tools.allow('chat');
  const checkSequence = useRef(0);
  const { state: buildState, check: recheckDefaults } = props.build;
  const checkBuild = useCallback(async () => {
    const id = ++checkSequence.current;
    setBuildCheck({ status: 'checking' });
    try {
      const readiness = await request<Readiness>({ action: 'readiness' });
      if (id === checkSequence.current) {
        setBuildCheck({ status: 'ready', readiness });
        if (readiness.state === 'expiring' || readiness.state === 'expired') recheckDefaults();
      }
      return readiness;
    } catch {
      if (id === checkSequence.current) setBuildCheck({ status: 'error' });
      return undefined;
    }
  }, [request, recheckDefaults]);
  useEffect(() => {
    if (!engineeringMode(mode) || !canRead || props.settingsOpen || preparing(buildState)) {
      checkSequence.current++;
      setBuildCheck({ status: 'idle' });
      return;
    }
    void checkBuild();
  }, [mode, canRead, props.settingsOpen, checkBuild, buildState]);
  useEffect(() => {
    if (buildCheck.status !== 'ready' || buildCheck.readiness.state !== 'declared') return;
    const until = buildCheck.readiness.expires - Date.now() - 15000;
    const timer = window.setTimeout(
      () => void checkBuild(),
      Math.max(1000, Math.min(2147483647, until + 10)),
    );
    return () => window.clearTimeout(timer);
  }, [buildCheck, checkBuild]);
  const modelOptions =
    (props.models.data ?? props.models.display)?.items.flatMap((row) =>
      [...new Set([row.model, ...(row.models ?? [])])].map((model) => ({ ...row, model })),
    ) ?? [];
  const [modelOpen, setModelOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const modelFilter = modelQuery.trim().toLowerCase();
  const matchingModels =
    modelOpen && modelFilter
      ? modelOptions.filter((row) =>
          [row.model, row.name, row.provider, providerName(row.provider, en, props.models.catalogue)].some(
            (value) => value.toLowerCase().includes(modelFilter),
          ),
        )
      : modelOptions;
  const [contextOpen, setContextOpen] = useState(false);
  const [permissionOpen, setPermissionOpen] = useState(false);
  const permissionButton = useRef<HTMLButtonElement>(null);
  const permissionMenu = useRef<HTMLDivElement>(null);
  const [, permissionChanged] = useState(0);
  const [composing, setComposing] = useState(false);
  const [phase, setPhase] = useState<'checking' | 'sending'>(),
    [rev, revision] = useState<number | undefined>(cached?.base);
  const busy = !!phase;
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
    const trigger = modelOpen
      ? modelButton.current
      : permissionOpen
        ? permissionButton.current
        : contextButton.current;
    const menu = modelOpen ? picker.current : permissionOpen ? permissionMenu.current : contextMenu.current;
    if (!trigger || !menu) return;
    function dismiss() {
      setModelOpen(false);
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
    const buttons = () => Array.from(menu.querySelectorAll<HTMLButtonElement>('button:enabled'));
    const initial = menu.querySelector<HTMLButtonElement>('[aria-checked=true]:enabled') ?? buttons()[0];
    initial?.focus({ preventScroll: true });
    initial?.scrollIntoView({ block: 'nearest' });
    const close = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.target instanceof HTMLInputElement && menu.contains(e.target)) {
        if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const matches = menu.querySelectorAll<HTMLButtonElement>('[data-model]');
          if (e.key === 'Enter') matches[0]?.click();
          else matches[e.key === 'ArrowUp' ? matches.length - 1 : 0]?.focus();
          return;
        }
        if (e.key !== 'Escape') return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
        trigger.focus({ preventScroll: true });
      } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
        e.preventDefault();
        const items = buttons();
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
        if (local && (local.base ?? 0) !== d.revision && local.text !== d.text) {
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
    const choice = activeMode(selection);
    // Editing while the original save is in flight must not discard its key.
    const dirty = text !== value || drafts.get(session)?.dirty || !!conflict;
    const stored = savedDraft.current;
    if (
      !pending &&
      !conflict &&
      stored?.session === session &&
      stored.revision === base &&
      stored.text === text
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
    write(text, run.mode === 'work' && run.reason === 'SUPER_REQUIRED' ? 'build' : activeMode(run.mode));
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
    const result = await request<{ revision: number }>({
      action: 'save',
      key,
      revision: base,
      text,
      session,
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
      value.length > 4096 ||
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
  // Count only the free text here. The host checks the assembled reference
  // and model prompt independently before it queues the run.
  const bytes = value.length > 4096 && value.length <= 8000 ? new TextEncoder().encode(value).byteLength : 0;
  const tooLong = value.length > 8000 || bytes > 16384;
  const waitingForDraft = !!session && (!current || rev === undefined || failedRead === session);
  const source = anchor && !('run' in anchor) ? anchor : undefined;
  const expired = source && (props.expired || source.index !== snapshot.index);
  const selectedModel = props.modelSelection
    ? modelOptions.find(
        (option) =>
          option.id === props.modelSelection?.connection && option.model === props.modelSelection.model,
      )
    : undefined;
  const activeModel = props.modelSelection ? selectedModel : snapshot.model;
  const { models } = props;
  const modelOverride =
    !!props.modelSelection &&
    !!snapshot.model &&
    (activeModel?.provider !== snapshot.model.provider || activeModel?.model !== snapshot.model.model);
  const buildIssue: BuildPreflightIssue | undefined = engineeringMode(mode)
    ? buildPreflightIssue(
        buildCheck.status === 'ready' ? buildCheck.readiness : undefined,
        modelOverride,
        buildCheck.status === 'error',
      )
    : undefined;
  const waitingForBuild = preparing(buildState);
  const starter = buildState === 'starter';
  const autoHint =
    !starter && buildState !== 'ready' && buildState !== 'manual' && buildState !== 'busy'
      ? defaultBuildText(buildState, en)
      : '';
  const buildBlocked =
    engineeringMode(mode) &&
    (!!buildIssue || waitingForBuild || buildState === 'failed' || buildState === 'review');
  const ready =
    !!activeModel &&
    (!models.enabled ||
      (!!models.data && (selectedModel?.ready ?? models.data.ready) && !models.pending && !models.busy));
  const needsSetup = models.enabled && !!models.data && !ready && !models.pending && !models.busy;
  const chosen = props.permissions.get(session);
  const connection = props.modelSelection?.connection ?? models.data?.current ?? null;
  const grant =
    ready &&
    models.enabled &&
    chosen &&
    chosen.connection === connection &&
    chosen.revision === models.data?.revision &&
    chosen.model === activeModel?.model &&
    chosen.provider === activeModel.provider
      ? chosen
      : undefined;
  const displayGrant =
    chosen &&
    chosen.connection === connection &&
    chosen.model === activeModel?.model &&
    chosen.revision === snapshot.model?.revision
      ? chosen
      : undefined;
  function changePermission(next: PermissionMode) {
    if (!props.direct || !models.enabled || !tools.allow('work') || !activeModel || !models.data || !ready)
      return;
    if (next === 'ask') props.permissions.delete(session);
    else
      props.permissions.set(session, {
        mode: next,
        provider: activeModel.provider,
        model: activeModel.model,
        connection,
        revision: models.data.revision,
        runs: new Map(),
      });
    permissionChanged((n) => n + 1);
  }
  const reviewRun = thread?.items.find((item) => item.review)?.id;
  const latestBuild = headPage?.items[0];
  const previousPlan =
    thread && headPage?.cursor === thread.cursor && thread.items[0]?.id === latestBuild?.id
      ? thread.items[1]
      : undefined;
  // Navigation or a different selection ends a read-only check. A late
  // reply cannot start a write, even on a return to the same conversation.
  const checking = useRef(0);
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
          setModelQuery('');
          if (modelOptions.length) setModelOpen(true);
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
    value.length <= 4096 &&
    !!drafts.get(session)?.dirty;
  const persistEdit = useEffectEvent((text: string) => {
    if (autosave && text === value && !document.hidden) saveDraft();
  });
  useEffect(() => {
    if (!autosave) return;
    const timer = window.setTimeout(() => persistEdit(value), 900);
    return () => window.clearTimeout(timer);
  }, [autosave, value]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: bind the read to this view and selection.
  useLayoutEffect(() => {
    return () => {
      checking.current++;
    };
  }, [canRead, source, snapshot.index, current?.revision, conflict]);
  async function send() {
    if (
      unavailable ||
      expired ||
      !canRead ||
      sending.current ||
      conflict ||
      !value.trim() ||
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
    const draft = saving.current ?? rev;
    let target: Conversation | undefined = current;
    let submission: Submission | undefined;
    try {
      if (engineeringMode(mode)) {
        const readiness = await checkBuild();
        const issue = buildPreflightIssue(readiness, modelOverride, !readiness);
        if (issue) throw new NotSent(issue === 'model' ? 'BUILD_MODEL' : 'BUILD_ENVIRONMENT');
      }
      if (source) {
        const visit = checking.current;
        const { file, digest, index, line, end } = source;
        try {
          const page = await request<SourcePage>({
            action: 'source',
            file,
            digest,
            index,
            after: line - 1,
          });
          if (visit !== checking.current || document.hidden) return;
          if (!matchesSource(source, line - 1, end, page)) throw Error('CONFLICT');
        } catch (reason) {
          if (visit !== checking.current) return;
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
          title: Array.from(value.trim().replace(/\s+/g, ' ')).slice(0, 48).join(''),
          key: key(),
        } satisfies WebCommand;
        pin({ key: create.key, action: 'create', binding: bindWrite(tools.project, create) });
        target = await request<Conversation>(create);
        created = true;
      }
      if (!mounted.current) return;
      const body = {
        key: key(),
        text: value,
        mode,
        revision: target.revision,
        session: target.id,
        ...(models.data && {
          binding: {
            revision: models.data.revision,
            ...props.modelSelection,
          },
        }),
      };
      let message: Extract<WebCommand, { action: 'submit' | 'feedback' }>;
      if (anchor && 'run' in anchor) {
        const { run, ...change } = anchor;
        message = { action: 'feedback', ...body, run, change };
      } else message = { action: 'submit', ...body, ...(anchor ? { anchor } : {}) };
      const command: Submission = {
        key: body.key,
        action: message.action,
        binding: bindWrite(tools.project, message),
        target: target.id,
        text: value,
        ...(created && { created: true, title: target.title }),
        ...(source && { source }),
        draft,
      };
      submission = command;
      pin(command);
      const result = await request<Record<string, unknown>>(message);
      if (!matchesRun(command.target, result)) throw Error('REVIEW');
      if (active(command) && grant && props.permissions.get(session) === grant) {
        if (!session) {
          props.permissions.delete('');
          if (!props.permissions.has(command.target)) props.permissions.set(command.target, grant);
        }
        if (
          props.permissions.get(command.target) === grant &&
          typeof result['id'] === 'string' &&
          (grant.provider !== 'local' || engineeringMode(mode))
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
          error(e);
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
    <section className="chat">
      <div ref={scroller} onScroll={scroll} className="scroll">
        <div className="feed">
          {current && thread && props.active && (
            <div className={props.menu ? 'session-notices' : 'bar tools'}>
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
          {thread && <BranchContext key={session + '-' + thread.cursor} thread={thread} tools={tools} />}
          {sent?.session === session && !thread && (
            <article className="turn" data-turn={'pending-' + sent.session}>
              <div className="question">{sent.text}</div>
            </article>
          )}
          {thread?.items.toReversed().map((r) => (
            <Turn
              key={r.id}
              run={r}
              previous={previousPlan}
              followUp={
                props.direct &&
                props.active &&
                !archived &&
                r.state === 'completed' &&
                headPage?.items[0]?.id === r.id &&
                r.session === session &&
                tools.allow('chat')
                  ? (choice, option) => {
                      if (choice) {
                        const text = option
                          ? (en ? 'I choose ' : '我选择') + option
                          : planDraft(r, choice === 'build', en, previousPlan);
                        if (!text || !canRestore || sending.current || document.hidden || value || anchor)
                          return;
                        write(text, choice);
                      }
                      input.current?.focus();
                    }
                  : undefined
              }
              commands={commands}
              tools={tools}
              inbox={props.inbox}
              inline={props.inline && props.active && tools.allow('approval')}
              modern={!!props.menu}
              summary={props.direct && props.active && tools.allow('work') && r.id === reviewRun}
              cursor={snapshot.cursor}
              epoch={epoch}
              grant={props.active ? grant : undefined}
              inspect={props.inspect}
              restore={restore}
              checkRun={props.checkRun}
              environment={props.environment}
              events={events}
            >
              {r.id === reviewRun && (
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
                    thread.cursor === headPage?.cursor &&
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
          {(!session || thread?.items.length === 0) && (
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
              <p>
                {starter && engineeringMode(mode) ? defaultBuildText('starter', en) : modeInfo[mode][enIndex]}
              </p>
              <div className="workspace-links">
                <WorkingFolder name={tools.project.name} en={en} show={props.projects} />
                <button type="button" onClick={props.files}>
                  {en ? 'Browse files' : '浏览文件'}
                  <Icon name="arrow" size={14} />
                </button>
              </div>
              <div className="prompts">
                {modeChoices.map((m) => (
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
          {props.inline &&
            [...commands.decisions.entries.values()].map(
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
          {!models.enabled && !snapshot.model && tools.allow('chat') && (
            <p className="muted">
              {en
                ? 'No model bound. Connect one in the full local workbench.'
                : '尚未绑定模型。请在本机完整工作台中连接模型。'}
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
          {buildBlocked && (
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
              {!waitingForBuild && buildState !== 'empty' && buildIssue !== 'checking' && (
                <>
                  <span className="spacer" />
                  <button
                    type="button"
                    aria-label={en ? 'Check again' : '重新核对'}
                    title={en ? 'Check again' : '重新核对'}
                    disabled={buildCheck.status === 'checking'}
                    onClick={() => {
                      recheckDefaults();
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
                      {en ? 'Configure builds' : '配置构建环境'}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
          {!tools.allow('chat') ? (
            <p className="muted">{en ? 'No chat access for this page' : '当前页面未授予会话操作权限'}</p>
          ) : (
            <form
              autoComplete="off"
              className="composer"
              data-draft-ready={!!session && !waitingForDraft && !pending && !conflict}
              data-saving={savingDraft}
              data-direct={props.direct}
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >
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
              {anchor && (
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
              {value.length > 4096 && (
                <p className={tooLong ? 'warning' : 'muted'} role="status">
                  {value.length > 8000
                    ? (en ? 'Shorten by ' : '请缩短 ') +
                      format(value.length - 8000) +
                      (en ? ' UTF-16 units before sending.' : ' 个 UTF-16 码元，原文已保留。')
                    : bytes > 16384
                      ? (en ? 'Shorten by ' : '请缩短 ') +
                        format(bytes - 16384) +
                        (en ? ' UTF-8 bytes before sending.' : ' 个 UTF-8 字节，原文已保留。')
                      : (en
                          ? 'Draft saving is limited to 4,096 units. Remaining before references: '
                          : '保存草稿上限 4,096，加入引用前可再输入 ') + format(8000 - value.length)}
                </p>
              )}
              <textarea
                autoComplete="off"
                ref={input}
                aria-label={en ? 'Message' : '消息'}
                placeholder={
                  starter && engineeringMode(mode)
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
                          : '描述任务，主会话会规划并安排开发…'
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
                onPointerDown={(e) => {
                  e.currentTarget.dataset['pointer'] = '';
                }}
                onBlur={(e) => {
                  delete e.currentTarget.dataset['pointer'];
                }}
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
                  aria-label={
                    models.enabled
                      ? en
                        ? 'Add a reference or review changes'
                        : '添加引用或查看改动'
                      : en
                        ? 'Reference source'
                        : '引用源码'
                  }
                  aria-haspopup={models.enabled ? 'menu' : undefined}
                  title={en ? 'Add a reference or review changes' : '添加引用或查看改动'}
                  aria-expanded={contextOpen}
                  aria-controls={contextOpen ? 'composer-context-menu' : undefined}
                  className={contextOpen ? 'context-trigger active' : 'context-trigger'}
                  onClick={() => (models.enabled ? setContextOpen((open) => !open) : props.files())}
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
                  {modeChoices.map((m) => (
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
                {props.direct && (
                  <PermissionPicker
                    key={JSON.stringify([connection, activeModel?.model, models.data?.revision])}
                    en={en}
                    selected={displayGrant?.mode ?? 'ask'}
                    choose={changePermission}
                    trigger={permissionButton}
                    menu={permissionMenu}
                    open={permissionOpen}
                    toggle={setPermissionOpen}
                    disabled={!ready || unavailable || !models.enabled}
                    local={activeModel?.provider === 'local'}
                    destination={
                      activeModel
                        ? (selectedModel?.name ?? providerName(activeModel.provider, en, models.catalogue)) +
                          ' · ' +
                          activeModel.model
                        : ''
                    }
                  />
                )}
                <span className="spacer" />
                {props.direct && (
                  <ContextMeter
                    en={en}
                    head={props.active ? headPage : undefined}
                    text={value}
                    mode={mode}
                    reference={!!anchor}
                    provider={activeModel?.provider}
                    request={request}
                  />
                )}
                {!props.direct && session && (
                  <button
                    type="button"
                    className="save-draft"
                    disabled={
                      unavailable || savingDraft || !!conflict || waitingForDraft || value.length > 4096
                    }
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
                    aria-haspopup={modelOptions.length ? 'menu' : 'dialog'}
                    aria-expanded={modelOpen}
                    aria-controls={modelOpen ? 'conversation-model-menu' : undefined}
                    disabled={unavailable || !models.enabled || models.busy}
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
                      setModelQuery('');
                      if (modelOptions.length) setModelOpen((open) => !open);
                      else props.connectModel();
                    }}
                  >
                    {props.direct && !needsSetup && <Icon name="bolt" size={14} />}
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
                    {models.enabled && <Icon name="down" size={14} />}
                  </button>
                  {modelOpen && (
                    <div
                      ref={picker}
                      id="conversation-model-menu"
                      className="model-picker-menu"
                      role="menu"
                      aria-label={en ? 'Conversation model' : '会话模型'}
                    >
                      <div className="model-picker-heading">
                        <b>{en ? 'Conversation model' : '会话模型'}</b>
                        <small>
                          {en
                            ? 'Applies to the next message in this chat. History stays here.'
                            : '从下一条消息开始使用，保留本会话历史。'}
                        </small>
                        {modelOptions.length > 1 && (
                          <input
                            type="search"
                            autoComplete="off"
                            aria-label={en ? 'Search models or connections' : '搜索模型或连接'}
                            placeholder={en ? 'Search models or connections' : '搜索模型或连接'}
                            value={modelQuery}
                            onChange={(event) => setModelQuery(event.target.value)}
                          />
                        )}
                      </div>
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={!props.modelSelection}
                        className={!props.modelSelection ? 'selected' : undefined}
                        onClick={() => {
                          props.setModelSelection(undefined);
                          setModelOpen(false);
                          modelButton.current?.focus({ preventScroll: true });
                        }}
                      >
                        <span>
                          <b>{en ? 'Follow global default' : '跟随全局默认'}</b>
                          <small>
                            {snapshot.model?.model ?? '—'}
                            {!models.data?.ready && (en ? ' · Unavailable' : ' · 不可用')}
                          </small>
                        </span>
                        {!props.modelSelection && <Icon name="check" size={15} />}
                      </button>
                      {!matchingModels.length && (
                        <small className="model-picker-empty" role="status">
                          {en ? 'No matching models.' : '没有匹配的模型。'}
                        </small>
                      )}
                      {matchingModels.map((option) => (
                        <button
                          data-model={option.model}
                          type="button"
                          role="menuitemradio"
                          aria-checked={
                            props.modelSelection?.connection === option.id &&
                            props.modelSelection.model === option.model
                          }
                          className={
                            props.modelSelection?.connection === option.id &&
                            props.modelSelection.model === option.model
                              ? 'selected'
                              : undefined
                          }
                          key={option.id + option.model}
                          onClick={() => {
                            if (option.ready)
                              props.setModelSelection({ connection: option.id, model: option.model });
                            else props.connectModel();
                            setModelOpen(false);
                            modelButton.current?.focus({ preventScroll: true });
                          }}
                        >
                          <span>
                            <b>{option.model}</b>
                            <small>
                              {option.name}
                              {!option.ready && (en ? ' · Reconnect' : ' · 重新连接')}
                            </small>
                          </span>
                          {props.modelSelection?.connection === option.id &&
                            props.modelSelection.model === option.model && <Icon name="check" size={15} />}
                        </button>
                      ))}
                      <button
                        type="button"
                        role="menuitem"
                        className="model-picker-settings"
                        onClick={() => {
                          setModelOpen(false);
                          props.connectModel();
                        }}
                      >
                        <Icon name="settings" size={15} />
                        {en ? 'Manage connections' : '管理模型连接'}
                      </button>
                    </div>
                  )}
                </div>
                <button
                  type="submit"
                  className="primary send"
                  aria-label={en ? 'Send' : '发送'}
                  disabled={
                    unavailable ||
                    !!expired ||
                    !!conflict ||
                    !value.trim() ||
                    tooLong ||
                    !ready ||
                    buildBlocked ||
                    waitingForDraft
                  }
                >
                  <Icon name="send" size={props.direct ? 17 : 21} />
                </button>
              </div>
            </form>
          )}
          {!props.direct && (
            <div className="bar caption">
              {activeModel && (
                <details className="outbound">
                  <summary>
                    {activeModel.provider !== 'local'
                      ? en
                        ? 'External model · review disclosure'
                        : '外部模型 · 查看披露范围'
                      : en
                        ? 'Local model · review inputs'
                        : '本机模型 · 查看输入范围'}
                  </summary>
                  <p>
                    {en
                      ? 'The prompt may include your text, selected lines and up to 12 previous exchanges, including branch context.'
                      : '请求可能包含当前文本、所选引用和最近至多 12 轮对话（含分支上下文）。'}
                  </p>
                  {engineeringMode(mode) && (
                    <p>
                      {en
                        ? 'Building requires separate approval for the file scope and isolated tests.'
                        : '构建还需核准文件清单、可写范围及隔离测试。'}
                    </p>
                  )}
                  <p>
                    {activeModel.provider !== 'local'
                      ? en
                        ? 'Check the exact scope in the approval inbox before anything is sent.'
                        : '发送前请在审批中心核对实际披露内容。'
                      : en
                        ? 'The local service receives the request on submit. Check its forwarding policy.'
                        : '提交后由回环服务接收，请确认该服务的转发策略。'}
                  </p>
                </details>
              )}
              <span className="spacer" />
              <span>
                {engineeringMode(mode)
                  ? en
                    ? 'Requires approval · Candidate only'
                    : '需审批 · 仅生成候选'
                  : 'Shift + Enter ' + (en ? 'for a new line' : '换行')}
              </span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
