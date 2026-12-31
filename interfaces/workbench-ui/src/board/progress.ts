import { engineeringMode } from '@omnioperator/workbench-client';
import type { TasksPage, OverviewPage } from '@omnioperator/wb-contracts';
import type { Request, Run } from '../channel.js';
import { referenceStart, runState } from '../turn-recovery.ts';

type Task = TasksPage['items'][number];
type Work = OverviewPage['items'][number];
type Words = [string, string];

// Pending intent checks and prearranged interventions have their own
// inbox entries, separate from decisions attached to a run.
export function decisionCount(page: OverviewPage) {
  return page.pending - page.checking - page.interventionCount;
}

// A busy project can push an older decision out of the first overview page.
// Read only the decision queue, and keep every page on the same snapshot.
export async function readDecisions(request: Request, overview: OverviewPage, signal: AbortSignal) {
  const { project, trust, generation, cursor } = overview;
  const count = decisionCount(overview);
  const items = new Map<string, Work>();
  for (let after = 0; after < count; ) {
    const page = await request<OverviewPage>(
      { action: 'overview', scope: 'attention', watermark: cursor, after },
      signal,
    );
    signal.throwIfAborted();
    const end = after + page.items.length;
    if (
      page.project !== project ||
      page.trust !== trust ||
      page.generation !== generation ||
      page.cursor !== cursor ||
      page.total !== count ||
      !page.items.length ||
      end > count ||
      page.next !== (end === count ? null : end)
    )
      throw Error('CONFLICT');
    for (const item of page.items) {
      if (!item.attention || item.attention === 'failed' || items.has(item.run)) throw Error('CONFLICT');
      items.set(item.run, item);
    }
    after = end;
  }
  return [...items.values()];
}

export async function readTasks(
  request: Request,
  {
    project,
    trust,
    generation,
    cursor,
    session,
    run,
  }: Pick<TasksPage, 'project' | 'trust' | 'generation' | 'cursor'> & { session: string; run: string },
  start: number,
  signal: AbortSignal,
) {
  const items: Task[] = [];
  const seen = new Set<string>();
  let after: number | null = start;
  let total: number | undefined;
  for (let i = 0; i < 16 && after !== null; i++) {
    const page: TasksPage = await request(
      { action: 'tasks', ...(session && { session }), ...(run && { run }), after, watermark: cursor },
      signal,
    );
    signal.throwIfAborted();
    if (
      page.project !== project ||
      page.trust !== trust ||
      page.generation !== generation ||
      !Array.isArray(page.items)
    )
      throw Error('CONFLICT');
    total ??= page.total;
    const end: number = after + page.items.length;
    if (
      !Number.isSafeInteger(total) ||
      page.cursor !== cursor ||
      page.total !== total ||
      end > total ||
      page.items.length > 32 ||
      page.next !== (end === total ? null : end) ||
      page.next === after
    )
      throw Error('CONFLICT');
    for (const t of page.items) {
      const id = t.run + '/' + t.id;
      if ((session && t.session !== session) || (run && t.run !== run) || seen.has(id))
        throw Error('CONFLICT');
      seen.add(id);
      items.push(t);
    }
    after = page.next;
  }
  return { items, total: total ?? 0, next: after };
}

// A finished worker, a passed recheck and accepted changes are different facts.
// A historical receipt alone never asks the user to write a file again.
export function resultStatus(work: Work) {
  const { attention, result } = work;
  if (attention === 'inspect' || result?.proof === 'unknown' || result?.delivery === 'review')
    return 'unknown';
  if (attention === 'failed' || result?.proof === 'failed') return 'checkFailed';
  if (attention === 'intervention') return 'intervention';
  if (attention === 'verify') return 'needsCheck';
  if (result?.proof === 'pending') return 'verifying';
  if (attention === 'apply') return 'acceptance';
  if (attention === 'undo' || attention === 'commit' || attention === 'delivery') return 'pending';
  if (result?.delivery && ['applied', 'committed', 'restored', 'writing'].includes(result.delivery))
    return result.delivery;
  if (result?.proof === 'stale') return 'stale';
  return undefined;
}

export function workStatus(
  work: Work,
  tasks = work.tasks,
  page?: Pick<OverviewPage, 'items' | 'lastResult'>,
) {
  // A recheck is a separate turn. The outcome of the original changes only
  // belongs to it when both pointers and the conversation still agree.
  if (work.recheck && page && !work.attention && (work.state === 'completed' || work.state === 'failed')) {
    const original = [...page.items, page.lastResult].find(
      (row) =>
        row && row.session === work.session && row.run === work.recheck && row.result?.job === work.run,
    );
    if (original) {
      const outcome = resultStatus(original);
      if (outcome) return outcome;
    }
  }
  const status = resultStatus(work);
  if (status) return status;
  if (work.state === 'completed') {
    if (tasks.running) return 'working';
    if (tasks.blocked || tasks.waiting) return 'waiting';
    if (!engineeringMode(work.mode)) return 'answered';
    if (work.tasks.completed < work.tasks.total) return 'incomplete';
    if (work.recheck) return 'rechecked';
  }
  return runState(work);
}

