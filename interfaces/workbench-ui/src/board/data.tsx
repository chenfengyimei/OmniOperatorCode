import type {
  ActivityPage,
  ExecutionPage,
  OverviewPage,
  TasksPage,
  WebCommand,
} from '@omnioperator/wb-contracts';
import { useEffect, useState } from 'react';
import type { Project, Request, Snapshot } from '../channel.js';
import { textModes } from '@omnioperator/workbench-client';
import type { WorkerLocation } from '../worker-routing.js';
import type { Page } from '../navigation.js';
import { conversationName } from '../request-text.js';
import { interrupted } from '../turn-recovery.js';
import { Icon, type IconName, when } from '../ui.js';
import { decisionCount, decisionText, readDecisions } from './progress.js';

type Pages = { overview: OverviewPage; activity: ActivityPage; execution: ExecutionPage; tasks: TasksPage };
type Params<T> = T extends { action: keyof Pages } ? Omit<T, 'after' | 'watermark'> : never;
type Filter = Params<WebCommand>;
export type Work = OverviewPage['items'][number];
export type Task = TasksPage['items'][number];
export type Activity = ActivityPage['items'][number];
export type Link = { run: string; session: string };
export type Focus = Link & { task?: string; tab?: number; reviewer?: boolean; workerId?: string };
export type ChatLinks = {
  session: string;
  ids: string[];
  cursor?: number;
  topics?: { session: string; names: ReadonlyMap<string, string> };
  prompt?: Link & { question?: string; plan: boolean };
};
export type Board = {
  request: Request;
  project: Project;
  generation: number;
  topics?: ChatLinks['topics'];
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
  worker?: (target: WorkerLocation) => void;
  folders: () => void;
  reply?: (target: Link) => void;
  prompt?: ChatLinks['prompt'];
};
export const sections: [Page, IconName, string, string][] = [
  ['board', 'board', '总览', 'Overview'],
  ['activity', 'pulse', '活动流', 'Activity'],
  ['tree', 'task', '任务进度', 'Tasks'],
  ['agents', 'person', '分工', 'Team roles'],
  ['execution', 'branch', '流程详情', 'Workflow details'],
  ['results', 'diff', '成果与证据', 'Results'],
];
export const destinations: [Page, IconName, string, string][] = [
  ['board', 'board', '工作台', 'Workbench'],
  ['chat', 'chat', '会话', 'Chat'],
  ['activity', 'pulse', '活动流', 'Activity'],
  ['tree', 'task', '任务进度', 'Tasks'],
  ['approval', 'bell', '待我处理', 'My inbox'],
  ['results', 'code', '代码与成果', 'Code & results'],
  ['collaboration', 'arcs', '协作', 'Collaboration'],
];
export function parent(page: Page): Page {
  return page === 'chat' || page === 'events' ? page : 'board';
}
export function usePage<T extends Filter>(
  ctx: Pick<Board, 'request' | 'epoch' | 'cursor' | 'project' | 'generation'>,
  query: T,
  enabled = true,
) {
  const {
    request,
    epoch,
    cursor,
    project: { id: project, trust },
    generation,
  } = ctx;
  const filter = JSON.stringify(query);
  const key = JSON.stringify([project, trust, generation, epoch, cursor, filter]);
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
        if (
          data.project !== project ||
          data.trust !== trust ||
          data.generation !== generation ||
          cursor !== data.cursor ||
          (data.next !== null && data.next <= after)
        )
          throw Error('CONFLICT');
        put({ id, data });
      })
      .catch((e) => {
        if (live) put({ id, error: e instanceof Error ? e.message : 'UNAVAILABLE' });
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [filter, id, request, cursor, after, epoch, enabled, project, trust, generation]);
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
export function useSessionSignals(request: Request, overview: OverviewPage | undefined, en: boolean) {
  const [queue, setQueue] = useState<{ source: OverviewPage; items: Work[] }>();
  const visible = overview?.items.filter((item) => item.attention && item.attention !== 'failed') ?? [];
  const missing = overview && overview.next !== null && visible.length < decisionCount(overview);
  useEffect(() => {
    if (!overview || !missing) return;
    const controller = new AbortController();
    void readDecisions(request, overview, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setQueue({ source: overview, items });
      })
      .catch(() => {
        /* Keep the verified first page until the next overview. */
      });
    return () => controller.abort();
  }, [request, overview, missing]);
  const signals = new Map<string, string>();
  for (const item of queue && queue.source === overview ? queue.items : visible)
    if (!signals.has(item.session)) signals.set(item.session, decisionText(item, en));
  return signals;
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
  delegated: ['已派工', 'Delegated'],
  continuing: ['继续执行', 'Continuing'],
  started: ['已启动', 'Started'],
  summarizing: ['正在总结', 'Summarizing'],
  reported: ['已回报', 'Reported'],
  guided: ['已补充要求', 'Guidance sent'],
  repair: ['已安排修正', 'Repair requested'],
  running: ['执行中', 'Running'],
  verifying: ['复验中', 'Verifying'],
  completed: ['已完成', 'Completed'],
  answered: ['已回复', 'Answered'],
  working: ['开发中', 'In progress'],
  waiting: ['仍有任务在等待', 'Tasks waiting'],
  acceptance: ['待验收', 'Ready for review'],
  needsCheck: ['待复验', 'Recheck needed'],
  checkFailed: ['检查未通过', 'Check failed'],
  incomplete: ['任务未全部完成', 'Unfinished tasks'],
  rechecked: ['复验通过', 'Recheck passed'],
  failed: ['失败', 'Failed'],
  approval: ['等待审批', 'Awaiting approval'],
  pending: ['待确认', 'Pending'],
  interrupted: ['回复中断', 'Reply interrupted'],
  review: ['结果未知', 'Unknown outcome'],
  unknown: ['待核查', 'Needs checking'],
  unconfirmed: ['结果未确认', 'Unconfirmed outcome'],
  unfinished: ['未完成', 'Unfinished'],
  paused: ['已暂停', 'Paused'],
  blocked: ['被阻塞', 'Blocked'],
  dependency: ['等待前置任务', 'Waiting for dependencies'],
  'waiting-dependency': ['等待前置任务', 'Waiting for prerequisites'],
  'waiting-approval': ['等待审批', 'Awaiting approval'],
  'waiting-review': ['结果待核查', 'Check outcome'],
  cancelled: ['已取消', 'Cancelled'],
  cancelling: ['取消中', 'Cancelling'],
  pausing: ['暂停中', 'Pausing'],
  replanning: ['重新规划', 'Replanning'],
  settled: ['已结束', 'Finished'],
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
  saved: ['已保存', 'Saved'],
  applied: ['已写回', 'Applied'],
  restored: ['已撤销', 'Restored'],
  committed: ['已提交', 'Committed'],
  ask: ['Chat', 'Chat'],
  plan: ['计划', 'Plan'],
  build: ['Super', 'Super'],
  work: ['Work', 'Work'],
  main: ['主会话', 'Main'],
  worker: ['工作会话', 'Work session'],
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
  attempt: ['任务执行', 'Task execution'],
  candidate: ['文件修改', 'Changes'],
  decision: ['决定', 'Decision'],
  organization: ['分工更新', 'Team update'],
  request: ['用户请求', 'Request'],
  conversation: ['会话', 'Session'],
  run: ['处理请求', 'Request progress'],
  recovery: ['结果核查', 'Recovery'],
  intervention: ['需要协助', 'Assistance'],
  takeover: ['接手任务', 'Takeover'],
  assist: ['辅助', 'Assistance'],
  integration: ['集成', 'Integration'],
  human: ['人工协助', 'Human assistance'],
  arbitration: ['协调分歧', 'Arbitration'],
  domain: ['领域支持', 'Domain support'],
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
  evaluating: ['评估中', 'Evaluating'],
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
  (key && Object.hasOwn(labels, key) && labels[key]?.[+en]) || (en ? 'Not synced' : '未同步');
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
  const good = [
    'completed',
    'rechecked',
    'answered',
    'passed',
    'approved',
    'applied',
    'saved',
    'committed',
    'settled',
    'resolved',
  ].includes(state ?? '');
  const bad = ['unfinished', 'checkFailed', 'failed', 'blocked', 'rejected', 'stale'].includes(state ?? '');
  const busy = ['running', 'working', 'assigned', 'verifying', 'queued', 'text'].includes(state ?? '');
  const alert = [
    'acceptance',
    'needsCheck',
    'incomplete',
    'intervention',
    'waiting',
    'review',
    'interrupted',
    'unknown',
    'unconfirmed',
    'approval',
    'pending',
    'waiting-approval',
    'waiting-review',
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
  return found ? conversationName(found, c.en) : c.en ? 'Earlier conversation' : '较早的会话';
}
export function modeLabel(mode: Work['mode'] | null, en: boolean) {
  return mode ? textModes[mode] : label(null, en);
}
export function workName(c: Board, w: Work) {
  const date = new Date(w.created).toLocaleString(c.en ? 'en' : 'zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  return [title(c, w.session), w.recheck ? (c.en ? 'Recheck' : '复验') : modeLabel(w.mode, c.en), date].join(
    ' · ',
  );
}
export const attention = decisionText;
export function nextPage(w: Work): Page {
  if (w.attention === 'inspect') return 'recovery';
  if (w.approval !== null) return 'approval';
  if (w.attention === 'intervention') return 'chat';
  if (w.result) return 'results';
  return 'chat';
}
