import type { DevelopmentTeam, WorkerThread } from '@omnioperator/wb-contracts';
import { useEffect, useId, useState } from 'react';
import type { Request, Run, Tools, Timeline } from './channel.js';
import { useTeam, type workerProgress } from './team-activity.js';
import { type StepSource, ToolDetail } from './tool-detail.js';
import { Icon, type IconName } from './ui.js';
import { executionRows, mainRows, type ActivityRow, type Trace } from './tool-activity-projection.js';
export { mainQuery, toolEvent } from './tool-activity-projection.js';

type Events = Timeline['events'];

export async function readWorker(
  request: Request,
  source: StepSource,
  signal: AbortSignal,
  includeTools = true,
) {
  const { session, run, project, trust, generation, cursor } = source;
  const load = async (offset: number) => {
    signal.throwIfAborted();
    const data = await request<WorkerThread>(
      { action: 'workerThread', session, run, ...(offset && { offset }) },
      signal,
    );
    if (
      data.project !== project ||
      data.trust !== trust ||
      data.generation !== generation ||
      data.session !== session ||
      data.run !== run ||
      data.cursor < cursor ||
      (data.page?.offset ?? 0) !== offset
    )
      throw Error('CONFLICT');
    return data;
  };
  const head = await load(0);
  if (!includeTools || !head.page) return head;
  // A live Worker may append while we read. Stop at the first response's
  // boundary and let the next event refresh the rest, never chase a moving tail.
  const { page, ...result } = head;
  const total = Math.max(page.calls, page.operations);
  let offset = Math.max(result.calls.length, result.operations.length);
  while (offset < total) {
    if (!offset) throw Error('CONFLICT');
    const part = await load(offset);
    if (
      !part.page ||
      part.mode !== head.mode ||
      part.cursor < head.cursor ||
      part.page.calls < page.calls ||
      part.page.operations < page.operations
    )
      throw Error('CONFLICT');
    const size = Math.max(part.calls.length, part.operations.length);
    if (!size) throw Error('CONFLICT');
    result.calls.push(...part.calls.slice(0, page.calls - result.calls.length));
    result.operations.push(...part.operations.slice(0, page.operations - result.operations.length));
    offset += size;
  }
  if (result.calls.length !== page.calls || result.operations.length !== page.operations)
    throw Error('CONFLICT');
  return result;
}

// Main owns coordination. Work and the selected developer own the actual
// tool stream. Do not even retain file, call or result lists in Main state.
export function workerTrace(thread: WorkerThread, main = false): Trace {
  const { project, trust, generation, session, run, cursor, developer, reviewer, calls, operations, files } =
    thread;
  return {
    source: { project, trust, generation, session, run, cursor },
    developer,
    reviewer,
    hasTools: !!(calls.length || operations.length),
    calls: main ? [] : calls,
    operations: main ? [] : operations,
    files: main ? [] : files,
  };
}

// Only follow the current turn. Historical rows load once. Reading the
// transcript must never open a Worker session or advance the execution.
export function useTurnTrace(
  { request, project: { id: project, trust }, generation, teams }: Tools,
  run: Run,
  events: Events,
  enabled: boolean,
) {
  const { session, id, mode, state } = run;
  const [saved, set] = useState<{ key: string; trace: Trace }>();
  const key = JSON.stringify([project, trust, generation, session, id, mode, state]);
  const cursor =
    events.findLast(
      (e) => e.kind.startsWith('model.') || e.kind === 'run.running' || e.kind === 'main.reporting',
    )?.sequence ?? 0;
  const active = state === 'running';
  // The final thread revision is authoritative even when only part of the
  // event window is available after a reconnect.
  const through = active ? cursor : 0;
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    void readWorker(
      request,
      { project, generation, trust, run: id, session, cursor: through },
      signal,
      mode === 'work',
    )
      .then((data) => {
        if (signal.aborted) return;
        if (data.mode !== mode) throw Error('CONFLICT');
        set({ key, trace: workerTrace(data, mode === 'build') });
      })
      .catch((error) => {
        if (signal.aborted) return;
        if (!active || error?.message === 'DENIED' || error?.message === 'CONFLICT') set(undefined);
      });
    return () => controller.abort();
  }, [enabled, key, request, project, generation, trust, session, id, mode, active, through]);
  const group = useTeam(
    request,
    { project, generation, trust, run: id, session, cursor: through, turnState: state },
    enabled && !!teams,
    mode === 'build',
  );
  return { ...group, trace: enabled && saved?.key === key ? saved.trace : undefined };
}