// The task projection deliberately excludes free text. Use only recognized
// categories, never a workstream key, arbitrary profile or truncated identifier.
const roles: Record<string, Words> = {
  developer: ['实现与自测', 'Implementation & checks'],
  reviewer: ['独立评审', 'Independent review'],
  planner: ['制定计划', 'Planning'],
  designer: ['界面设计', 'Interface design'],
  tester: ['测试与验证', 'Testing'],
  analyst: ['需求分析', 'Requirements analysis'],
  frontend: ['页面开发', 'Frontend development'],
  backend: ['接口开发', 'Backend development'],
  docs: ['编写文档', 'Documentation'],
  main: ['主会话', 'Main conversation'],
};
const areas: Record<string, Words> = {
  search: ['搜索功能', 'Search'],
  tests: ['回归测试', 'Regression tests'],
  api: ['接口', 'API'],
  database: ['数据库', 'Database'],
  frontend: ['前端页面', 'Frontend'],
  backend: ['后端服务', 'Backend'],
  auth: ['登录与权限', 'Authentication'],
  orders: ['订单', 'Orders'],
  checkout: ['结算', 'Checkout'],
  payments: ['支付', 'Payments'],
  inventory: ['库存', 'Inventory'],
};
export function taskName(profile: string, en: boolean, stream?: string | null) {
  const area = stream && stream !== profile && Object.hasOwn(areas, stream) && areas[stream]?.[+en];
  const role = Object.hasOwn(roles, profile) && roles[profile]?.[+en];
  return [area, role].filter(Boolean).join(' · ') || (en ? 'Project task' : '项目任务');
}
export const actions = {
  acceptance: ['待验收', 'Ready for review'],
  clarify: ['待补充信息', 'Needs input'],
  plan: ['待讨论计划', 'Discuss plan'],
  checks: ['待检查', 'Checks needed'],
  permission: ['待批准', 'Permission needed'],
  continue: ['待继续', 'Ready to resume'],
  confirm: ['待确认操作', 'Pending operations'],
} satisfies Record<string, Words>;
export type ActionGroup = keyof typeof actions;

export function actionGroup(attention: Work['attention']): ActionGroup | undefined {
  switch (attention) {
    case 'apply':
      return 'acceptance';
    case 'intervention':
      return 'clarify';
    case 'verify':
    case 'failed':
      return 'checks';
    case 'disclose':
    case 'execute':
      return 'permission';
    case 'resume':
      return 'continue';
    case 'inspect':
    case 'undo':
    case 'commit':
    case 'delivery':
      return 'confirm';
    default:
      return undefined;
  }
}

export const groups = {
  decision: ['需要确认', 'Needs attention'],
  stuck: ['遇到阻碍', 'Blocked'],
  active: ['进行中', 'In progress'],
  waiting: ['等待协作', 'Waiting on others'],
  queued: ['待开始', 'Up next'],
  done: ['已完成', 'Completed'],
  stopped: ['已取消', 'Cancelled'],
  other: ['其他进度', 'Other updates'],
} satisfies Record<string, Words>;
export type Group = keyof typeof groups;
export function groupOf(t: Pick<Task, 'state' | 'intervention'>): Group {
  if (t.state === 'completed') return 'done';
  if (t.state === 'cancelled') return 'stopped';
  if (t.intervention === 'escalated' || t.state === 'waiting-approval') return 'decision';
  if (t.state === 'waiting-dependency') return 'waiting';
  if (['waiting-review', 'blocked', 'paused', 'failed'].includes(t.state)) return 'stuck';
  if (['assigned', 'running', 'verifying', 'replanning', 'pausing', 'cancelling'].includes(t.state))
    return 'active';
  if (['created', 'planned', 'ready', 'queued', 'reserved'].includes(t.state)) return 'queued';
  return 'other';
}

