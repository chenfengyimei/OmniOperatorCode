import { useHost } from './host.js';
import type { DevelopmentTeam, WorkerThread } from '@omnioperator/wb-contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { key, type Request, type Run } from './channel.js';
import { bindWrite, recoverIntent } from './intent.js';
import type { StepSource } from './tool-detail.js';
import { Icon } from './ui.js';
import { activityStatusLabel, projectActivityStatus } from '@omnioperator/workbench-client';

export type Member = DevelopmentTeam['members'][number];
type Task = DevelopmentTeam['steps'][number];

export function useTeam(
  request: Request,
  source: (StepSource & { turn?: Pick<Run, 'state' | 'delivery' | 'answer'> }) | undefined,
  enabled: boolean,
  main = false,
) {
  const { project, trust, generation, session, run, cursor, turn } = source ?? {};
  const [revision, refresh] = useState(0);
  // A whole batch may finish before its first event reaches this client.
  // Never carry a live roster across a turn transition, even on read failure.
  // The host can update an earlier delivery when it dispatches a later
  // batch. Re-read on that change without parsing prose or polling history.
  const savedReply = main && turn?.delivery === 'saved' ? turn.answer : undefined;
  const state = turn?.state,
    delivery = turn?.delivery;
  const id = useMemo(
    () => ({ project, trust, generation, session, run, main, state, delivery, savedReply, revision }),
    [project, trust, generation, session, run, main, state, delivery, savedReply, revision],
  );
  const [saved, set] = useState<{ key: typeof id; team?: DevelopmentTeam }>();
  useEffect(() => {
    if (!enabled || !project || !trust || !generation || !session || !run || cursor === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    void request<DevelopmentTeam>({ action: 'developmentTeam', session, run }, signal)
      .then((team) => {
        if (signal.aborted) return;
        if (
          team.project !== project ||
          team.trust !== trust ||
          team.generation !== generation ||
          team.session !== session ||
          team.run !== run ||
          team.cursor < cursor
        )
          throw Error('CONFLICT');
        set({
          key: id,
          team: main ? { ...team, steps: team.steps.filter((s) => s.role === 'worker') } : team,
        });
      })
      .catch((e) => {
        if (!signal.aborted)
          set((old) =>
            old?.key === id && old.team && !['CONFLICT', 'DENIED'].includes(e?.message) ? old : { key: id },
          );
      });
    return () => controller.abort();
  }, [request, enabled, id, project, trust, generation, session, run, cursor, main]);
  const current = enabled && saved?.key === id ? saved : undefined;
  return {
    team: current?.team,
    pending: enabled && !current,
    failed: !!current && !current.team,
    reload: () => {
      set(undefined);
      refresh((v) => v + 1);
    },
  };
}

function Retry({
  task,
  team,
  request,
  en,
}: {
  task: Task;
  team: DevelopmentTeam;
  request: Request;
  en: boolean;
}) {
  const busy = useRef(false);
  const [status, set] = useState<'pending' | 'unknown' | 'expired'>();
  useEffect(() => {
    const timer = window.setTimeout(() => set('expired'), Math.max(0, task.retryUntil - Date.now()));
    return () => window.clearTimeout(timer);
  }, [task.retryUntil]);
  async function retry() {
    if (busy.current || Date.now() >= task.retryUntil) return;
    busy.current = true;
    set('pending');
    const { session, run, project, trust } = team;
    const command = {
      action: 'retrySubagent' as const,
      session,
      run,
      key: key(),
      subagent: task.id,
      revision: task.revision,
    };
    const binding = bindWrite({ id: project, trust }, command);
    try {
      const receipt = await request<{ id: string; revision: number }>(command);
      if (receipt.id !== run || receipt.revision !== task.revision + 1) throw Error('CONFLICT');
    } catch {
      const result = await recoverIntent(request, command, binding).catch(() => undefined);
      if (result?.state !== 'accepted' || result.reference !== run || result.revision !== task.revision + 1)
        set('unknown');
    }
  }
  return status ? (
    <span role="status">
      {status === 'unknown'
        ? en
          ? 'Waiting for confirmation'
          : '等待确认重试结果'
        : status === 'expired'
          ? en
            ? 'Worker is taking over'
            : '已交还 Worker'
          : en
            ? 'Resuming…'
            : '正在继续…'}
    </span>
  ) : (
    <button type="button" className="outline" onClick={() => void retry()}>
      {en ? 'Retry' : '重试'}
    </button>
  );
}

const states = {
  running: ['执行中', 'Running'],
  completed: ['已返回', 'Returned'],
  interrupted: ['连接中断', 'Interrupted'],
  failed: ['未完成', 'Failed'],
  cancelled: ['已取消', 'Cancelled'],
};
const workerStates = {
  ...states,
  assigned: ['已派工', 'Assigned'],
  completed: ['已回报', 'Reported'],
};

// A proposal can arrive before the rest of the run has finished. The
// member's status must never imply that the project has been saved.
export function workerProgress(
  team: DevelopmentTeam,
  member: Member,
  run: WorkerThread['state'],
  en: boolean,
) {
  const task = team.steps.find((step) => step.role === 'worker' && step.workerId === member.workerId);
  const state =
    task?.state ??
    (run === 'cancelled'
      ? 'cancelled'
      : ['completed', 'failed', 'review'].includes(run)
        ? 'failed'
        : 'assigned');
  const label =
    member.continuedIn && state !== 'completed'
      ? en
        ? 'Continued in next batch'
        : '已转入下一批'
      : workerStates[state][en ? 1 : 0];
  return {
    member,
    task,
    state,
    label,
    activity: projectActivityStatus({ source: 'worker', state }),
  };
}
export function SubagentActivity({
  team,
  member,
  request,
  en,
}: {
  team: DevelopmentTeam | undefined;
  member: Member | undefined;
  request: Request;
  en: boolean;
}) {
  if (!team || !member) return null;
  const tasks = team.steps.filter((s) => s.role === 'subagent' && s.workerId === member.workerId);
  if (!tasks.length) return null;
  return (
    <section className="subagent-activity" aria-label={en ? 'Subagents' : '子代理'}>
      {tasks.map((task) => (
        <div key={task.id} className="subagent-task">
          <details
            data-activity-state={projectActivityStatus({ source: 'subagent', state: task.state }).state}
          >
            <summary>
              <span>
                {en ? 'Subagent' : '子代理'} · {task.title}
              </span>{' '}
              <small
                title={activityStatusLabel(
                  projectActivityStatus({ source: 'subagent', state: task.state }),
                  en,
                )}
              >
                {states[task.state][en ? 1 : 0]}
              </small>
            </summary>
            <div className="subagent-report">
              <small>
                {task.files.join(' · ')}{' '}
                {task.attempt > 1 && (en ? ' · Attempt ' + task.attempt : ' · 第 ' + task.attempt + ' 次')}
              </small>
              {task.summary && <p>{task.summary}</p>}
            </div>
          </details>
          {task.state === 'interrupted' && (
            <Retry key={task.revision} task={task} request={request} team={team} en={en} />
          )}
        </div>
      ))}
    </section>
  );
}

export function WorkerIdentity({
  member,
  openRun,
  en,
  run,
}: {
  member: Member;
  openRun: (run: string) => void;
  en: boolean;
  run: string;
}) {
  const { writeText } = useHost();
  const [copied, set] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => set(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const { continuedIn } = member;
  const prior = member.history.filter((r) => r !== run && r !== continuedIn);
  return (
    <div className="worker-identity">
      <strong>{member.module}</strong>
      <button
        className="outline"
        type="button"
        title={member.workerId}
        onClick={() =>
          void writeText(member.workerId).then(
            () => set(true),
            () => set(false),
          )
        }
      >
        {copied ? (en ? 'Copied' : '已复制') : 'ID · ' + member.workerId.slice(0, 8)}
      </button>
      {continuedIn && (
        <button type="button" className="outline" onClick={() => openRun(continuedIn)}>
          {en ? 'View next batch' : '查看下一批'}
          <Icon name="arrow" size={13} />
        </button>
      )}
      {prior.length > 0 && (
        <select
          autoComplete="off"
          aria-label={en ? 'Other assignments' : '其他派工记录'}
          value=""
          onChange={(event) => openRun(event.target.value)}
        >
          <option value="">
            {en ? 'Other assignments' : '其他派工记录'} ({prior.length})
          </option>
          {prior.map((id, i) => (
            <option key={id} value={id}>
              {en ? 'Assignment ' + (prior.length - i) : '派工记录 ' + (prior.length - i)} · {id.slice(0, 8)}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

export function WorkerLinks({
  team,
  state,
  en,
  open,
  compare,
}: {
  team: DevelopmentTeam;
  state: WorkerThread['state'];
  en: boolean;
  open: (id: string) => void;
  compare?: () => void;
}) {
  const members = team.members.map((member) => workerProgress(team, member, state, en));
  const count = members.filter((step) => step.state === 'completed').length;
  return (
    <section className="worker-roster" aria-label={en ? 'Assigned Workers' : '已派工的 Worker'}>
      <header>
        <strong>{team.members.length} Worker</strong>
        <small>
          {count}/{team.members.length} {en ? 'returned' : '已回报'}
        </small>
        {compare && (
          <button type="button" onClick={compare}>
            <Icon name="split" size={15} />
            {en ? 'View side by side' : '并排查看'}
          </button>
        )}
      </header>
      <div className="worker-links">
        {members.map(({ member, label, activity }) => {
          return (
            <button
              type="button"
              className="worker-link"
              key={member.workerId}
              onClick={() => open(member.workerId)}
              title={member.files.join(' · ')}
              aria-label={
                (en ? 'View Worker conversation' : '查看 Worker 会话') +
                ' · ' +
                member.module +
                ' · ' +
                member.workerId.slice(0, 8)
              }
            >
              <Icon name="chat" size={15} />
              <span>{member.module}</span>
              <code>{member.workerId.slice(0, 8)}</code>
              <small title={member.continuedIn ? label : activityStatusLabel(activity, en)}>{label}</small>
              <Icon name="arrow" size={13} />
            </button>
          );
        })}
      </div>
    </section>
  );
}