function duration(start: number, end: number, en: boolean) {
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  if (!seconds) return en ? '<1s' : '不到 1 秒';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return (
    (h ? h + (en ? 'h ' : ' 小时 ') : '') +
    (h || m ? m + (en ? 'm ' : ' 分 ') : '') +
    (seconds % 60) +
    (en ? 's' : ' 秒')
  );
}

function Elapsed({ start, en }: { start: number; en: boolean }) {
  const [now, set] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => set(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <span className="tool-elapsed">{duration(start, now, en)}</span>;
}

function ActivityItem({
  row,
  trace,
  request,
  live,
  en,
  openWorker,
}: {
  row: ActivityRow;
  trace: Trace | undefined;
  request: Request | undefined;
  live: boolean;
  en: boolean;
  openWorker: ((reviewer: boolean, workerId?: string) => void) | undefined;
}) {
  const [open, toggle] = useState(false);
  const id = useId();
  const { title, icon, call, at, ordinal, reviewer } = row;
  const name = call?.name ?? row.recorded;
  const ref = ordinal && trace?.calls[ordinal - 1];
  const assignment = reviewer !== undefined && row.key.endsWith('-sent');
  return (
    <li className="tool-activity-row">
      <button
        type="button"
        className="tool-step"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => toggle(!open)}
      >
        <Icon name={icon as IconName} size={15} />
        <span className="tool-action">
          {title}
          {call?.file && name !== 'other' && <bdi>{call.file}</bdi>}
        </span>
        {assignment && <span className="tool-objective">{row.detail?.split('\n', 1)[0]}</span>}
        {name && name !== 'other' && <code>{name}</code>}
        {call?.shell && <code>{call.shell === 'powershell' ? 'PowerShell' : 'Bash'}</code>}
        {at !== null && <time>{new Date(at).toLocaleTimeString([], { hour12: false })}</time>}
        <Icon name={open ? 'down' : 'arrow'} size={13} />
      </button>
      <div className="tool-detail" id={id} hidden={!open}>
        {open &&
          (call && ordinal ? (
            <ToolDetail
              request={request}
              source={ref ? trace?.source : undefined}
              call={call}
              ordinal={ordinal}
              live={live}
              en={en}
            />
          ) : (
            <>
              {row.detail && <p>{row.detail}</p>}
              {reviewer !== undefined && openWorker && (
                <button
                  type="button"
                  className="tool-jump"
                  onClick={() => openWorker(reviewer, row.workerId)}
                >
                  {reviewer
                    ? en
                      ? 'Open reviewer'
                      : '打开评审会话'
                    : en
                      ? 'Open developer'
                      : '打开开发会话'}
                  <Icon name="arrow" size={13} />
                </button>
              )}
            </>
          ))}
      </div>
    </li>
  );
}

