import { useEffect, useState } from 'react';
import { Icon } from '../ui.js';
import {
  attention,
  Badge,
  type Board,
  label,
  nextPage,
  Pager,
  type Task,
  time,
  title,
  usePage,
  Wait,
  type Work,
  workName,
} from './data.js';
import { type Group, groupOf, groups, nextStep, taskName, readTasks } from './progress.js';

type Batch = { items: Task[]; total: number; next: number | null };
// Group across host pages so a long completed backlog cannot hide a blocker.
// Read one bounded window at one watermark. Never join stale tasks to live decisions.
export function useTasks(c: Board, session: string, run: string, start = 0) {
  const {
    request,
    cursor,
    epoch,
    project: { id: project, trust },
    generation,
  } = c;
  const key = JSON.stringify([project, trust, generation, cursor, session, run, start]);
  const [response, put] = useState<{ key: string; data?: Batch; error?: string }>();
  useEffect(() => {
    if (!epoch) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      const data = await readTasks(
        request,
        { project, trust, generation, cursor, session, run },
        start,
        signal,
      );
      if (!signal.aborted) put({ key, data });
    }
    void read().catch(() => {
      if (!signal.aborted) put({ key, error: 'CONFLICT' });
    });
    return () => controller.abort();
  }, [key, request, epoch, cursor, session, run, start, project, trust, generation]);
  return response?.key === key ? response : undefined;
}

export function Decision({ c, w }: { c: Board; w: Work }) {
  const { en } = c;
  const r = w.result;
  const destination = nextPage(w);
  const check = destination === 'recovery';
  const go = () => {
    if ((destination === 'chat' || destination === 'approval') && c.reply) c.reply(w);
    else c.open(destination, w);
  };
  return (
    <button type="button" className="wb-row progress-choice" onClick={go}>
      <Icon name={check ? 'history' : r ? 'diff' : 'bell'} />
      <span>
        <b>{attention(w, en)}</b>
        <small>
          {title(c, w.session)} · {time(w.created, en)}
        </small>
        {r && (
          <small>
            {en
              ? `${r.files} changed files · ${r.tests} checks`
              : `修改了 ${r.files} 个文件 · ${r.tests} 项检查`}{' '}
            · {label(r.proof, en)}
          </small>
        )}
      </span>
      <span className="progress-link">
        {check
          ? en
            ? 'Check'
            : '核查'
          : r
            ? en
              ? 'Review changes'
              : '查看改动'
            : destination === 'approval'
              ? en
                ? 'Review scope'
                : '查看范围'
              : en
                ? 'Open chat'
                : '去会话'}
      </span>
      <Icon name="arrow" size={14} />
    </button>
  );
}

