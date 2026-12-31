import { engineeringMode, textModes } from '@omnioperator/workbench-client';
import { type ReactNode, useEffect, useState } from 'react';
import { label } from './board/data.js';
import { choiceIntro, isPlanReply, planChoices, planDraft, questionFor } from './board/progress.js';
import { ChangeSummary } from './changes.js';
import type { Run } from './channel.js';
import type { Grant } from './chat-approval.js';
import type { ChatProps } from './conversation-types.js';
import { Text } from './markdown.js';
import { CopyMessage, GuidedMessage, MessageTurn } from './message-turn.js';
import { ToolObservation } from './observations.js';
import { ReplyPage } from './reply-resources.js';
import { requestText } from './request-text.js';
import { type Restore, ResumeTurn } from './resume-turn.js';
import { SubagentActivity, WorkerLinks } from './team-activity.js';
import { mainQuery, ToolActivity, toolEvent, useTurnTrace } from './tool-activity.js';
import { TurnApproval } from './turn-approval.js';
import { interrupted, reasonText, recoverableTurn, referenceStart } from './turn-recovery.js';
import { Confirm, Icon, Status, when } from './ui.js';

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

export function Turn({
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
  openDelegated,
  canApprove,
  projectResults,
  summary,
  cursor,
  epoch,
  grant,
}: Pick<
  ChatProps,
  'tools' | 'events' | 'inspect' | 'inbox' | 'worker' | 'openTeam' | 'openDelegated' | 'commands' | 'epoch'
> & {
  children: ReactNode;
  guidance: Run[] | undefined;
  waitingForBudget: boolean;
  family: 'super' | 'direct' | undefined;
  run: Run;
  previous: Run | undefined;
  followUp: ((choice?: 'build' | 'ask', option?: string) => void) | undefined;
  restore: Restore;
  environment: ChatProps['environment'];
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
  const split = run.externalEvent ? -1 : referenceStart(run.input);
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
    // Other sessions can evict every event belonging to a still-running
    // job. Keep its transcript mounted until the host reports an outcome.
    !!worker &&
      !run.routed &&
      engineering &&
      (started || run.state === 'running' || run.review || historical),
  );
  const hasWorker =
    engineering &&
    (bridgeStopped ||
      run.review ||
      started ||
      !!trace?.developer.assignment ||
      !!trace?.reviewer?.assignment ||
      !!trace?.hasTools);
  const delegated =
    family === 'super' && run.mode === 'ask'
      ? [
          ...new Set(
            relevant.flatMap((e) => (e.kind === 'main.external-assigned' && e.subject ? [e.subject] : [])),
          ),
        ]
      : [];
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
      question={
        run.externalEvent ? run.input : split < 0 ? requestText(run.input, en) : run.input.slice(0, split)
      }
      {...(run.externalEvent && { notice: run.externalEvent, openEvent: tools.openExternalEvent })}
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
      {openDelegated &&
        delegated.map((id) => (
          <button key={id} type="button" className="outline worker-link" onClick={() => openDelegated(id)}>
            <Icon name="chat" size={15} />
            {en ? 'View Worker conversation' : '查看 Worker 会话'}
            {delegated.length > 1 && ' · ' + id.slice(0, 8)}
            <Icon name="arrow" size={13} />
          </button>
        ))}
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
