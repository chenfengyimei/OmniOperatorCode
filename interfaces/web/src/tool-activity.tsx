import type { DevelopmentTeam, WorkerThread } from '@omnioperator/wb-contracts';
import { useEffect, useId, useState } from 'react';
import type { Request, Run, Timeline, Tools } from './channel.js';
import { assignmentText } from './request-text.js';
import { useTeam, type workerProgress } from './team-activity.js';
import { type Step, type StepSource, ToolDetail } from './tool-detail.js';
import { Icon, type IconName } from './ui.js';

type Tool = WorkerThread['calls'][number]['name'];
type Events = Timeline['events'];
type Lane = WorkerThread['developer'];
type Trace = {
  source: StepSource;
  developer: Lane;
  reviewer: Lane | null;
  hasTools: boolean;
  calls: Step[];
  operations: WorkerThread['operations'];
  files: string[];
};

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

const tools = {
  read: ['page', '读取文件', 'Read file', '读取', 'read'],
  edit: ['pencil', '编辑文件', 'Edit file', '编辑', 'edit'],
  test: ['code', '运行测试', 'Run tests', '测试', 'test'],
  skill: ['bolt', '使用技能', 'Use skill', '技能', 'skill'],
  symbols: ['search', '查找符号', 'Find symbols', '符号查询', 'symbol search'],
  mcp_query: ['globe', '查询 MCP', 'Query MCP', 'MCP 查询', 'MCP query'],
  other: ['box', '调用工具', 'Tool call', '其他调用', 'other call'],
} as const satisfies Record<Tool, [IconName, string, string, string, string]>;

function modelTool(kind: string): Tool | undefined {
  if (!kind.startsWith('model.')) return;
  const name = kind.slice(6);
  if (name === 'definition') return 'symbols';
  return Object.hasOwn(tools, name) ? (name as Tool) : undefined;
}

