import type { DevelopmentTeam, WorkerThread } from '@omnioperator/wb-contracts';
import { pairOperations } from '@omnioperator/workbench-client';
import type { Timeline } from './channel.js';
import { assignmentText } from './request-text.ts';

export type Tool = WorkerThread['calls'][number]['name'];
export type Events = Timeline['events'];
type Step = WorkerThread['calls'][number];
type StepSource = Pick<WorkerThread, 'project' | 'trust' | 'generation' | 'session' | 'run' | 'cursor'>;
type Lane = WorkerThread['developer'];
export type Trace = {
  source: StepSource;
  developer: Lane;
  reviewer: Lane | null;
  hasTools: boolean;
  calls: Step[];
  operations: WorkerThread['operations'];
  files: string[];
};
export const toolCatalog = {
  read: ['page', '读取文件', 'Read file', '读取', 'read'],
  edit: ['pencil', '编辑文件', 'Edit file', '编辑', 'edit'],
  test: ['code', '运行测试', 'Run tests', '测试', 'test'],
  skill: ['bolt', '使用技能', 'Use skill', '技能', 'skill'],
  symbols: ['search', '查找符号', 'Find symbols', '符号查询', 'symbol search'],
  mcp_query: ['globe', '查询 MCP', 'Query MCP', 'MCP 查询', 'MCP query'],
  other: ['box', '调用工具', 'Tool call', '其他调用', 'other call'],
} as const satisfies Record<Tool, [string, string, string, string, string]>;

function modelTool(kind: string): Tool | undefined {
  if (!kind.startsWith('model.')) return;
  const name = kind.slice(6);
  if (name === 'definition') return 'symbols';
  return Object.hasOwn(toolCatalog, name) ? (name as Tool) : undefined;
}

const queries = {
  'main.external-sources': [
    '查询信息源',
    'Listed sources',
    '查看渠道和订阅关系。',
    'Reviewed channels and subscriptions.',
  ],
  'main.external-events': [
    '查询外部事件',
    'Listed events',
    '核对消息和投递状态。',
    'Checked message delivery.',
  ],
  'main.external-assigned': [
    '委托 Worker 配置信息源',
    'Assigned source setup to a Worker',
    'Worker 正在按本次委托准备渠道配置。',
    'The Worker received this source configuration request.',
  ],
  'main.external-delegate': [
    '收到 Worker 的创建回执',
    'Received the Worker’s creation receipt',
    '已保存信息源。接收状态和订阅关系可在外部委托事件中查看。',
    'The source was saved. Check credentials, activation and subscriptions in External events.',
  ],
  'main.external-failed': [
    '未取得信息源创建回执',
    'No source creation receipt',
    '可在外部委托事件中核对已有来源。',
    'Check the existing sources in External events.',
  ],
  'main.external-manage': [
    '管理外部委托',
    'Managed event sources',
    '变更来源或订阅。',
    'Updated a source or subscription.',
  ],
  'main.supers': [
    '查询 Super 会话',
    'Listed Super conversations',
    '本项目的主会话及其最近状态。',
    'Latest request status by Main conversation in this project.',
  ],
  'main.requests': [
    '查看 Super 调度记录',
    'Looked up Super assignments',
    '核对来源会话的请求、状态与派工。',
    'Request states and assignments in the selected conversation.',
  ],
  'main.sessions': [
    '查询 Worker 会话',
    'Listed Worker sessions',
    '本项目的 Worker 和最近派工。',
    'Workers and latest assignments in this project.',
  ],
  'main.records': [
    '查看 Worker 派工记录',
    'Looked up Worker records',
    '按 Worker 核对派工、近期工具回执和保存状态。',
    'Assignments, recent tool receipts and delivery status for the selected Worker.',
  ],
  'main.activity': [
    '查看 Worker 工具调用记录',
    'Looked up Worker tool calls',
    '按执行顺序查看这次派工的工具和回执。共享检查单独列出。',
    'Tools and receipts in execution order for this assignment. Shared checks are listed separately.',
  ],
  'main.attention': [
    '查看需要处理的事项',
    'Checked pending decisions and issues',
    '区分 Main 可处理的问题和需要你决定的事项。',
    'Separate issues Main can investigate from decisions that need you.',
  ],
  'main.checks': [
    '核对命令和测试结果',
    'Checked command and test results',
    '按本次派工查找退出码及后续通过记录，单独标明共享检查。',
    'Exit codes and later matching checks for this assignment. Shared checks are separate.',
  ],
} as const;
export function mainQuery(kind: string): kind is keyof typeof queries {
  return Object.hasOwn(queries, kind);
}
export function mainQueryTitle(kind: string, en: boolean) {
  return mainQuery(kind) ? queries[kind][en ? 1 : 0] : undefined;
}
export function toolEvent(kind: string) {
  return mainQuery(kind) || !!modelTool(kind) || kind === 'terminal.attached' || kind === 'tool.observed';
}
export function counts(steps: { name: Tool; test?: 'passed' | 'failed' | null }[], en: boolean) {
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
    if (!en) return toolCatalog[name][3] + ' ' + count + ' 次';
    const label = toolCatalog[name][4];
    const plural = name === 'mcp_query' ? 'MCP queries' : label + (name === 'symbols' ? 'es' : 's');
    return count + ' ' + (count === 1 ? label : plural);
  }).join(' · ');
}