export function nextStep(t: Task, en: boolean, rows: Task[]) {
  if (groupOf(t) === 'decision')
    return t.intervention === 'escalated'
      ? en
        ? 'The team needs your input. Check the request in chat.'
        : '需要你协助判断。请到会话查看情况或补充信息。'
      : en
        ? 'Waiting for permission. Check the scope in chat.'
        : '正在等许可，请在会话中核对允许的操作。';
  if (t.state === 'waiting-dependency') {
    const required = new Set(t.requires);
    const deps = rows.filter((d) => d.run === t.run && d.session === t.session && required.has(d.id));
    const open = deps.filter((d) => d.state !== 'completed');
    const steps = open.map((d) => taskName(d.profile, en, d.stream));
    if (new Set(steps).size !== steps.length)
      return en ? `Waiting on ${steps.length} prerequisite tasks` : `正在等待 ${steps.length} 项前置任务`;
    const names = steps.slice(0, 2).join(en ? ', ' : '、');
    if (names)
      return (
        (en ? 'Waiting for ' : '正在等待') + names + (open.length > 2 ? (en ? ' and others' : '等任务') : '')
      );
    return t.missing || !t.requires?.length || deps.length !== t.requires.length
      ? en
        ? 'Waiting on other tasks. Some details are unavailable.'
        : '等待其他任务，部分前置进度尚未同步。'
      : en
        ? 'Prerequisites finished. Waiting for an update.'
        : '前置任务已完成，等待调度更新。';
  }
  switch (t.state) {
    case 'failed':
      return en
        ? 'Open the original message to check what failed before trying again.'
        : '这一步没有完成，请先查看原消息，再决定如何继续。';
    case 'waiting-review':
      return en
        ? 'Outcome uncertain. Check the original action before continuing.'
        : '执行结果尚未确认，请先核查原操作，避免重复执行。';
    case 'blocked':
      return en
        ? 'No reason reported yet. Check the conversation for details.'
        : '还没收到阻塞原因。请查看原消息，必要时补充信息。';
    case 'created':
    case 'planned':
    case 'reserved':
    case 'ready':
    case 'queued':
      return en ? 'Waiting for a work session to start.' : '等待分配工作会话。';
    case 'replanning':
      return en ? 'Adjusting the plan.' : '正在调整计划。';
    case 'paused':
      return en ? 'Paused. Check the available controls in chat.' : '已暂停，请在会话中查看可用操作。';
    case 'verifying':
      return en ? 'Checking the result against the requirements.' : '正在核对结果是否符合要求。';
    case 'running':
      return t.profile === 'reviewer'
        ? en
          ? 'Reviewing the requirements and suggesting checks.'
          : '正在核对需求并提出测试建议。'
        : en
          ? 'Work is underway. Updates will appear here.'
          : '工作会话正在处理，进展会在这里更新。';
    case 'completed':
      return en
        ? 'This step is complete. See the original conversation for the result.'
        : '这一步已完成，可在原会话查看结果。';
    case 'assigned':
      if (t.mode === 'work')
        return en ? 'Ready to start in this conversation.' : '当前会话已就绪，等待开始。';
      return en ? 'Assigned to a work session.' : '已由主会话分配，等待开始。';
    case 'cancelled':
      return en ? 'This task was cancelled.' : '这项任务已取消。';
    default:
      return en ? 'See the conversation for the latest update.' : '可在会话中查看最新进展。';
  }
}

export function decisionText(w: Work, en: boolean) {
  const what: Partial<Record<NonNullable<Work['attention']>, Words>> = {
    execute: w.recheck
      ? ['允许再次测试这份修改吗？', 'Allow another check of these changes?']
      : ['允许在隔离环境中开发和测试吗？', 'Allow development and tests in isolation?'],
    disclose: ['允许把这次请求发给模型吗？', 'Send this request to the model?'],
    intervention: ['工作会话需要你补充信息', 'A work session needs your input'],
    verify: ['修改已就绪，待复验', 'Changes ready for a recheck'],
    apply: ['待验收，是否写回项目？', 'Ready for review. Apply to the project?'],
    undo: ['是否撤销这次写回？', 'Undo these changes?'],
    commit: ['是否提交到本地仓库？', 'Commit to the local repository?'],
    failed: ['检查未通过，请查看原因', 'Check failed. Review the result'],
    resume: ['已暂停，是否继续？', 'Paused. Resume this request?'],
    delivery: ['核对写回结果', 'Review the applied changes'],
    inspect: ['结果还不确定，请先核查', 'Check the outcome before continuing'],
  };
  return (w.attention && what[w.attention]?.[+en]) || (en ? 'View progress' : '查看进度');
}

