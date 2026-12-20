import type {
  ActivityPage,
  ExecutionPage,
  OverviewPage,
  TasksPage,
  WebCommand,
} from '@omnioperator/wb-contracts';
import { useEffect, useState } from 'react';
import type { Request, Snapshot } from '../channel.js';
import type { Page } from '../navigation.js';
import { interrupted } from '../turn-recovery.js';
import { Icon, type IconName, short, when } from '../ui.js';

type Pages = { overview: OverviewPage; activity: ActivityPage; execution: ExecutionPage; tasks: TasksPage };
type Params<T> = T extends { action: keyof Pages } ? Omit<T, 'after' | 'watermark'> : never;
type Filter = Params<WebCommand>;
export type Work = OverviewPage['items'][number];
export type Task = TasksPage['items'][number];
export type Activity = ActivityPage['items'][number];
export type Link = { run: string; session: string };
export type Focus = Link & { task?: string; tab?: number };
export type Board = {
  request: Request;
  recovery: boolean;
  epoch: number;
  cursor: number;
  snapshot: Snapshot;
  en: boolean;
  name: string;
  page: Page;
  session: string;
  run: string;
  overview: OverviewPage | undefined;
  open: (page: Page, source?: Link) => void;
  inspect: (target: Focus) => void;
  folders: () => void;
};
export const sections: [Page, IconName, string, string][] = [
  ['board', 'board', '总览', 'Overview'],
  ['activity', 'pulse', '活动流', 'Activity'],
  ['execution', 'branch', '执行图', 'Flows'],
  ['tree', 'graph', '任务树', 'Tasks'],
  ['agents', 'person', 'Agent', 'Agents'],
  ['results', 'diff', '成果与证据', 'Results'],
];
export const destinations: [Page, IconName, string, string][] = [
  ['board', 'board', '工作台', 'Workbench'],
  ['chat', 'chat', '会话', 'Chat'],
  ['activity', 'pulse', '活动流', 'Activity'],
  ['execution', 'branch', '执行中心', 'Execution'],
  ['approval', 'bell', '待我处理', 'My inbox'],
  ['results', 'code', '代码与成果', 'Code & results'],
  ['collaboration', 'arcs', '协作', 'Collaboration'],
  ['health', 'shield', '核查与环境', 'Checks & environment'],
];
export function parent(page: Page): Page {
  switch (page) {
    case 'tree':
    case 'agents':
    case 'organization':
      return 'execution';
    case 'files':
      return 'results';
    case 'intervention':
      return 'collaboration';
    case 'recovery':
      return 'health';
    case 'team':
      return 'board';
    default:
      return page;
  }
}
export function usePage<T extends Filter>(
  ctx: { request: Request; epoch: number; cursor: number },
  query: T,
  enabled = true,
) {
  const { request, epoch, cursor } = ctx;
  const filter = JSON.stringify(query);
  const key = epoch + '|' + cursor + '|' + filter;
  const [offset, set] = useState({ key, trail: [0] });
  const [response, put] = useState<{ id: string; data?: Pages[T['action']]; error?: string }>();
  const trail = offset.key === key ? offset.trail : [0];
  const after = trail.at(-1) ?? 0;
  const id = key + '|' + after;
  useEffect(() => {
    if (!enabled || !epoch) return;
    let live = true;
    const controller = new AbortController();
    void request<Pages[T['action']]>({ ...JSON.parse(filter), after, watermark: cursor }, controller.signal)
      .then((data) => {
        if (!live) return;
        if (cursor !== data.cursor || (data.next !== null && data.next <= after)) throw Error('CONFLICT');
        put({ id, data });
      })
      .catch((e) => {
        if (live) put({ id, error: e instanceof Error ? e.message : 'UNAVAILABLE' });
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [filter, id, request, cursor, after, epoch, enabled]);
  const current = enabled && response?.id === id ? response : undefined;
  const next = current?.data?.next;
  return {
    data: current?.data,
    error: current?.error,
    after,
    prev: after ? () => set({ key, trail: trail.slice(0, -1) }) : undefined,
    next: next ? () => set({ key, trail: [...trail, next] }) : undefined,
  };
}
export function Pager({
  page,
  en,
}: {
  page: { prev: (() => void) | undefined; next: (() => void) | undefined };
  en: boolean;
}) {
  if (!page.prev && !page.next) return null;
  return (
    <footer className="wb-pages">
      <button type="button" className="outline" disabled={!page.prev} onClick={page.prev}>
        {en ? 'Previous' : '上一页'}
      </button>
      <button type="button" className="outline" disabled={!page.next} onClick={page.next}>
        {en ? 'Next' : '下一页'}
        <Icon name="arrow" size={14} />
      </button>
    </footer>
  );
}
export function Wait({ error, en }: { error: string | undefined; en: boolean }) {
  return (
    <p className="wb-empty" role="status">
      {error
        ? en
          ? 'Out of sync. Refresh the current project.'
          : '未同步，请刷新当前项目。'
        : en
          ? 'Syncing…'
          : '正在同步…'}
    </p>
  );
}
const labels: Record<string, [string, string]> = {
  created: ['未开始', 'Not started'],
  planned: ['未开始', 'Planned'],
  ready: ['排队中', 'Ready'],
  queued: ['排队中', 'Queued'],
  reserved: ['已预留', 'Reserved'],
  assigned: ['已分配', 'Assigned'],
  running: ['执行中', 'Running'],
  verifying: ['复验中', 'Verifying'],
  completed: ['已完成', 'Completed'],
  failed: ['失败', 'Failed'],
  approval: ['等待审批', 'Awaiting approval'],
  pending: ['待确认', 'Pending'],
  interrupted: ['回复中断', 'Reply interrupted'],
  review: ['结果未知', 'Unknown outcome'],
  unknown: ['待核查', 'Needs checking'],
  paused: ['已暂停', 'Paused'],
  blocked: ['被阻塞', 'Blocked'],
  dependency: ['等待前置任务', 'Waiting for dependencies'],
  'waiting-dependency': ['被阻塞', 'Blocked'],
  'waiting-approval': ['等待审批', 'Awaiting approval'],
  'waiting-review': ['待复验', 'Awaiting review'],
  cancelled: ['已取消', 'Cancelled'],
  cancelling: ['取消中', 'Cancelling'],
  pausing: ['暂停中', 'Pausing'],
  replanning: ['重新规划', 'Replanning'],
  settled: ['已结算', 'Settled'],
  observed: ['已记录', 'Recorded'],
  missing: ['暂无证据', 'No evidence'],
  stale: ['证据已失效', 'Stale evidence'],
  passed: ['已通过', 'Passed'],
  approved: ['已批准', 'Approved'],
  rejected: ['已拒绝', 'Rejected'],
  expired: ['已过期', 'Expired'],
  text: ['回复中', 'Responding'],
  open: ['已打开', 'Open'],
  archived: ['已归档', 'Archived'],
  writing: ['正在写回', 'Writing'],
  applied: ['已写回', 'Applied'],
  restored: ['已撤销', 'Restored'],
  committed: ['已提交', 'Committed'],
  ask: ['提问', 'Ask'],
  plan: ['计划', 'Plan'],
  build: ['构建', 'Build'],
  main: ['Main', 'Main'],
  worker: ['Worker', 'Worker'],
  user: ['用户', 'User'],
  host: ['本机', 'Host'],
  developer: ['开发', 'Developer'],
  reviewer: ['评审', 'Reviewer'],
  tool: ['工具', 'Tool'],
  delivery: ['交付', 'Delivery'],
  collaboration: ['协作', 'Collaboration'],
  verification: ['复验', 'Verification'],
  context: ['会话上下文', 'Session context'],
  goal: ['目标', 'Goal'],
  task: ['任务', 'Task'],
  assignment: ['分配', 'Assignment'],
  attempt: ['尝试', 'Attempt'],
  candidate: ['候选', 'Candidate'],
  decision: ['决定', 'Decision'],
  organization: ['组织快照', 'Organization snapshot'],
  request: ['用户请求', 'Request'],
  conversation: ['会话', 'Session'],
  run: ['运行', 'Run'],
  recovery: ['结果核查', 'Recovery'],
  intervention: ['受控介入', 'Intervention'],
  origin: ['起点', 'Origin'],
  input: ['输入', 'Input'],
  produces: ['产出', 'Produces'],
  requires: ['前置依赖', 'Required by'],
  authorizes: ['批准执行', 'Authorizes'],
  assigns: ['分配至', 'Assigned to'],
  checks: ['检查', 'Checks'],
  decides: ['请求决定', 'Decision'],
  delivers: ['交付单', 'Delivery'],
  unsynced: ['未同步', 'Not synced'],
  disclose: ['外发审批', 'Disclosure approval'],
  execute: ['执行审批', 'Execution approval'],
  verify: ['待复验', 'Verify candidate'],
  inspect: ['核查原操作', 'Check original request'],
  resume: ['继续或取消', 'Resume or cancel'],
  apply: ['写回决定', 'Write back'],
  undo: ['撤销决定', 'Undo'],
  commit: ['本地提交', 'Local commit'],
  escalated: ['已升级', 'Escalated'],
  resolved: ['已解决', 'Resolved'],
  requested: ['已请求', 'Requested'],
  accepted: ['已接受', 'Accepted'],
};
export const label = (key: string | null | undefined, en: boolean) =>
  labels[key ?? 'unsynced']?.[en ? 1 : 0] ?? key;
// Event states are shared with tasks, delivery and verification. Only a
// model run itself can be recovered by preparing a new chat message.
export function activityState(event: Activity) {
  if ((event.kind === 'run' || event.kind === 'recovery') && interrupted(event)) return 'interrupted';
  return event.proof === 'unknown' || event.state === 'writing' || event.state === 'review'
    ? 'unknown'
    : event.state;
}
export const time = (at: number | null, en: boolean) => (at === null ? label(null, en) : when(at));
export function Badge({ state, en }: { state: string | null; en: boolean }) {
  const good = ['completed', 'passed', 'approved', 'applied', 'committed', 'settled', 'resolved'].includes(
    state ?? '',
  );
  const bad = ['failed', 'blocked', 'rejected', 'stale', 'waiting-dependency'].includes(state ?? '');
  const busy = ['running', 'assigned', 'verifying', 'queued', 'text'].includes(state ?? '');
  const alert = [
    'review',
    'interrupted',
    'unknown',
    'approval',
    'pending',
    'waiting-approval',
    'paused',
    'inspect',
    'writing',
  ].includes(state ?? '');
  return (
    <span
      className="wb-state"
      data-tone={good ? 'good' : bad ? 'bad' : busy ? 'live' : alert ? 'warn' : 'normal'}
    >
      <Icon name={good ? 'check' : busy ? 'pulse' : alert ? 'history' : 'info'} size={14} />
      {label(state, en)}
    </span>
  );
}
export function title(c: Board, session: string) {
  const found = c.snapshot.items.find((s) => s.id === session && s.state !== 'cleared');
  return found?.title ?? (c.en ? 'Conversation ' : '会话 ') + short(session);
}
export function attention(w: Work, en: boolean) {
  if (w.attention === 'failed') return en ? 'Recheck failed' : '复验失败';
  if (w.attention === 'delivery') return en ? 'Undo or commit locally' : '撤销或本地提交';
  if (w.attention === 'inspect')
    return w.mode === 'build'
      ? en
        ? 'Check build outcome'
        : '核查工程结果'
      : en
        ? 'Check original receipt'
        : '核查原回执';
  return label(w.attention, en);
}
export function nextPage(w: Work): Page {
  if (w.attention === 'inspect') return 'recovery';
  if (w.approval !== null) return 'approval';
  if (w.attention === 'intervention') return 'intervention';
  if (w.result) return 'results';
  return 'chat';
}