export type ActivityRow = {
  key: string;
  icon: string;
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

export function mainRows(trace: Trace | undefined, events: Events, en: boolean, team?: DevelopmentTeam) {
  const rows: ActivityRow[] = [];
  const plan = events.findLast((e) => e.kind === 'model.plan');
  const reporting = events.findLast((e) => e.kind === 'main.reporting');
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
        if (member.continuedIn || (result && result.state !== 'running')) {
          const receivedReport = result?.state === 'completed';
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
                : member.continuedIn
                  ? en
                    ? 'Continued in next batch · '
                    : '已转入下一批 · '
                  : en
                    ? 'No proposal · '
                    : '未取得修改建议 · ') + label,
            detail: result?.summary ?? '',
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
    if (mainQuery(event.kind)) {
      const copy = queries[event.kind];
      const assignment = event.kind === 'main.external-assigned';
      if (assignment) sent++;
      if (event.kind === 'main.external-delegate') received++;
      rows.push({
        key: 'query-' + event.sequence,
        icon: assignment ? 'person' : event.kind === 'main.external-delegate' ? 'chat' : 'search',
        at: event.at,
        title: copy[en ? 1 : 0] + (assignment && event.subject ? ' · ' + event.subject.slice(0, 8) : ''),
        detail: copy[en ? 3 : 2],
      });
      continue;
    }
    const repair = event.kind === 'main.repair';
    if (!repair && event.kind !== 'main.guided') continue;
    const member = team?.members.find((m) => m.workerId === event.subject);
    rows.push({
      key: 'steer-' + event.sequence,
      icon: 'guide',
      at: event.at,
      reviewer: false,
      ...(member && { workerId: member.workerId }),
      title:
        (repair
          ? en
            ? 'Main asked the Worker to investigate a failed check'
            : 'Main 已安排原 Worker 排查失败原因'
          : en
            ? 'Main updated the Worker’s instructions'
            : 'Main 已向 Worker 补充要求') +
        (member ? ' · ' + member.module + ' · ' + member.workerId.slice(0, 8) : ''),
      detail: repair
        ? en
          ? 'The Worker was directed to inspect its module before checking again.'
          : '原 Worker 将先检查负责的模块，修正后再验证。'
        : (member?.files.join(' · ') ??
          (en ? 'Sent at the next development step.' : '已在下一次开发请求中加入补充要求。')),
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
      const order = (r: ActivityRow) =>
        r.key === 'reporting' ? Infinity : (r.at ?? trace?.developer.report?.at ?? Number.MAX_SAFE_INTEGER);
      return order(a) - order(b);
    }),
    info: stats.join(' · ') || (en ? 'Main coordination' : 'Main 调度'),
  };
}

