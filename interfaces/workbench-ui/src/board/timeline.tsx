import { mainQueryTitle } from '../tool-activity-projection.js';
import { conversationName } from '../request-text.js';
import { useState } from 'react';
import { Icon } from '../ui.js';
import {
  type Activity,
  activityState,
  Badge,
  type Board,
  label,
  modeLabel,
  Pager,
  time,
  title,
  usePage,
  Wait,
} from './data.js';

import { taskName } from './progress.js';
import { Runs } from './execution.js';
const actors = ['user', 'main', 'worker', 'tool', 'approval', 'delivery', 'host'];
function group(events: Activity[], by: string) {
  const groups: Activity[][] = [];
  for (const e of events) {
    const prev = groups.at(-1);
    const head = prev?.[0];
    if (
      prev &&
      head?.run &&
      head.run === e.run &&
      (by === 'run' || (by === 'task' && head.task && e.task === head.task))
    )
      prev.push(e);
    else groups.push([e]);
  }
  return groups;
}
export function ActivityFeed({
  c,
  preview = false,
  source,
  task,
}: {
  c: Board;
  preview?: boolean;
  source?: string;
  task?: string;
}) {
  const { en } = c;
  const [advanced, expand] = useState(false);
  const [session, choose] = useState(''),
    [run, filterRun] = useState(''),
    [name, filterTask] = useState(''),
    [agent, who] = useState(''),
    [state, status] = useState(''),
    [date, day] = useState(''),
    [by, fold] = useState('none');
  const start = date ? new Date(date + 'T00:00:00') : null;
  const since = start?.getTime(),
    before = start?.setDate(start.getDate() + 1);
  const tasks = usePage(
    c,
    { action: 'tasks', ...(run && { run }), ...(session && { session }) },
    advanced && !source && !preview,
  );
  const page = usePage(c, {
    action: 'activity',
    ...(session ? { session } : {}),
    ...(source || run ? { run: source || run } : {}),
    ...(task || name ? { task: task || name } : {}),
    ...(agent ? { agent } : {}),
    ...(state ? { state } : {}),
    ...(since !== undefined && before !== undefined ? { since, before } : {}),
  });
  const events = page.data?.items;
  const options = (values: string[]) =>
    values.map((k) => (
      <option value={k} key={k}>
        {label(k, en)}
      </option>
    ));
  const row = (e: Activity) => {
    const link = e.run && e.session ? { run: e.run, session: e.session } : undefined;
    const query = e.agent === 'main' && e.kind === 'organization' ? mainQueryTitle(e.state, en) : undefined;
    const owner =
      e.mode === 'build' && e.kind === 'organization' && (e.state === 'guided' || e.state === 'repair')
        ? e.reference
        : null;
    const status = query ? 'observed' : activityState(e);
    const resume = status === 'interrupted';
    const unknown = status === 'unknown';
    const result = ['delivery', 'candidate', 'verification'].includes(e.kind);
    const destination = unknown
      ? 'recovery'
      : e.kind === 'approval' && e.state === 'pending'
        ? 'approval'
        : result
          ? 'results'
          : e.kind === 'intervention'
            ? 'intervention'
            : e.kind === 'collaboration'
              ? 'collaboration'
              : 'chat';
    const kind = resume
      ? modeLabel(e.mode, en)
      : e.kind === 'approval'
        ? en
          ? 'Approval'
          : '审批'
        : e.kind === 'conversation' && e.state === 'created'
          ? en
            ? 'Conversation created'
            : '新建会话'
          : label(e.kind, en);
    const origin = e.kind === 'verification' && link && e.reference ? { ...link, run: e.reference } : link;
    const inspect = () =>
      link
        ? c.inspect({ ...link, ...(e.task ? { task: e.task } : {}) })
        : c.open(destination, { run: '', session: e.session ?? '' });
    return (
      <li key={e.sequence} className="wb-event">
        <button type="button" onClick={inspect}>
          <span className="wb-pin">
            <Icon
              name={
                e.agent === 'user'
                  ? 'person'
                  : e.agent === 'approval'
                    ? 'bell'
                    : e.agent === 'worker'
                      ? 'graph'
                      : result
                        ? 'diff'
                        : 'pulse'
              }
              size={15}
            />
          </span>
          <span>
            <strong>
              {query ?? kind}
              {e.count > 1 ? ' × ' + e.count : ''}
            </strong>
            <small>
              {time(e.at, en)} ·{' '}
              {e.agent === 'approval'
                ? en
                  ? 'Approval'
                  : '审批'
                : e.agent === 'main' && !query && (e.mode === 'ask' || e.mode === 'plan')
                  ? 'Chat'
                  : label(e.agent, en)}
              {e.session && ' · ' + title(c, e.session)}
            </small>
          </span>
          {!(e.kind === 'conversation' && e.state === 'created') && <Badge state={status} en={en} />}
        </button>
        {!preview && (
          <div className="wb-jumps">
            {link && e.task && (
              <button type="button" onClick={inspect}>
                {en ? 'Task' : '任务'}
              </button>
            )}
            {e.session && (
              <button
                type="button"
                onClick={() =>
                  resume && c.reply && link
                    ? c.reply(link)
                    : c.open('chat', link ?? { session: e.session ?? '', run: '' })
                }
              >
                {resume ? (en ? 'Continue in chat' : '回到会话继续') : en ? 'Source chat' : '来源会话'}
              </button>
            )}
            {destination !== 'chat' && (
              <button type="button" onClick={() => c.open(destination, origin)}>
                {unknown
                  ? en
                    ? 'Check original'
                    : '核查原操作'
                  : result
                    ? en
                      ? 'Evidence'
                      : '成果证据'
                    : destination === 'approval'
                      ? en
                        ? 'Review inbox'
                        : '查看待办'
                      : en
                        ? 'Collaboration'
                        : '查看协作'}
              </button>
            )}
            {link && owner && c.worker && (
              <button type="button" onClick={() => c.worker?.({ ...link, workerId: owner })}>
                {en ? 'View Worker conversation' : '查看 Worker 会话'} · {owner.slice(0, 8)}
              </button>
            )}
            {link && e.kind === 'tool' && (
              <button type="button" onClick={() => c.inspect({ ...link, tab: 4 })}>
                {en ? 'Tool evidence' : '工具证据'}
              </button>
            )}
          </div>
        )}
      </li>
    );
  };
  return (
    <>
      {!preview && !source && (
        <div className="wb-filters">
          <select
            autoComplete="off"
            aria-label={en ? 'Session' : '会话筛选'}
            value={session}
            onChange={(e) => {
              choose(e.target.value);
              filterRun('');
              filterTask('');
            }}
          >
            <option value="">{en ? 'All chats' : '全部会话'}</option>
            {c.snapshot.items
              .filter((s) => s.state !== 'cleared')
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {conversationName(s, en)}
                </option>
              ))}
          </select>
          <select autoComplete="off" aria-label="Agent" value={agent} onChange={(e) => who(e.target.value)}>
            <option value="">{en ? 'All actors' : '所有主体'}</option>
            {options(actors)}
          </select>
          <select
            autoComplete="off"
            aria-label={en ? 'Status' : '活动状态'}
            value={state}
            onChange={(e) => status(e.target.value)}
          >
            <option value="">{en ? 'All statuses' : '所有状态'}</option>
            {options([
              'planned',
              'delegated',
              'guided',
              'repair',
              'reported',
              'summarizing',
              'queued',
              'pending',
              'running',
              'paused',
              'review',
              'completed',
              'failed',
              'blocked',
              'approved',
              'rejected',
              'applied',
              'restored',
              'committed',
              'cancelled',
            ])}
          </select>
          <select
            autoComplete="off"
            aria-label={en ? 'Group by' : '合并连续事件'}
            value={by}
            onChange={(e) => fold(e.target.value)}
          >
            <option value="none">{en ? 'Individual events' : '逐条显示'}</option>
            <option value="run">{en ? 'Group by request' : '按请求合并'}</option>
            <option value="task">{en ? 'Group by task' : '连续任务合并'}</option>
          </select>
          <details onToggle={(e) => expand(e.currentTarget.open)}>
            <summary>{en ? 'Request, task & date' : '请求、任务与时间'}</summary>
            <div className="wrap">
              <Runs
                c={c}
                run={run}
                all
                select={(value) => {
                  filterRun(value);
                  filterTask('');
                  choose('');
                }}
              />
              <select
                autoComplete="off"
                value={name}
                aria-label={en ? 'Filter tasks' : '任务筛选'}
                onChange={(e) => filterTask(e.target.value)}
              >
                <option value="">{en ? 'All tasks' : '全部任务'}</option>
                {name && !tasks.data?.items.some((t) => t.id === name) && (
                  <option value={name}>{en ? 'Selected task' : '已选任务'}</option>
                )}
                {tasks.data?.items.map((t) => (
                  <option key={t.run + '/' + t.id} value={t.id}>
                    {taskName(t.profile, en, t.stream)} · {title(c, t.session)} · {label(t.state, en)}
                    {t.updated && ' · ' + time(t.updated, en)}
                  </option>
                ))}
              </select>
              <Pager en={en} page={tasks} />
              <input
                autoComplete="off"
                type="date"
                aria-label={en ? 'Date' : '活动日期'}
                min="1970-01-01"
                value={date}
                onChange={(e) => day(e.target.value)}
              />
              <button
                type="button"
                onClick={() => {
                  choose('');
                  who('');
                  filterRun('');
                  filterTask('');
                  status('');
                  day('');
                }}
              >
                {en ? 'Reset' : '重置筛选'}
              </button>
            </div>
          </details>
        </div>
      )}
      {!events ? (
        <Wait error={page.error} en={en} />
      ) : !events.length ? (
        <div className="wb-empty">
          <Icon name="pulse" size={26} />
          <b>
            {preview
              ? en
                ? 'No recent activity'
                : '暂无最近活动'
              : en
                ? 'No activity in this window'
                : '此时间段内暂无活动'}
          </b>
          <span>
            {page.next
              ? en
                ? 'See the next page for older events.'
                : '可翻页查看更早的记录。'
              : en
                ? 'Requests, assignments and approvals will appear here.'
                : '会话、任务分配和审批变化会记录在这里。'}
          </span>
        </div>
      ) : (
        <ol className="wb-timeline">
          {group(preview ? events.slice(0, 4) : events, by).map((items) => {
            const first = items[0];
            if (!first) return null;
            return items.length === 1 ? (
              row(first)
            ) : (
              <li key={first.sequence}>
                <details>
                  <summary>
                    {first.session && title(c, first.session)} ·{' '}
                    {by === 'task' ? label('task', en) : modeLabel(first.mode, en)} · {time(first.at, en)} ·{' '}
                    {items.length} {en ? 'events' : '条活动'}
                  </summary>
                  <ol>{items.map(row)}</ol>
                </details>
              </li>
            );
          })}
        </ol>
      )}
      {!preview && <Pager page={page} en={en} />}
    </>
  );
}
