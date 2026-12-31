import type { WorkerSession, WorkerThread } from '@omnioperator/wb-contracts';
import { type ReactNode, useEffect, useState } from 'react';
import type { Board } from './board/data.js';
import { CopyMessage, MessageTurn } from './message-turn.js';
import { Text } from './markdown.js';
import { assignmentText } from './request-text.js';
import { SubagentActivity, useTeam, WorkerIdentity, WorkerLinks, workerProgress } from './team-activity.js';
import { readWorker, ToolActivity, workerTrace } from './tool-activity.js';
import { Icon, Status, when } from './ui.js';
import { workerTarget } from './worker-routing.js';

export type WorkerSource = Pick<WorkerSession, 'session' | 'run' | 'role'> & { workerId?: string };
export function WorkerChat({
  supported,
  steps,
  teams,
  workerId: requested,
  identify,
  openRun,
  editor,
  switchRole,
  board,
  initialReviewer,
  back,
  inspect,
}: {
  supported: boolean;
  steps: boolean;
  teams: boolean;
  workerId: string | undefined;
  identify: (id: string, name: string) => void;
  openRun: (run: string, workerId: string) => void;
  editor: (source: WorkerSource, initial: string, intro: ReactNode, running: boolean) => ReactNode;
  switchRole: () => void;
  board: Board;
  initialReviewer: boolean;
  back: () => void;
  inspect: () => void;
}) {
  const {
    request,
    en,
    project: { id: project, trust },
    generation,
    session,
    run,
    cursor,
  } = board;
  const roleId = initialReviewer ? 'reviewer' : 'developer';
  const { team, pending, failed, reload } = useTeam(
    request,
    { project, trust, generation, session, run, cursor },
    teams && !initialReviewer,
  );
  const target = workerTarget(team?.members ?? [], requested, initialReviewer);
  const member = target.member;
  const workerId = member?.workerId;
  const choose = target.kind === 'choose';
  const missing = target.kind === 'missing';
  const [attempt, retry] = useState(0);
  const key = JSON.stringify([
    project,
    trust,
    generation,
    session,
    run,
    roleId,
    target.kind,
    workerId,
    attempt,
  ]);
  useEffect(() => {
    if (member && !initialReviewer) identify(member.workerId, member.module);
  }, [member, initialReviewer, identify]);
  const scoped = team && team.members.length > 1 && member;
  const [view, set] = useState<{ key: string; data?: WorkerThread; initial?: string }>();
  // Cursor changes refresh the original assignment in place. They must never
  // remount the editor or adopt a different session during the first send.
  const resolved = view?.key === key ? view.initial : undefined;
  useEffect(() => {
    // Never resolve a role-only session while the roster is loading. The
    // host treats an omitted developer id as the first member of the team.
    if (pending || failed || missing) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const data = await readWorker(
        request,
        { project, trust, generation, run, session, cursor },
        signal,
        roleId === 'developer' && !choose,
      );
      if (signal.aborted) return;
      let initial = resolved;
      if (!choose && supported && initial === undefined && data[roleId]) {
        const link = await request<WorkerSession>(
          { action: 'workerSession', session, run, role: roleId, ...(workerId && { workerId }) },
          signal,
        );
        if (
          link.project !== project ||
          link.trust !== trust ||
          link.generation !== generation ||
          link.session !== session ||
          link.run !== run ||
          link.role !== roleId ||
          link.id === session
        )
          throw Error('CONFLICT');
        initial = link.id ?? '';
      }
      if (!signal.aborted) set({ key, data, ...(initial !== undefined && { initial }) });
    }
    void load().catch((e) => {
      if (signal.aborted) return;
      set((old) =>
        old?.key === key && old.data && e?.message !== 'DENIED' && e?.message !== 'CONFLICT' ? old : { key },
      );
    });
    return () => controller.abort();
  }, [
    request,
    project,
    trust,
    generation,
    session,
    run,
    cursor,
    key,
    roleId,
    supported,
    resolved,
    workerId,
    pending,
    failed,
    missing,
    choose,
  ]);
  if (pending || (!failed && !missing && view?.key !== key))
    return (
      <p className="pane-note" role="status">
        {en ? 'Loading conversation…' : '正在读取会话…'}
      </p>
    );
  if (failed)
    return (
      <button type="button" className="outline worker-link" onClick={reload}>
        {en ? 'Reload Worker' : '重新读取 Worker'}
      </button>
    );
  const thread = view?.key === key ? view.data : undefined;
  if (!view || !thread || missing)
    return (
      <div className="contents" role="status">
        <p>{en ? 'This Worker conversation is unavailable.' : '当前请求没有可访问的 Worker 会话。'}</p>
        <button
          type="button"
          onClick={() => {
            reload();
            retry((value) => value + 1);
          }}
        >
          {en ? 'Reload Worker' : '重新读取 Worker'}
        </button>
        <button type="button" onClick={back}>
          {en ? 'Return to main chat' : '返回主会话'}
        </button>
      </div>
    );
  if (choose && team)
    return (
      <section className="contents">
        <h3>{en ? 'Choose a Worker conversation' : '选择 Worker 会话'}</h3>
        <WorkerLinks team={team} state={thread.state} en={en} open={(id) => openRun(run, id)} />
        <button type="button" className="outline" onClick={back}>
          {en ? 'Return to main chat' : '返回主会话'}
        </button>
      </section>
    );
  const reviewer = initialReviewer;
  const { assignment, report } = (reviewer ? thread.reviewer : thread.developer) ?? {};
  const active = ['queued', 'approval', 'running', 'paused'].includes(thread.state);
  const main = thread.mode === 'build';
  const role = reviewer ? (en ? 'Reviewer' : '独立评审') : en ? 'Development & testing' : '实现与自测';
  const progress = scoped && team ? workerProgress(team, scoped, thread.state, en) : undefined;
  const answer = progress ? progress.task?.summary : report?.summary;
  const waiting = progress ? progress.state === 'running' || progress.state === 'assigned' : active;
  const stopped = progress ? progress.state === 'failed' : thread.state === 'failed';
  const original = en ? 'Original request' : '原始需求';
  const sender = assignment && main ? 'Main' : original;
  const intro = (
    <>
      <div className="worker-heading">
        <Icon name="person" size={16} />
        <b>{role}</b>
        <button type="button" className="outline" onClick={back}>
          {en ? 'Return to main chat' : '返回主会话'}
        </button>
        {(thread.reviewer || initialReviewer) && (
          <button type="button" className="outline" onClick={switchRole}>
            {reviewer ? (en ? 'Developer' : '切换到开发') : en ? 'Reviewer' : '切换到评审'}
          </button>
        )}
        {thread.state === 'review' ? (
          <span className="status" data-state="review">
            {en ? 'Unconfirmed outcome' : '结果未确认'}
          </span>
        ) : progress ? (
          <span className="status" data-state={progress.member.continuedIn ? 'continued' : progress.state}>
            {progress.label}
          </span>
        ) : (
          <Status state={thread.state} en={en} />
        )}
      </div>
      {member && (
        <WorkerIdentity member={member} en={en} run={run} openRun={(run) => openRun(run, member.workerId)} />
      )}
      <MessageTurn
        id={thread.run}
        en={en}
        created={assignment?.at ?? thread.created}
        sender={sender}
        question={
          (scoped ? scoped.files.join(' · ') + '\n' : '') +
          (assignment ? assignmentText(assignment.objective, en) : thread.input)
        }
      >
        {!assignment && main && !active && (
          <p className="worker-note">
            {en
              ? 'The Main assignment was not retained. The original user request is shown above.'
              : '这次没有留存 Main 派工原文，上方是你的原始需求。'}
          </p>
        )}
        <div className="worker-speaker">
          <Icon name="chat" size={15} />
          {reviewer ? 'Reviewer' : 'Worker'}
        </div>
        {!reviewer && (
          <ToolActivity
            key={thread.run}
            trace={workerTrace(thread)}
            state={thread.state}
            actor="developer"
            {...(team && { team })}
            {...(progress && { progress })}
            request={steps ? request : undefined}
            en={en}
          />
        )}
        {!reviewer && <SubagentActivity team={team} member={member} request={request} en={en} />}
        {answer && (thread.state === 'review' || thread.state === 'failed') && (
          <p className="worker-note" role="status">
            {en
              ? 'This report is unverified. No successful result has been confirmed.'
              : '以下是 Worker 的报告，执行记录未能证实任务成功。'}
          </p>
        )}
        {progress?.state === 'completed' && active && (
          <p className="worker-note" role="status">
            {en
              ? 'Proposal received. The overall task is still in progress.'
              : '已回报修改建议，整轮任务仍在进行。'}
          </p>
        )}
        {answer ? (
          <Text value={answer} />
        ) : progress?.member.continuedIn ? (
          <p className="worker-note" role="status">
            {en
              ? 'No proposal in this batch. This Worker continued in the next batch.'
              : '本批未回报修改建议，原 Worker 已在下一批继续处理。'}
          </p>
        ) : stopped && !reviewer ? (
          <p className="worker-note" role="status">
            {en ? 'The Worker stopped without a final reply.' : '这次任务未完成，Worker 没有返回最终回复。'}
          </p>
        ) : waiting && !reviewer && !progress && thread.calls.length ? null : (
          <p className="worker-note" role="status">
            {waiting
              ? en
                ? 'Waiting for the Worker report…'
                : '等待 Worker 回报…'
              : en
                ? 'No Worker reply text was retained.'
                : '这次没有留存 Worker 回复原文。'}
          </p>
        )}
        <div className="response-actions">
          {answer && <CopyMessage text={answer} en={en} />}
          {!reviewer && thread.files.some((file) => !scoped || scoped.files.includes(file)) && (
            <button type="button" className="outline" onClick={inspect}>
              <Icon name="diff" />
              {en ? 'View changes' : '查看变更'}
            </button>
          )}
          {report && !scoped && <time dateTime={new Date(report.at).toISOString()}>{when(report.at)}</time>}
        </div>
      </MessageTurn>
    </>
  );
  // Follow-ups still target the active run until integration has finished.
  if (view.initial !== undefined)
    return editor(
      { session, run, role: roleId, ...(workerId && { workerId }) },
      view.initial,
      intro,
      !reviewer && active,
    );
  return (
    <section className="chat worker-chat" aria-label={en ? 'Worker conversation' : 'Worker 会话'}>
      <div className="scroll">
        <div className="feed">{intro}</div>
      </div>
      <p className="pane-note">
        {supported
          ? en
            ? 'No reviewer was assigned.'
            : '本次没有独立评审。'
          : en
            ? 'Update the local gateway to reply.'
            : '更新本机网关后可继续对话。'}
      </p>
    </section>
  );
}
