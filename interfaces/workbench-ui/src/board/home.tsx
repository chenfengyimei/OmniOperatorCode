import type { OverviewPage } from '@omnioperator/wb-contracts';
import { useEffect, useState } from 'react';
import type { Access, Channel, Project } from '../channel.js';
import { roleName } from '@omnioperator/workbench-client';
import type { Page } from '../navigation.js';
import { projectLabel, WorkingFolder } from '../projects.js';
import { interrupted, runState } from '../turn-recovery.js';
import { Icon, type IconName } from '../ui.js';
import {
  activityState,
  attention,
  Badge,
  type Board,
  label,
  modeLabel,
  Pager,
  time,
  title,
  usePage,
  Wait,
  type Work,
} from './data.js';
import { resultStatus, taskName, workStatus } from './progress.js';
import { Decision } from './tasks.js';
import { ActivityFeed } from './timeline.js';

export function ChatStatus({ c, main }: { c: Board; main: boolean }) {
  const { en, session } = c;
  const { data } = usePage(c, { action: 'overview', session });
  const visible = c.run ? data?.items.find((item) => item.run === c.run) : data?.items[0];
  const older = usePage(c, { action: 'overview', session, run: c.run }, !!c.run && !!data && !visible);
  const work = visible ?? older.data?.items[0];
  const result = data?.lastResult;
  const tasks = data?.tasks;
  // The latest reply can be complete even though earlier work in the same chat is still open.
  const observed = work && workStatus(work, tasks, data);
  const outcome = main && observed === 'queued' ? 'working' : observed;
  const proof =
    work?.result?.proof ??
    (work?.recheck && result?.run === work.recheck && result.result?.job === work.run
      ? result.result.proof
      : undefined);
  const status =
    outcome === 'applied'
      ? 'saved'
      : outcome === 'verifying'
        ? 'working'
        : outcome === 'unknown'
          ? 'unconfirmed'
          : outcome === 'checkFailed' && proof !== 'failed'
            ? 'unfinished'
            : outcome;
  return (
    <>
      {status && <Badge state={status} en={en} />}
      {work && tasks && tasks.total > 0 && (
        <button
          type="button"
          className="wb-chat-action chat-tasks"
          onClick={() => c.open('tree', work)}
          title={
            en
              ? `${tasks.completed} of ${tasks.total} tasks complete`
              : `已完成 ${tasks.completed} / ${tasks.total} 项任务`
          }
        >
          <Icon name="task" size={14} />
          {en ? 'Tasks' : '任务'} {tasks.total}
        </button>
      )}
      {result && (
        <button type="button" className="wb-chat-action" onClick={() => c.open('results', result)}>
          {en ? 'Latest result' : '最近成果'}
        </button>
      )}
    </>
  );
}
function RunLine({ c, w }: { c: Board; w: Work }) {
  const { en } = c;
  return (
    <button type="button" className="wb-row" onClick={() => c.inspect(w)}>
      <span>
        <b>{title(c, w.session)}</b>
        <small>
          {modeLabel(w.mode, en)} · {w.current ? taskName(w.current.profile, en) : roleName(w.mode, en)} ·{' '}
          {time(w.updated, en)}
        </small>
      </span>
      <Badge state={workStatus(w, undefined, c.overview)} en={en} />
      <Icon name="arrow" size={15} />
    </button>
  );
}
export function ResultLine({ c, w }: { c: Board; w: Work }) {
  const { en } = c;
  const r = w.result;
  if (!r) return null;
  return (
    <button type="button" className="wb-row" onClick={() => c.open('results', w)}>
      <Icon name="diff" />
      <span>
        <b>{title(c, w.session)}</b>
        <small>
          {time(w.created, en)} · {r.files} {en ? 'files' : '个文件'} · {r.tests} {en ? 'tests' : '项测试'}
        </small>
      </span>
      <Badge state={resultStatus(w) ?? r.delivery ?? r.proof} en={en} />
      <Icon name="arrow" size={15} />
    </button>
  );
}
function Metric({
  icon,
  name,
  detail,
  go,
}: {
  icon: IconName;
  name: string;
  detail: string;
  go: () => void;
}) {
  return (
    <button type="button" onClick={go}>
      <span className="wb-icon">
        <Icon name={icon} size={20} />
      </span>
      <span>
        <small>{name}</small>
        <strong>{detail}</strong>
      </span>
      <Icon name="arrow" size={15} />
    </button>
  );
}
export function Overview({ c }: { c: Board }) {
  const { overview: d, en, snapshot: s, open } = c;
  const more = usePage(c, { action: 'overview' }, !!d && d.total > 16);
  const pending = usePage(c, { action: 'overview', scope: 'attention' }, !!d?.pending);
  if (!d) return <Wait en={en} error={undefined} />;
  const activeRun = (row: Work) => row.tasks.running > 0 || row.state === 'running' || row.state === 'queued';
  const current = d.items.find(activeRun);
  const w = current ?? d.items[0];
  const assignments = d.items.filter((row) => row.workers || row.tasks.total);
  const live = assignments.filter((row) => activeRun(row) || row.attention || row.tasks.blocked);
  const highlights = (live.length ? live : assignments).slice(0, 4);
  const t = d.tasks;
  const session = w?.session ?? s.items.find((x) => x.state === 'open')?.id;
  const start = () => open('chat', { session: session ?? '', run: w && interrupted(w) ? w.run : '' });
  const active = !!d.pending;
  const last = d.items.find(
    (x) =>
      x.state === 'completed' &&
      ['completed', 'answered', 'applied', 'committed'].includes(workStatus(x, undefined, d)),
  );
  const runs = d.total > 16 ? more.data : d;
  return (
    <div className="wb-home" data-testid="workbench-overview">
      <section className="wb-hero">
        <div>
          <div className="wrap wb-kicker">
            <Icon name="target" size={17} />
            {current ? (en ? 'In progress' : '正在进行') : w ? (en ? 'Latest request' : '最近请求') : c.name}{' '}
            {w && <Badge state={workStatus(w, undefined, c.overview)} en={en} />}
          </div>
          <h1>{session ? title(c, session) : en ? 'What would you like to build?' : '今天想完成什么？'}</h1>
          {w ? (
            <p>
              {modeLabel(w.mode, en)} · {w.current ? taskName(w.current.profile, en) : roleName(w.mode, en)}
              {' · '}
              {w.attention
                ? attention(w, en)
                : w.block && w.state !== 'completed'
                  ? label(w.block, en)
                  : time(w.updated, en)}
            </p>
          ) : (
            <p>
              {session
                ? en
                  ? 'Continue the conversation or start a new goal.'
                  : '继续上次会话，或新建会话开始另一个目标。'
                : en
                  ? 'Delegate to Main in Super, edit directly in Work, or discuss ideas in Chat.'
                  : 'Super 由主会话安排开发，Work 直接修改代码，Chat 用来讨论方案。'}
            </p>
          )}
          <div className="wrap wb-cta">
            <button type="button" className="primary" onClick={() => (active ? open('approval') : start())}>
              <Icon name={active ? 'bell' : 'chat'} />
              {active
                ? en
                  ? 'Review pending items'
                  : '查看待处理事项'
                : session
                  ? en
                    ? 'Continue chat'
                    : '继续会话'
                  : en
                    ? 'Start a conversation'
                    : '开始会话'}
              <Icon name="arrow" size={15} />
            </button>
            <WorkingFolder name={c.name} en={en} show={c.folders} />
          </div>
          {last && last !== w && (
            <button type="button" className="wb-last" onClick={() => c.inspect(last)}>
              <Icon name="check" size={15} />
              {en ? 'Last completed' : '最近完成'} · {title(c, last.session)}
            </button>
          )}
        </div>
        {!!t.total && (
          <aside className="wb-completion">
            <div className="bar">
              <b>{en ? 'Project progress' : '项目进度'}</b>
              <strong>{Math.floor((100 * t.completed) / t.total)}%</strong>
            </div>
            <progress aria-label={en ? 'Completed tasks' : '已完成任务'} max={t.total} value={t.completed} />
            <small>
              {en ? 'Completed' : '已完成'} {t.completed} / {t.total}
            </small>
          </aside>
        )}
      </section>
      {active && (
        <section className="wb-respond" aria-label={en ? 'Needs your attention' : '需要你介入'}>
          <header>
            <Icon name="bell" />
            <b>
              {en ? 'Needs your attention' : '需要你介入'} · {d.pending}
            </b>
            <span className="spacer" />
            <button type="button" onClick={() => open('approval')}>
              {en ? 'Open inbox' : '前往处理'}
              <Icon name="arrow" size={14} />
            </button>
          </header>
          {pending.data?.items.slice(0, 3).map((item) => (
            <Decision c={c} key={item.run} w={item} />
          ))}
          {!!d.checking && (
            <button type="button" className="wb-row" onClick={() => open('recovery')}>
              {en ? 'Check original requests' : '核查原操作'} · {d.checking}
            </button>
          )}
          {d.interventions.slice(0, 2).map((id) => (
            <button
              type="button"
              key={id}
              className="wb-row"
              onClick={() => open('intervention', { session: id, run: '' })}
            >
              {en ? 'Adjust assignment' : '调整协助安排'} · {title(c, id)}
            </button>
          ))}
        </section>
      )}
      <section className="wb-metrics">
        <Metric
          icon="pulse"
          name={en ? 'Workflow' : '流程状态'}
          detail={
            d.running
              ? d.running + (en ? ' active' : ' 个进行中')
              : t.running
                ? en
                  ? 'In progress'
                  : '执行中'
                : t.waiting || t.blocked || active
                  ? en
                    ? 'Waiting'
                    : '等待中'
                  : en
                    ? 'Idle'
                    : '空闲'
          }
          go={() => open('execution')}
        />
        <Metric
          icon="task"
          name={en ? 'Running tasks' : '执行中任务'}
          detail={t.total ? String(t.running) : en ? 'No tasks' : '暂无任务'}
          go={() => open('tree')}
        />
        <Metric
          icon="bell"
          name={en ? 'My inbox' : '待我处理'}
          detail={d.pending ? d.pending + (en ? ' pending' : ' 项待处理') : en ? 'All clear' : '暂无待办'}
          go={() => open('approval')}
        />
        {!!t.total && (
          <div className="wb-progress">
            <span>
              {en ? 'Blocked or waiting' : '受阻或等待协作'} <b>{t.blocked}</b>
            </span>
            <span>
              {en ? 'Awaiting checks' : '等待确认或核查'} <b>{t.waiting}</b>
            </span>
            <span>
              {en ? 'Assignments' : '分配记录'} <b>{d.workers}</b>
            </span>
          </div>
        )}
      </section>
      {w && highlights.length > 0 && (
        <section className="wb-card wb-assignments">
          <header className="wrap">
            <h2>{en ? 'Assignments' : '调度与分工'}</h2>

            <span className="spacer" />
            <button type="button" onClick={() => open('agents')}>
              {en ? 'All roles' : '全部分工'}
              <Icon name="arrow" size={14} />
            </button>
          </header>
          {highlights.map((row) => (
            <div className="wb-assignment" key={row.run}>
              <button
                type="button"
                className="wb-row"
                onClick={() =>
                  c.inspect({
                    session: row.session,
                    run: row.run,
                    ...(row.current && { task: row.current.task }),
                  })
                }
              >
                <span>
                  <b>
                    {title(c, row.session)} ·{' '}
                    {row.current ? taskName(row.current.profile, en) : roleName(row.mode, en)}
                  </b>
                  <small>
                    {row.attention
                      ? attention(row, en)
                      : row.block
                        ? label(row.block, en)
                        : modeLabel(row.mode, en)}
                    {row.tasks.total > 0 && (
                      <>
                        {' '}
                        · {en ? 'Completed' : '已完成'} {row.tasks.completed} / {row.tasks.total}
                      </>
                    )}
                    {row.workers > 0 && (
                      <>
                        {' '}
                        · {row.workers} {en ? 'assignments' : '次派工'}
                      </>
                    )}
                  </small>
                </span>
                <Badge state={workStatus(row, undefined, d)} en={en} />
              </button>
              {c.worker && row.mode === 'build' && !!row.workers && (
                <button
                  type="button"
                  className="outline worker-link"
                  onClick={() =>
                    c.worker?.(
                      { session: row.session, run: row.recheck ?? row.run },
                      row.recheck ? 'developer' : row.current?.profile,
                    )
                  }
                >
                  <Icon name="chat" size={15} />
                  {en ? 'View Worker conversation' : '查看 Worker 会话'}
                </button>
              )}
            </div>
          ))}
          <footer>
            <button type="button" onClick={() => open('execution', w)}>
              <Icon name="branch" />
              {en ? 'Trace workflow' : '查看流程'}
            </button>
            <button type="button" className="outline" onClick={() => open('chat', w)}>
              <Icon name="chat" />
              {en ? 'Open source chat' : '回到会话补充要求'}
            </button>
          </footer>
        </section>
      )}
      <section className="wb-grid">
        <div className="wb-card">
          <header>
            <h2>{en ? 'Recent activity' : '最近活动'}</h2>
            <button type="button" onClick={() => open('activity')}>
              {en ? 'View all' : '查看全部'}
              <Icon name="arrow" size={14} />
            </button>
          </header>
          <ActivityFeed c={c} preview />
          {!!d.total && (
            <>
              <h3>{en ? 'Recent requests' : '最近请求'}</h3>
              {runs?.items.slice(0, 3).map((row) => (
                <RunLine key={row.run} c={c} w={row} />
              ))}
              {(runs?.items.length ?? 0) > 3 && (
                <details>
                  <summary>{en ? 'More requests' : '更多请求'}</summary>
                  {runs?.items.slice(3).map((row) => (
                    <RunLine key={row.run} c={c} w={row} />
                  ))}
                </details>
              )}
              <Pager page={more} en={en} />
            </>
          )}
        </div>
        <div className="wb-card">
          <header>
            <h2>{en ? 'Results & evidence' : '成果与证据'}</h2>
            <button type="button" onClick={() => open('results')}>
              {en ? 'Open' : '查看成果'}
              <Icon name="arrow" size={14} />
            </button>
          </header>
          {d.lastResult ? (
            <ResultLine c={c} w={d.lastResult} />
          ) : (
            <p className="wb-blank">
              {en
                ? 'Candidate changes and test reports will appear here.'
                : '构建产生的文件差异和测试证据会显示在这里。'}
            </p>
          )}
          <h3>{en ? 'Project tools' : '项目工具'}</h3>
          <button type="button" className="wb-row" onClick={() => open('files')}>
            <Icon name="folder" />
            <span>
              <b>{en ? 'Browse source' : '浏览项目源码'}</b>
              <small>
                {s.index
                  ? en
                    ? 'Index available'
                    : '已建立文件索引'
                  : en
                    ? 'Scan the current folder'
                    : '扫描当前工作目录'}
              </small>
            </span>
            <Icon name="arrow" size={15} />
          </button>
          <button type="button" className="wb-row" onClick={() => open('intervention')}>
            <Icon name="branch" />
            <span>
              <b>{en ? 'Adjust assignments' : '动态介入'}</b>
              <small>{en ? 'Coordinate the next Super task' : '调整下一次 Super 任务的协助安排'}</small>
            </span>
            <Icon name="arrow" size={15} />
          </button>
        </div>
      </section>
      <InterruptedTurns c={c} />
    </div>
  );
}
export function Decisions({ c }: { c: Board }) {
  const { en, open } = c;
  const queue = usePage(c, { action: 'overview', scope: 'attention' });
  const orders = usePage(
    c,
    { action: 'overview', scope: 'interventions' },
    (queue.data?.interventionCount ?? 0) > 32,
  );
  const d = queue.data;
  if (!d) return <Wait error={queue.error} en={en} />;
  const others = d.items.filter((w) => w.approval === null || w.attention === 'inspect' || w.run !== c.run);
  return (
    <div className="wb-card wb-decisions">
      <header>
        <h2>
          {en ? 'My inbox' : '待我处理'} · {d.pending}
        </h2>
        <span className="spacer" />
        <button type="button" onClick={() => open('board')}>
          {en ? 'Back to overview' : '返回工作台'}
        </button>
      </header>
      {d.pending === 0 && (
        <p className="wb-clear">
          <Icon name="check" size={16} />
          {en ? 'No pending decisions.' : '当前没有需要你处理的操作。'}
        </p>
      )}
      {!!d.checking && (
        <button type="button" className="wb-row" onClick={() => open('recovery')}>
          <Icon name="history" />
          {en ? 'Check original requests' : '核查原操作'} · {d.checking}
        </button>
      )}
      {(orders.data?.interventions ?? d.interventions).map((session) => (
        <button
          type="button"
          className="wb-row"
          key={session}
          onClick={() => open('intervention', { session, run: '' })}
        >
          {en ? 'Help for the next Super request' : '下次 Super 任务的协助安排'} · {title(c, session)}{' '}
          <Icon name="arrow" />
        </button>
      ))}
      <Pager page={orders} en={en} />
      {others.map((w) => (
        <Decision key={w.run} c={c} w={w} />
      ))}
      <Pager page={queue} en={en} />
      {!!c.snapshot.pending && (
        <p className="muted">
          {en
            ? 'Review the full scope below before deciding.'
            : '请核对下方审批的发送内容与执行范围后再决定。'}
        </p>
      )}
    </div>
  );
}
export function Team({ c, channel, access }: { c: Board; channel: Channel; access: Access }) {
  const { en, epoch } = c;
  type Card = { overview: OverviewPage; events: import('@omnioperator/wb-contracts').ActivityPage['items'] };
  const [cards, show] = useState(new Map<Project, Card | null>());
  const [choice, select] = useState('');
  useEffect(() => {
    let live = true,
      timer: number;
    async function read() {
      const projects = access.projects.filter((p) => !choice || p.id === choice);
      const results = new Map<Project, Card | null>();
      async function next() {
        while (live && projects.length) {
          const project = projects.shift();
          if (!project) return;
          try {
            const bound = await channel.bind(project);
            if (!live) return;
            const card = await bound.request<OverviewPage>({ action: 'overview', after: 0, watermark: 0 });
            if (
              card.project !== project.id ||
              card.trust !== project.trust ||
              card.generation !== bound.generation
            )
              throw Error('CONFLICT');
            const events = await bound.request<import('@omnioperator/wb-contracts').ActivityPage>({
              action: 'activity',
              after: 0,
              watermark: card.cursor,
            });
            if (
              events.cursor !== card.cursor ||
              events.project !== card.project ||
              events.generation !== card.generation ||
              events.trust !== card.trust
            )
              throw Error('CONFLICT');
            results.set(project, { overview: card, events: events.items.slice(0, 3) });
          } catch {
            results.set(project, null);
          }
        }
      }
      await Promise.all([next(), next()]);
      if (live) {
        show(results);
        timer = window.setTimeout(() => void read(), 6000);
      }
    }
    if (epoch) void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [channel, access, epoch, choice]);
  return (
    <>
      <header className="wrap">
        <h2>{en ? 'Team observation' : '团队观察'}</h2>
        <select
          autoComplete="off"
          aria-label={en ? 'Filter projects' : '筛选项目'}
          value={choice}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">{en ? 'Authorized projects' : '已授权项目'}</option>
          {access.projects.map((p) => (
            <option key={p.id} value={p.id}>
              {projectLabel(p, access.projects, en)}
            </option>
          ))}
        </select>
        <span className="spacer" />
        <button type="button" className="outline" onClick={c.folders}>
          {en ? 'Switch project' : '切换项目'}
        </button>
      </header>
      <p className="muted">
        {en
          ? 'Read only. Switch to the source project to take action.'
          : '仅观察本页已授权的项目。处理任务前请切换到来源项目。'}
      </p>
      <div className="wb-grid">
        {access.projects
          .filter((p) => !choice || choice === p.id)
          .map((p) => {
            const row = cards.get(p);
            const d = row?.overview;
            return (
              <section className="wb-card" key={p.id}>
                <header>
                  <Icon name="folder" />
                  <h2>{projectLabel(p, access.projects, en)}</h2>
                </header>
                {d ? (
                  <>
                    <p>
                      {en ? 'Active runs' : '进行中'} {d.running} · {en ? 'Assignments' : '分工记录'}{' '}
                      {d.workers} · {en ? 'Tasks' : '任务'} {d.tasks.completed}/{d.tasks.total} ·{' '}
                      {en ? 'Blocked or waiting' : '受阻或等待协作'} {d.tasks.blocked}
                    </p>
                    {d.items.slice(0, 4).map((w) => (
                      <div key={w.run} className="wb-row">
                        <span>
                          {w.current ? taskName(w.current.profile, en) : roleName(w.mode, en)} ·{' '}
                          {modeLabel(w.mode, en)}
                          {w.block && ' · ' + label(w.block, en)}
                        </span>
                        <Badge state={workStatus(w, undefined, d)} en={en} />
                      </div>
                    ))}
                  </>
                ) : (
                  <Wait error={row === null ? 'UNAVAILABLE' : undefined} en={en} />
                )}
                {!!row?.events.length && (
                  <>
                    <h3>{en ? 'Recent activity' : '最近活动'}</h3>
                    {row.events.map((e) => (
                      <p key={e.sequence}>
                        {time(e.at, en)} ·{' '}
                        {activityState(e) === 'interrupted' ? modeLabel(e.mode, en) : label(e.kind, en)} ·{' '}
                        {label(activityState(e), en)}
                      </p>
                    ))}
                  </>
                )}
              </section>
            );
          })}
      </div>
    </>
  );
}
export function Subnav({ c }: { c: Board }) {
  const { page, en } = c;
  const group: [Page, string, string][] =
    page === 'recovery'
      ? [
          ['board', '返回工作台', 'Workbench'],
          ['recovery', '核查与恢复', 'Recovery'],
        ]
      : page === 'collaboration' || page === 'intervention'
        ? [
            ['collaboration', '协作关系', 'Relationships'],
            ['intervention', '动态介入', 'Intervention'],
          ]
        : [
            ['results', '成果与证据', 'Results'],
            ['files', '项目源码', 'Source'],
          ];
  return (
    <div className="wb-sub">
      {group.map(([p, zh, eng]) => (
        <button type="button" key={p} aria-pressed={page === p} onClick={() => c.open(p)}>
          {en ? eng : zh}
        </button>
      ))}
    </div>
  );
}

export function ApprovalSource({ c, id }: { c: Board; id: string }) {
  const { en } = c;
  const scoped = usePage(c, { action: 'overview', run: id });
  const row = scoped.data?.items[0];
  if (!row) return <Wait error={scoped.error} en={en} />;
  return (
    <div className="wrap">
      <b>{title(c, row.session)}</b>
      <Badge state={runState(row)} en={en} />
      <button type="button" className="outline" onClick={() => c.inspect(row)}>
        {en ? 'Request details' : '请求详情'} · {row.tasks.total} {en ? 'tasks' : '个任务'}
      </button>
      <button type="button" onClick={() => c.open('chat', row)}>
        {en ? 'Source chat' : '来源会话'}
      </button>
    </div>
  );
}

// Keep completed replies with missing usage discoverable without turning
// them into approvals, or displacing an actual decision in the inbox.
export function InterruptedTurns({ c }: { c: Board }) {
  const { en } = c;
  const records = usePage(c, { action: 'overview', scope: 'interruptions' });
  const d = records.data;
  if (!d) return records.error ? <Wait error={records.error} en={en} /> : null;
  if (!d.total) return null;
  return (
    <section className="wb-card wb-decisions wb-interruptions" data-testid="notifications">
      <header>
        <h2>
          {en ? 'Notifications' : '通知'} · {d.total}
        </h2>
        <span className="spacer" />
        <button type="button" onClick={() => c.open('recovery')}>
          {en ? 'View details' : '查看详情'}
        </button>
      </header>
      <p className="muted">
        {en
          ? 'Failures and interrupted replies are shown here. Opening a chat will not resend a request.'
          : '失败和中断会显示在这里。打开会话只查看记录，不会自动重发请求。'}
      </p>
      {d.items.map((w) => {
        const resume = interrupted(w);
        const failed = w.attention === 'failed' || w.state === 'failed';
        const unknown = !failed && (w.attention === 'inspect' || w.state === 'review');
        const archived = c.snapshot.items.some((row) => row.id === w.session && row.state === 'archived');
        return (
          <button
            type="button"
            className="wb-row"
            key={w.run}
            onClick={() => (c.reply && !archived ? c.reply(w) : c.open('chat', w))}
          >
            <Icon name={resume ? 'history' : 'info'} size={17} />
            <span>
              <b>{title(c, w.session)}</b>
              <small>
                {modeLabel(w.mode, en)} · {time(w.created, en)} ·{' '}
                {resume
                  ? en
                    ? 'Reply interrupted'
                    : '回复中断'
                  : failed
                    ? en
                      ? 'Run failed'
                      : '执行失败'
                    : unknown
                      ? en
                        ? 'Outcome needs checking'
                        : '结果待核查'
                      : en
                        ? 'Usage unconfirmed'
                        : '用量未确认'}
              </small>
            </span>
            <span className="wb-jump">
              {archived
                ? en
                  ? 'Open archive'
                  : '查看归档'
                : resume
                  ? en
                    ? 'Continue in chat'
                    : '回到会话继续'
                  : failed
                    ? en
                      ? 'View reason'
                      : '查看原因'
                    : en
                      ? 'View message'
                      : '查看原消息'}
            </span>
            <Icon name="arrow" size={14} />
          </button>
        );
      })}
      <Pager page={records} en={en} />
    </section>
  );
}