export function ToolActivity({
  trace,
  events = [],
  state,
  delivery,
  en,
  actor,
  team,
  progress,
  request,
  openWorker,
}: {
  trace: Trace | undefined;
  events?: Events;
  state: Run['state'];
  delivery?: Run['delivery'];
  en: boolean;
  actor: 'main' | 'work' | 'developer';
  team?: DevelopmentTeam;
  progress?: ReturnType<typeof workerProgress>;
  request: Request | undefined;
  openWorker?: (reviewer: boolean, workerId?: string) => void;
}) {
  const uid = useId();
  const live = progress ? progress.state === 'running' : state === 'running' || delivery === 'working';
  const [choice, toggle] = useState<{ live: boolean; open: boolean }>();
  const open = choice?.live === live ? choice.open : live;
  const main = actor === 'main';
  const group = main
    ? mainRows(trace, events, en, team)
    : executionRows(trace, events, en, live, team, progress?.member);
  const { rows } = group;
  const [visible, reveal] = useState(100);
  const hidden = Math.max(0, rows.length - visible);
  const earlier = Math.min(100, hidden);
  if (!rows.length && (!live || actor === 'developer')) return null;
  const running = events.find((e) => e.kind === 'run.running')?.at;
  const finished = events.findLast((e) => /^run\.(completed|failed|review|cancelled)$/.test(e.kind))?.at;
  const start = progress
    ? progress.task?.started
    : (running ?? (main ? undefined : trace?.developer.assignment?.at));
  const end = running ? finished : main || progress ? undefined : trace?.developer.report?.at;
  const incomplete = state !== 'completed' || (delivery && !['saved', 'undone'].includes(delivery));
  const result =
    state === 'review' || delivery === 'uncertain'
      ? en
        ? 'Unconfirmed outcome'
        : '结果未确认'
      : state === 'cancelled'
        ? en
          ? 'Cancelled'
          : '已取消'
        : incomplete
          ? en
            ? 'Stopped'
            : '已停止'
          : en
            ? 'Completed'
            : '已完成';
  const time = start && end && end >= start ? (en ? ' in ' : '，用时 ') + duration(start, end, en) : '';
  const latest = rows.at(-1);
  const current =
    state === 'completed' && delivery === 'working'
      ? en
        ? 'Saving changes'
        : '正在检查并保存'
      : !main && !progress && trace?.developer.report
        ? en
          ? 'Report sent'
          : '已提交执行报告'
        : latest
          ? latest.title + (latest.call?.file ? ' · ' + latest.call.file : '')
          : main
            ? en
              ? 'Main is coordinating'
              : 'Main 正在调度'
            : en
              ? 'Work started'
              : 'Work 开始执行';
  const summary = progress
    ? progress.label
    : live
      ? en
        ? 'Working'
        : '执行中'
      : state === 'review' && main
        ? (en ? 'Coordination record' : '调度记录') + time
        : result + time;
  if (!rows.length)
    return (
      <div className="tool-activity" data-live={live} data-role={actor} role="status">
        <span className="status" data-state="running">
          {current}
        </span>
      </div>
    );
  return (
    <div className="tool-activity" data-live={live} data-role={actor}>
      <button
        type="button"
        className="tool-disclosure"
        aria-expanded={open}
        aria-controls={uid}
        onClick={() => toggle({ live, open: !open })}
      >
        <Icon name={live ? 'pulse' : main ? 'branch' : 'history'} size={15} />
        <span className={live ? 'status' : undefined} data-state={live ? 'running' : undefined}>
          {summary}
        </span>
        {live && start !== undefined && <Elapsed start={start} en={en} />}
        <span className="tool-brief" aria-live={live ? 'polite' : 'off'}>
          {live ? current : group.info}
        </span>
        <Icon name={open ? 'down' : 'arrow'} size={14} />
      </button>
      <div id={uid} hidden={!open}>
        {open && (
          <>
            {hidden > 0 && (
              <button type="button" className="tool-disclosure" onClick={() => reveal(visible + earlier)}>
                <Icon name="up" size={14} />
                {en ? 'Show ' + earlier + ' earlier steps' : '显示更早的 ' + earlier + ' 条记录'}
              </button>
            )}
            <ol aria-label={main ? (en ? 'Main coordination' : 'Main 调度') : en ? 'Tool calls' : '工具调用'}>
              {rows.slice(hidden).map((row) => (
                <ActivityItem
                  key={row.key}
                  row={row}
                  trace={trace}
                  request={request}
                  openWorker={openWorker}
                  live={live}
                  en={en}
                />
              ))}
            </ol>
            {'outcome' in group && typeof group.outcome === 'string' && (
              <p className="tool-outcome">
                <Icon name={trace?.operations.length && !incomplete ? 'check' : 'info'} size={15} />
                {group.outcome}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