function TaskLine({
  c,
  t,
  items,
  agents,
  scoped,
}: {
  c: Board;
  t: Task;
  items: Task[];
  agents: boolean;
  scoped: boolean;
}) {
  const { en } = c;
  const [expanded, toggle] = useState(false);
  const group = groupOf(t);
  const worker = t.workers.findLast((w) => w.generation === t.generation);
  const request =
    scoped && c.topics?.session === t.session && items.some((item) => item.run !== t.run)
      ? c.topics.names.get(t.run)
      : undefined;
  const assignment =
    agents &&
    (worker
      ? (en ? 'Work session' : '工作会话') + ' · ' + label(worker.state, en)
      : en
        ? 'No current assignment'
        : '暂无当前分工');
  const created = c.overview?.items.find((w) => w.run === t.run && w.session === t.session)?.created;
  const meta = [
    !scoped && title(c, t.session),
    assignment,
    t.updated ? time(t.updated, en) : created && (en ? 'Started ' : '开始于 ') + time(created, en),
  ]
    .filter(Boolean)
    .join(' · ');
  const hint = nextStep(t, en, items);
  const pending = group === 'decision' || group === 'stuck';
  const details = (tab: number) => c.inspect({ session: t.session, run: t.run, task: t.id, tab });
  return (
    <li className="progress-task">
      <button type="button" className="wb-row" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
        <Icon
          name={
            agents
              ? 'person'
              : t.profile === 'reviewer'
                ? 'shield'
                : t.profile === 'developer'
                  ? 'code'
                  : 'task'
          }
        />
        <span>
          <b>{taskName(t.profile, en, t.stream)}</b>
          {request && <small className="progress-topic">{request}</small>}
          {meta && <small>{meta}</small>}
          {(pending || group === 'waiting') && <small className="progress-reason">{hint}</small>}
        </span>
        <Badge state={t.state} en={en} />
        <Icon name={expanded ? 'up' : 'down'} size={14} />
      </button>
      {expanded && (
        <div className="progress-more">
          {!pending && group !== 'waiting' && <p>{hint}</p>}
          {(!t.requires || !!t.missing) && (
            <small>
              {en ? 'Some prerequisites are not synced.' : '前置任务信息不完整，暂时无法判断是否就绪。'}
            </small>
          )}
          <div className="wrap">
            {t.state === 'waiting-review' || t.block === 'unknown' ? (
              <button type="button" className="outline" onClick={() => c.open('recovery', t)}>
                {en ? 'Check original' : '核查原操作'}
              </button>
            ) : (
              <button
                type="button"
                className="outline"
                onClick={() => (c.reply ? c.reply(t) : c.open('chat', t))}
              >
                {t.intervention === 'escalated' || t.state === 'blocked'
                  ? en
                    ? 'Add context'
                    : '补充信息'
                  : t.state === 'failed'
                    ? en
                      ? 'Review in chat'
                      : '查看失败原因'
                    : en
                      ? 'Open chat'
                      : '回到会话'}
              </button>
            )}
            <button type="button" onClick={() => details(0)}>
              {en ? 'Task details' : '任务详情'}
            </button>
            {!!t.requires?.length && (
              <button type="button" onClick={() => details(2)}>
                {en ? 'Prerequisites' : '查看前置任务'}
              </button>
            )}
            <button type="button" onClick={() => details(3)}>
              {en ? 'Assignment history' : '分工记录'}
            </button>
            {t.proofs > 0 && (
              <button type="button" onClick={() => details(4)}>
                {en ? 'View checks' : '检查结果'}
              </button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

export function Tasks({
  c,
  agents = false,
  scoped = false,
}: {
  c: Board;
  agents?: boolean;
  scoped?: boolean;
}) {
  const { en } = c;
  const [scope, pick] = useState(c.run ? 'request' : scoped && c.session ? 'current' : 'project');
  const [filter, select] = useState<Group | ''>('');
  const [query, search] = useState('');
  const [limit, more] = useState(32);
  const [showDone, toggleDone] = useState(false);
  const run = scope === 'request' ? c.run : '';
  const session = scope === 'project' ? '' : c.session;
  const key = [c.cursor, session, run].join('/');
  const [offset, move] = useState({ key, trail: [0] });
  const trail = offset.key === key ? offset.trail : [0];
  const start = trail.at(-1) ?? 0;
  const batch = useTasks(c, session, run, start);
  const data = batch?.data;
  const decisions = usePage(
    c,
    { action: 'overview', scope: 'attention', ...(session && { session }), ...(run && { run }) },
    !agents,
  );
  const queue = decisions.data;
  const selected = c.overview?.items.find((w) => w.run === run && w.session === session);
  const prompt =
    c.prompt && (!session || c.prompt.session === session) && (!run || c.prompt.run === run)
      ? c.prompt
      : undefined;
  const totals = queue?.tasks;
  const items = data?.items ?? [];
  const first = items[0];
  const commonTopic =
    first && session && c.topics?.session === session && items.every((item) => item.run === first.run)
      ? c.topics.names.get(first.run)
      : undefined;
  const needle = query.trim().toLowerCase();
  const grouped = new Map<Group, Task[]>();
  for (const t of items) {
    const group = groupOf(t);
    const topic = session && c.topics?.session === session ? c.topics.names.get(t.run) : undefined;
    if (
      needle &&
      ![
        taskName(t.profile, en, t.stream),
        topic,
        title(c, t.session),
        groups[group][+en],
        label(t.state, en),
      ].some((v) => v?.toLowerCase().includes(needle))
    )
      continue;
    const bucket = grouped.get(group) ?? [];
    bucket.push(t);
    grouped.set(group, bucket);
  }
  // A request for input and the task it belongs to need one next step.
  // Keep the task independently findable when searching or filtering.
  const linked = new Map<string, Task>();
  if (!needle && !filter && queue) {
    for (const w of queue.items) {
      if (!['execute', 'disclose', 'intervention'].includes(w.attention ?? '')) continue;
      const matches = grouped
        .get('decision')
        ?.filter(
          (t) =>
            t.session === w.session &&
            t.run === w.run &&
            (w.attention === 'intervention'
              ? t.intervention === 'escalated'
              : t.state === 'waiting-approval'),
        );
      if (matches?.length === 1 && matches[0]) linked.set(w.run, matches[0]);
    }
  }
  const bucketFor = (group: Group) =>
    group === 'decision' && linked.size
      ? grouped.get(group)?.filter((t) => linked.get(t.run) !== t)
      : grouped.get(group);
  const order = (Object.keys(groups) as Group[]).filter((g) => !filter || g === filter);
  const foldDone = !showDone && !filter && !needle && (grouped.get('done')?.length ?? 0) > 4;
  const count = order.reduce((n, g) => n + (g === 'done' && foldDone ? 0 : (bucketFor(g)?.length ?? 0)), 0);
  let left = limit;
  const partial = !!data && (start > 0 || data.next !== null);
  return (
    <section className="progress-panel">
      <div className="progress-heading">
        <div>
          <h2>{agents ? (en ? 'Who is working' : '任务分工') : en ? 'Task progress' : '任务进度'}</h2>
          <small>{selected ? workName(c, selected) : session ? title(c, session) : c.name}</small>
        </div>
        {(c.run || (scoped && c.session)) && (
          <select
            autoComplete="off"
            aria-label={en ? 'Task scope' : '任务范围'}
            value={scope}
            onChange={(event) => {
              pick(event.target.value);
              select('');
              search('');
              toggleDone(false);
              more(32);
            }}
          >
            {c.run && <option value="request">{en ? 'This request' : '本次请求'}</option>}
            {c.session && <option value="current">{en ? 'This chat' : '当前会话'}</option>}
            <option value="project">{en ? 'All chats' : '整个项目'}</option>
          </select>
        )}
      </div>
      {commonTopic && <p className="progress-goal">{commonTopic}</p>}
      {agents ? (
        <>
          <div className="progress-lead">
            <Icon name="chat" />
            <span>
              <b>{en ? 'Main conversation' : '主会话'}</b>
              <small>
                {en
                  ? 'Plans the work, assigns tasks and collects results. Work sessions implement or review the changes.'
                  : '负责规划、分配任务和汇总结果。工作会话分别执行开发和评审。'}
              </small>
            </span>
          </div>
          <div className="wrap">
            <button type="button" className="outline" onClick={() => c.open('execution', { session, run })}>
              <Icon name="graph" />
              {en ? 'Task links' : '任务关系'}
            </button>
            <button type="button" onClick={() => c.open('collaboration', { session, run: '' })}>
              <Icon name="sliders" />
              {en ? 'Advanced collaboration settings' : '高级协作设置'}
            </button>
          </div>
        </>
      ) : (
        <>
          {!!totals?.total && (
            <div className="progress-summary">
              <div className="bar">
                <span>
                  {en ? 'Completed' : '已完成'} <b>{totals.completed}</b> / {totals.total}{' '}
                  {en ? 'tasks' : '项任务'}
                </span>
                <span className="spacer" />
                {!!totals.running && (
                  <span>
                    {totals.running} {en ? 'active' : '项进行中'}
                  </span>
                )}
              </div>
              <progress
                max={totals.total}
                value={totals.completed}
                aria-label={en ? 'Completed tasks' : '已完成的任务'}
              />
            </div>
          )}
          {decisions.error && <Wait en={en} error={decisions.error} />}
          {(queue?.items.some((w) => w.attention) ||
            !!queue?.checking ||
            !!queue?.interventionCount ||
            !!prompt) && (
            <div className="progress-decisions">
              <h3>
                {queue?.pending
                  ? en
                    ? 'Your next step'
                    : '需要你决定'
                  : en
                    ? 'Continue the conversation'
                    : '继续讨论'}
              </h3>
              {prompt && (
                <button
                  type="button"
                  className="wb-row progress-choice"
                  onClick={() => (c.reply ? c.reply(prompt) : c.open('chat', prompt))}
                >
                  <Icon name={prompt.question ? 'chat' : 'task'} />
                  <span>
                    <b>{prompt.question ?? (en ? 'Review the proposed plan' : '查看规划，选择下一步')}</b>
                    <small>{title(c, prompt.session)}</small>
                  </span>
                  <span className="progress-link">
                    {prompt.question ? (en ? 'Reply' : '补充信息') : en ? 'View plan' : '查看计划'}
                  </span>
                  <Icon name="arrow" size={14} />
                </button>
              )}
              {queue?.items
                .filter((w) => w.attention)
                .map((w) => {
                  const t = linked.get(w.run);
                  return (
                    <div className="progress-decision" key={w.run}>
                      <Decision c={c} w={w} />
                      {t && (
                        <button
                          type="button"
                          className="decision-task"
                          onClick={() => c.inspect({ session: t.session, run: t.run, task: t.id })}
                        >
                          <Icon name="task" size={14} />
                          {taskName(t.profile, en, t.stream)} · {en ? 'Task details' : '任务详情'}
                          <Icon name="arrow" size={14} />
                        </button>
                      )}
                    </div>
                  );
                })}
              {!!queue?.checking && (
                <button type="button" className="wb-row progress-choice" onClick={() => c.open('recovery')}>
                  <Icon name="history" />
                  <span>
                    {en ? 'Check unconfirmed operations' : '核对尚未确认的操作'} · {queue.checking}
                  </span>
                  <Icon name="arrow" />
                </button>
              )}
              {!!queue?.interventionCount && (
                <button type="button" className="wb-row progress-choice" onClick={() => c.open('approval')}>
                  <Icon name="person" />
                  <span>
                    {en ? 'Review help scheduled for the next build' : '查看下次构建的协助安排'} ·{' '}
                    {queue.interventionCount}
                  </span>
                  <Icon name="arrow" />
                </button>
              )}
              <Pager en={en} page={decisions} />
            </div>
          )}
        </>
      )}
      {!data ? (
        <Wait en={en} error={batch?.error} />
      ) : !data.total ? (
        <div className="wb-empty">
          <Icon name="task" size={25} />
          <b>{en ? 'No development tasks yet' : '还没有开发任务'}</b>
          <span>
            {en
              ? 'Describe your goal in chat. Use Plan to discuss the steps or Build to let Main assign work and report the results.'
              : '在会话里描述需求。选择「规划」先商量步骤，选择「构建」由主会话分配开发任务并汇总结果。'}
          </span>
          <button
            type="button"
            className="outline"
            onClick={() => (c.reply && c.session ? c.reply({ session: c.session, run: '' }) : c.open('chat'))}
          >
            {en ? 'Open chat' : '进入会话'}
          </button>
        </div>
      ) : (
        <>
          <div className="progress-filter">
            <label>
              <Icon name="search" size={15} />
              <input
                type="search"
                autoComplete="off"
                aria-label={en ? 'Search tasks' : '搜索任务'}
                placeholder={en ? 'Task or conversation' : '搜索任务或会话'}
                value={query}
                maxLength={96}
                onChange={(e) => {
                  search(e.target.value);
                  more(32);
                }}
              />
            </label>
            <select
              autoComplete="off"
              aria-label={en ? 'Task status' : '任务状态'}
              value={filter}
              onChange={(e) => {
                select(e.target.value as Group | '');
                more(32);
              }}
            >
              <option value="">{en ? 'All statuses' : '所有状态'}</option>
              {(Object.keys(groups) as Group[]).map((g) => (
                <option key={g} value={g}>
                  {groups[g][+en]} · {grouped.get(g)?.length ?? 0}
                </option>
              ))}
            </select>
          </div>
          {partial && (
            <div className="bar range-nav">
              <small>
                {en ? 'Searching this range' : '当前筛选范围'} · {start + 1}–{start + items.length} /{' '}
                {data.total}
              </small>
              <Pager
                page={{
                  prev: start
                    ? () => {
                        move({ key, trail: trail.slice(0, -1) });
                        more(32);
                      }
                    : undefined,
                  next: data.next
                    ? () => {
                        move({ key, trail: [...trail, data.next ?? 0] });
                        more(32);
                      }
                    : undefined,
                }}
                en={en}
              />
            </div>
          )}
          <div className="progress-groups">
            {order.map((group) => {
              const bucket = bucketFor(group);
              if (!bucket?.length) return null;
              if (group === 'done' && foldDone)
                return (
                  <button
                    key={group}
                    className="progress-finished"
                    type="button"
                    aria-expanded={false}
                    onClick={() => toggleDone(true)}
                  >
                    <Icon name="check" size={16} />
                    {en ? 'Show completed tasks' : '查看已完成任务'} · {bucket.length}
                    <Icon name="down" size={14} />
                  </button>
                );
              if (left <= 0) return null;
              const visible = bucket.slice(0, left);
              left -= visible.length;
              return (
                <div className="progress-group" key={group} data-group={group}>
                  <h3>
                    {groups[group][+en]} <small>{bucket.length}</small>
                    {group === 'done' && !needle && !filter && bucket.length > 4 && (
                      <button
                        type="button"
                        aria-expanded="true"
                        onClick={() => {
                          toggleDone(false);
                          more(32);
                        }}
                      >
                        {en ? 'Collapse' : '收起'}
                        <Icon name="up" size={14} />
                      </button>
                    )}
                  </h3>
                  <ul>
                    {visible.map((t) => (
                      <TaskLine
                        key={t.run + '/' + t.id}
                        c={c}
                        t={t}
                        items={items}
                        agents={agents}
                        scoped={!!session}
                      />
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
          {!count && !foldDone && !linked.size && (
            <p className="wb-empty">
              {en ? 'No matching tasks' : '没有符合条件的任务'}
              <button
                type="button"
                onClick={() => {
                  select('');
                  search('');
                }}
              >
                {en ? 'Reset' : '清除筛选'}
              </button>
            </p>
          )}
          {count > limit && (
            <button type="button" className="progress-next outline" onClick={() => more(limit + 32)}>
              {en ? 'Show more tasks' : '显示更多任务'} · {count - limit}
            </button>
          )}
        </>
      )}
    </section>
  );
}