// Only re-use a short first line of a build already on screen in this chat.
// Never read other conversations or use attachments, code or host commands as headings.
export function requestHeading(run: Run) {
  if (!engineeringMode(run.mode)) return;
  const line = run.input.trim().split('\n', 1)[0]?.trim();
  if (
    !line ||
    line.length > 96 ||
    !/\s|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(line) ||
    /[<>`{}\[\]\u202a-\u202e\u2066-\u2069]|[\da-f]{8}-[\da-f]{4}-|[a-f0-9]{24}|\b(?:task|worker|run)[-_.]\w+|:\/\//i.test(
      line,
    )
  )
    return;
  return line;
}

// A question is a reading shortcut for a visible reply, never an approval,
// task state or authority to resume. Never infer one from code or a partial turn.
export function questionFor(run: Run) {
  if (run.externalEvent) return;
  if ((engineeringMode(run.mode) && run.delivery !== 'conflict') || run.state !== 'completed') return;
  const lines = run.answer.trim().split('\n');
  if (lines.some((line) => /^\s*(?:```|~~~)/.test(line))) return;
  const line = lines
    .at(-1)
    ?.trim()
    .replace(/^(?:[-*+] |#+ )/, '')
    .replace(/^\*\*|\*\*$/g, '');
  if (line && line.length <= 180 && /[?？]$/.test(line) && !line.includes('`')) return line;
  return undefined;
}

function choiceText(line: string) {
  return line
    .trim()
    .replace(/^(?:[-*+] |#+ )/, '')
    .replaceAll('**', '')
    .trim();
}

// When the answer ends with a plain set of options followed by a question,
// render those lines once, as buttons. Preserve all other prose and the source
// answer for copying. Interleaved tradeoffs must remain in their original order.
export function choiceIntro(answer: string, options: string[]) {
  if (!options.length) return answer;
  const lines = answer.trimEnd().split('\n');
  const question = lines.pop();
  if (!question) return answer;
  for (const option of options.toReversed()) {
    while (lines.length && !lines.at(-1)?.trim()) lines.pop();
    if (choiceText(lines.pop() ?? '') !== option) return answer;
  }
  return [lines.join('\n').trimEnd(), question].filter(Boolean).join('\n\n');
}

// Only explicitly labelled alternatives are choices. A numbered task list is
// never a list of decisions. The selected text stays in an editable draft.
export function planChoices(run: Run) {
  if (!questionFor(run)) return [];
  const choices: string[] = [];
  const seen = new Set<string>();
  for (const line of run.answer.trim().split('\n').slice(0, -1)) {
    const plain = choiceText(line);
    const match = /^(?:方案|选项|option|plan)\s*([A-D一二三四1-4])\s*[.、:：)）-]\s*(.+)$/i.exec(plain);
    if (!match?.[1]) {
      if (/^(?:方案|选项|option|plan)\s*[a-z0-9一二三四五六七八九十]\s*[.、:：)）-]/i.test(plain)) return [];
      continue;
    }
    const key = match[1].toUpperCase();
    if (
      seen.has(key) ||
      plain.length > 96 ||
      /[`<>\[\]{}\u202a-\u202e\u2066-\u2069]|[a-f0-9]{32}/i.test(plain)
    )
      return [];
    seen.add(key);
    choices.push(plain);
  }
  return choices.length >= 2 && choices.length <= 4 ? choices : [];
}

function withoutReference(input: string) {
  const split = referenceStart(input);
  return (split < 0 ? input : input.slice(0, split)).trim();
}

export function isPlanReply(run: Run, previous?: Run) {
  if (run.externalEvent) return false;
  if (run.state !== 'completed' || !run.answer.trim()) return false;
  if (run.mode === 'plan') return true;
  if (run.mode !== 'ask' || !previous || previous.session !== run.session) return false;
  const input = withoutReference(run.input);
  return planChoices(previous).some((c) => input === '我选择' + c || input === 'I choose ' + c);
}
export function planDraft(run: Run, build: boolean, en: boolean, previous?: Run) {
  if (!isPlanReply(run, previous)) return;
  const goal = withoutReference(run.input);
  // A reply selected in the preceding turn can otherwise lose the original
  // requirement when the plan is copied into a standalone build request.
  const original =
    previous &&
    previous.session === run.session &&
    planChoices(previous).some((choice) => goal === '我选择' + choice || goal === 'I choose ' + choice)
      ? withoutReference(previous.input)
      : '';
  const action = build
    ? en
      ? 'Implement the agreed plan within the authorized scope. Run the checks and summarize the changes.'
      : '请按这份计划在授权范围内实施，运行检查并说明改动。'
    : en
      ? 'Revise the plan for this goal. My changes are'
      : '请调整这份计划。我的补充要求是';
  const text = [original, goal, (en ? 'Proposed plan' : '计划内容') + '\n' + run.answer.trim(), action]
    .filter(Boolean)
    .join('\n\n');
  // Don't silently truncate a choice, drop the acceptance criteria or reattach source.
  if (Array.from(text).length > 32768) return;
  return text;
}