export function toolEvent(kind: string) {
  return !!modelTool(kind) || kind === 'terminal.attached' || kind === 'tool.observed';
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
  const key = JSON.stringify([project, trust, generation, session, id, mode]);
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
    { project, generation, trust, run: id, session, cursor: through },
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

function counts(steps: { name: Tool; test?: 'passed' | 'failed' | null }[], en: boolean) {
  const totals = new Map<Tool, number>();
  for (const { name } of steps) totals.set(name, (totals.get(name) ?? 0) + 1);
  return Array.from(totals, ([name, count]) => {
    const result = name === 'test' && steps.findLast((s) => s.name === name)?.test;
    if (result) {
      const runs = count === 1 ? '' : en ? count + ' tests · ' : '测试 ' + count + ' 次 · ';
      const last = count > 1 ? (en ? 'Final ' : '最后一次') : '';
      return (
        runs +
        last +
        (result === 'passed' ? (en ? 'Tests passed' : '测试通过') : en ? 'Tests failed' : '测试未通过')
      );
    }
    if (!en) return tools[name][3] + ' ' + count + ' 次';
    const label = tools[name][4];
    const plural = name === 'mcp_query' ? 'MCP queries' : label + (name === 'symbols' ? 'es' : 's');
    return count + ' ' + (count === 1 ? label : plural);
  }).join(' · ');
}

type Row = {
  key: string;
  icon: IconName;
  title: string;
  at: number | null;
  detail?: string;
  reviewer?: boolean;
  workerId?: string;
  call?: Step;
  ordinal?: number;
  recorded?: Tool;
};

type Operation = WorkerThread['operations'][number];

/**
 * Pair the saved model calls with the execution receipts they produced.
 *
 * A Worker transcript also contains coordination requests such as `delegate`
 * and `coordinate`. Those are model calls with the public `other` kind, but
 * they never create an execution receipt. A simple index comparison therefore
 * shifts every later Bash or test receipt and makes a completed Worker look
 * unconfirmed. Use a bounded sequence alignment instead. Matching calls with
 * a file anchor gets a small preference so an unscoped coordination request
 * cannot consume the receipt for a later module-owned Bash call.
 */
function pairOperations(calls: Step[], operations: Operation[]) {
  const width = operations.length + 1;
  const score = new Int32Array((calls.length + 1) * width);
  const choice = new Uint8Array(score.length);
  const at = (row: number, column: number) => row * width + column;
  const value = (index: number) => score[index] ?? 0;

  for (let row = 1; row <= calls.length; row++) {
    for (let column = 1; column <= operations.length; column++) {
      const index = at(row, column);
      let best = value(at(row - 1, column));
      let selected = 1; // skip a model call with no execution receipt
      const skipOperation = value(at(row, column - 1));
      if (skipOperation > best) {
        best = skipOperation;
        selected = 2; // tolerate a receipt with no retained model call
      }
      const call = calls[row - 1];
      const operation = operations[column - 1];
      if (!call || !operation) continue;
      if (call.name === operation.name) {
        // The large base keeps the number of matched receipts primary. The
        // small preference only breaks ties between an unscoped `other`
        // request and a file-owned Bash call.
        const preference = call.file ? 2 : call.name === 'other' ? 0 : 1;
        const matched = value(at(row - 1, column - 1)) + 100 + preference;
        if (matched >= best) {
          best = matched;
          selected = 3;
        }
      }
      score[index] = best;
      choice[index] = selected;
    }
  }

  const pairs = new Map<number, number>();
  let row = calls.length;
  let column = operations.length;
  while (row > 0 && column > 0) {
    const selected = choice[at(row, column)];
    if (selected === 3) {
      pairs.set(row - 1, column - 1);
      row--;
      column--;
    } else if (selected === 2) column--;
    else row--;
  }
  return pairs;
}

function mainRows(trace: Trace | undefined, events: Events, en: boolean, team?: DevelopmentTeam) {
  const rows: Row[] = [];
  const plan = events.find((e) => e.kind === 'model.plan');
  const reporting = events.find((e) => e.kind === 'main.reporting');
  if (plan)
    rows.push({
      key: 'plan',
      icon: 'task',
      title: en ? 'Main prepared a plan' : 'Main 制定任务计划',
      at: plan.at,
      detail: en
        ? 'The assignments below show the work that was actually delegated.'
        : '下方按实际派工记录列出任务和接收人。',
    });
  let sent = 0,
    received = 0;
  for (const reviewer of [false, true]) {
    const lane = reviewer ? trace?.reviewer : trace?.developer;
    const name = reviewer ? (en ? 'Reviewer' : '评审 Worker') : en ? 'Developer' : '开发 Worker';
    const key = reviewer ? 'reviewer' : 'developer';
    const assignment = lane?.assignment;
    if (!reviewer && assignment && team && team.members.length > 1) {
      for (const member of team.members) {
        const { workerId, module, files } = member;
        const label = module + ' · ' + workerId.slice(0, 8);
        const result = team.steps.find((s) => s.role === 'worker' && s.workerId === workerId);
        sent++;
        rows.push({
          key: workerId + '-sent',
          icon: 'branch',
          at: result?.started ?? assignment.at,
          reviewer,
          workerId,
          title: (en ? 'Assigned to Worker · ' : '已派发给 Worker · ') + label,
          detail: files.join(' · ') + '\n' + assignmentText(assignment.objective, en),
        });
        if (result && result.state !== 'running') {
          const receivedReport = result.state === 'completed';
          if (receivedReport) received++;
          rows.push({
            key: workerId + '-reply',
            icon: 'chat',
            at: null,
            reviewer,
            workerId,
            title:
              (receivedReport
                ? en
                  ? 'Received proposal · '
                  : '已收到修改建议 · '
                : en
                  ? 'No proposal · '
                  : '未取得修改建议 · ') + label,
            detail: result.summary,
          });
        }
      }
      continue;
    }
    if (assignment) {
      sent++;
      rows.push({
        key: key + '-sent',
        icon: 'branch',
        at: assignment.at,
        reviewer,
        title: en ? 'Assigned to ' + name : '已派发给' + name,
        detail: assignmentText(assignment.objective, en),
      });
    }
    const report = lane?.report;
    if (report) {
      received++;
      rows.push({
        key: key + '-reply',
        icon: 'chat',
        at: report.at,
        reviewer,
        title: en ? 'Received ' + name + ' reply' : '已收到' + name + ' 的回复',
        detail: en ? 'Main received the report for this assignment.' : 'Main 已收到本次派工的回复。',
      });
    }
  }
  for (const event of events) {
    if (event.kind !== 'main.guided') continue;
    const member = team?.members.find((m) => m.workerId === event.subject);
    rows.push({
      key: 'steer-' + event.sequence,
      icon: 'guide',
      at: event.at,
      reviewer: false,
      ...(member && { workerId: member.workerId }),
      title:
        (en ? 'Main updated the Worker’s instructions' : 'Main 已向 Worker 补充要求') +
        (member ? ' · ' + member.workerId.slice(0, 8) : ''),
      detail:
        member?.files.join(' · ') ??
        (en ? 'Sent at the next development step.' : '已在下一次开发请求中加入补充要求。'),
    });
  }
  if (!sent && trace?.hasTools && !trace.developer.report)
    rows.push({
      key: 'archive',
      icon: 'person',
      at: null,
      reviewer: false,
      title: en ? 'Developer conversation' : '开发 Worker 会话',
      detail: en ? 'The original assignment was not saved.' : '这次没有留存 Main 派工原文。',
    });
  if (reporting)
    rows.push({
      key: 'reporting',
      icon: 'chat',
      at: reporting.at,
      title: en ? 'Main started summarizing' : 'Main 开始汇总结果',
      detail: en
        ? 'Main uses the request, Worker report and verified changes to prepare the reply.'
        : 'Main 根据本轮需求、Worker 回复和已核实的改动整理答复。',
    });
  const stats = [];
  if (sent) stats.push(en ? sent + ' assigned' : '派发 ' + sent + ' 项任务');
  if (received)
    stats.push(en ? (received === 1 ? '1 reply' : received + ' replies') : '收到 ' + received + ' 份回复');
  return {
    rows: rows.sort((a, b) => {
      // Module returns lack a public clock. Keep them after assignment and
      // before Main's summary without fabricating a timestamp.
      const order = (r: Row) =>
        r.key === 'reporting' ? Infinity : (r.at ?? trace?.developer.report?.at ?? Number.MAX_SAFE_INTEGER);
      return order(a) - order(b);
    }),
    info: stats.join(' · ') || (en ? 'Main coordination' : 'Main 调度'),
  };
}

function executionRows(
  trace: Trace | undefined,
  events: Events,
  en: boolean,
  live: boolean,
  team?: DevelopmentTeam,
  member?: DevelopmentTeam['members'][number],
) {
  const rows: Row[] = [];
  const partial: Step[] = [];
  for (const e of events) {
    const name = modelTool(e.kind);
    if (name) partial.push({ name, at: e.at, file: null });
    if (e.kind === 'model.dispatch')
      rows.push({
        key: 'work',
        icon: 'task',
        at: e.at,
        title: en ? 'Work started' : 'Work 开始执行',
        detail: en ? 'This conversation runs the task directly.' : '由当前会话直接执行本轮任务。',
      });
    if (e.kind === 'terminal.attached')
      rows.push({
        key: 'terminal-' + e.sequence,
        icon: 'code',
        at: e.at,
        title: en ? 'Terminal connected' : '已连接终端',
        detail: en ? 'Read-only terminal session' : '只读终端会话',
      });
  }
  const saved = trace?.calls ?? [];
  const scoped = team && team.members.length > 1 && member;
  const all = [...saved, ...partial.slice(saved.length)];
  const included = all.flatMap((call, i) => {
    // A shared integration command without a unique file owner cannot be attributed to a module.
    if (
      scoped &&
      (!call.file ||
        !scoped.files.includes(call.file) ||
        team?.members.some((m) => m.workerId !== scoped.workerId && m.files.includes(call.file ?? '')))
    )
      return [];
    return [{ i, call }];
  });
  const calls = included.map(({ call }) => call);
  // Receipts have no file field. Only attribute a receipt when the whole
  // sequence agrees with the saved calls. Coordination requests are retained
  // in the transcript but do not produce receipts, so align the two bounded
  // sequences instead of comparing their lengths.
  const ops = trace?.operations ?? [];
  const pairs = pairOperations(saved, ops);
  const executable = saved.every(
    (call, i) =>
      !(
        call.name === 'read' ||
        call.name === 'edit' ||
        call.name === 'test' ||
        (call.name === 'other' && !!call.file)
      ) || pairs.has(i),
  );
  const paired = pairs.size === ops.length && executable;
  const operations: Operation[] = scoped
    ? paired
      ? included.flatMap(({ i }) => {
          const ordinal = pairs.get(i);
          const operation = ordinal === undefined ? undefined : ops[ordinal];
          return operation ? [operation] : [];
        })
      : []
    : ops;
  for (const { i, call } of included) {
    const name = call.name;
    const bash = name === 'other' && !!call.file;
    rows.push({
      key: 'call-' + i,
      icon: bash ? 'code' : tools[name][0],
      title: bash ? (en ? 'Run Bash command' : '运行 Bash 命令') : tools[name][en ? 2 : 1],
      call,
      ordinal: i + 1,
      at: call.at,
    });
  }
  if (!calls.length)
    for (const [ordinal, { name, test }] of operations.entries())
      rows.push({
        key: 'operation-' + ordinal,
        icon: tools[name][0],
        title: tools[name][en ? 2 : 1],
        recorded: name,
        at: null,
        detail: counts([{ name, test }], en),
      });
  const confirmed = counts(operations, en);
  const requested = (en ? 'Requested · ' : '已请求 · ') + counts(calls, en);
  const files = trace?.files.filter((file) => !scoped || scoped.files.includes(file));
  const outcome = live
    ? undefined
    : confirmed
      ? files?.length
        ? (en ? 'Changed · ' : '变更文件 · ') + files.join(en ? ', ' : '、')
        : (en ? 'Confirmed · ' : '已确认执行 · ') + confirmed
      : calls.length
        ? en
          ? 'Requests only. Execution results are unavailable.'
          : '仅记录了调用请求，未收到可确认的执行结果。'
        : undefined;
  return { rows, info: confirmed || (calls.length ? requested : en ? 'Work' : '直接执行'), outcome };
}

function ActivityItem({
  row,
  trace,
  request,
  live,
  en,
  openWorker,
}: {
  row: Row;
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
        <Icon name={icon} size={15} />
        <span className="tool-action">
          {title}
          {call?.file && name !== 'other' && <bdi>{call.file}</bdi>}
        </span>
        {assignment && <span className="tool-objective">{row.detail?.split('\n', 1)[0]}</span>}
        {name && name !== 'other' && <code>{name}</code>}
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