// WB07 is a bounded notification window. WB12 owns call positions and
// receipts. A sequence past the read cursor can announce a tool, but cannot
// supply an ordinal, file or module identity until the next transcript read.
export function executionRows(
  trace: Trace | undefined,
  events: Events,
  en: boolean,
  live: boolean,
  team?: DevelopmentTeam,
  member?: DevelopmentTeam['members'][number],
) {
  const rows: ActivityRow[] = [];
  const scoped = team && team.members.length > 1 && member;
  const pending: ActivityRow[] = [];
  let through = trace?.source.cursor ?? 0;
  for (const e of events) {
    if (trace && ((e.run && e.run !== trace.source.run) || (e.session && e.session !== trace.source.session)))
      continue;
    const name = modelTool(e.kind);
    if (name && !scoped && (live || !trace) && e.sequence > through) {
      through = e.sequence;
      pending.push({
        key: 'pending-' + e.sequence,
        icon: toolCatalog[name][0],
        title: toolCatalog[name][en ? 2 : 1],
        recorded: name,
        at: e.at,
        detail: live
          ? en
            ? 'Waiting for the tool record…'
            : '正在同步调用详情…'
          : en
            ? 'Request recorded. No confirmed result available.'
            : '已记录调用请求，执行结果未确认。',
      });
    }
    if (e.kind === 'model.dispatch')
      rows.push({
        key: 'work-' + e.sequence,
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
  const included = saved.flatMap((call, i) => {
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
  const ops = trace?.operations ?? [];
  const pairs = scoped && pairOperations(saved, ops);
  const operations: Operation[] = scoped
    ? pairs
      ? included.flatMap(({ i }) => {
          const ordinal = pairs.get(i);
          const operation = ordinal === undefined ? undefined : ops[ordinal];
          return operation ? [operation] : [];
        })
      : []
    : ops;
  for (const { i, call } of included) {
    const name = call.name;
    const terminal = name === 'other' && !!call.shell;
    rows.push({
      key: 'call-' + i,
      icon: terminal ? 'code' : toolCatalog[name][0],
      title: terminal ? (en ? 'Run terminal command' : '运行终端命令') : toolCatalog[name][en ? 2 : 1],
      call,
      ordinal: i + 1,
      at: call.at,
    });
  }
  if (!calls.length)
    for (const [ordinal, { name, test }] of operations.entries())
      rows.push({
        key: 'operation-' + ordinal,
        icon: toolCatalog[name][0],
        title: toolCatalog[name][en ? 2 : 1],
        recorded: name,
        at: null,
        detail: counts([{ name, test }], en),
      });
  for (const row of pending) rows.push(row);
  const confirmed = counts(operations, en);
  const terminals = calls.filter((call) => call.shell).length;
  const requested =
    (en ? 'Requested · ' : '已请求 · ') +
    counts(
      calls.filter((call) => !call.shell),
      en,
    );
  const summary = confirmed || (calls.length > terminals ? requested : '');
  const shellSummary = terminals
    ? en
      ? terminals + (terminals === 1 ? ' terminal request' : ' terminal requests')
      : '终端请求 ' + terminals + ' 次'
    : '';
  const files = trace?.files.filter((file) => !scoped || scoped.files.includes(file));
  const outcome = live
    ? undefined
    : confirmed
      ? files?.length
        ? (en ? 'Changed · ' : '变更文件 · ') + files.join(en ? ', ' : '、')
        : (en ? 'Confirmed · ' : '已确认执行 · ') + confirmed
      : calls.length || pending.length
        ? en
          ? 'Requests only. Execution results are unavailable.'
          : '仅记录了调用请求，未收到可确认的执行结果。'
        : undefined;
  const info = [summary, shellSummary].filter(Boolean).join(' · ') || (en ? 'Work' : '直接执行');
  return { rows, info, outcome };
}
