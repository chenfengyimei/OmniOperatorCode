import type { OverviewPage } from '@omnioperator/wb-contracts';
import { useEffect, useId, useState } from 'react';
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

// Decorative project mark. Its connectors carry no task or progress semantics.
function ProjectArt() {
  const unique = useId();
  return (
    <svg className="wb-art" aria-hidden="true" viewBox="0 0 310 176" fill="none">
      <defs>
        <linearGradient id={unique} x2="1" y2="1">
          <stop stopColor="#96b4ff" />
          <stop offset="1" stopColor="#2255db" />
        </linearGradient>
      </defs>
      <g stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round">
        <path
          opacity=".38"
          strokeDasharray="4 5"
          d="M4 78 119 10l184 103-109 63zM14 145l206-120M68 175l217-125M31 34l215 124"
        />
        <path d="m155 93-55 32H62m93-32 67-38h36M155 93l73 40h42M155 93 81 51H49" opacity=".7" />
        {[
          [48, 51],
          [62, 125],
          [258, 55],
          [270, 133],
        ].map(([x, y]) => (
          <g key={x} transform={'translate(' + x + ' ' + y + ')'}>
            <circle r="9" fill="var(--bg)" />
            <circle r="3.5" fill="currentColor" />
          </g>
        ))}
        <path d="m97 113 58-33 58 33-58 33z" fill="currentColor" fillOpacity=".12" />
        <path d="m97 98 58-33 58 33-58 33z" fill="var(--bg)" />
        <path d="m97 77 58-33 58 33v9l-58 33-58-33Z" fill="#315acf" />
        <path d="m97 77 58-33 58 33-58 33Z" fill={'url(#' + unique + ')'} />
        <path
          d="m131 80 9-15h17l-13 22h-17zm46-5-9 15h-17l13-22h17z"
          transform="rotate(-3 155 77)"
          stroke="none"
          fill="white"
        />
      </g>
    </svg>
  );
}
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
  if (!d) return <Wait en={en} error={undefined} />;
  const w = d.items[0],
    t = d.tasks;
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
            {en ? 'Current goal' : '当前目标'}{' '}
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
        <ProjectArt />
      </section>
      <section className="wb-metrics">
        <Metric
          icon="pulse"
          name={en ? 'Active requests' : '进行中的请求'}
          detail={d.running ? d.running + (en ? ' active' : ' 个进行中') : en ? 'Idle' : '空闲'}
          go={() => open('execution')}
        />
        <Metric
          icon="task"
          name={en ? 'Task progress' : '任务进度'}
          detail={
            t.total
              ? t.completed + ' / ' + t.total + (en ? ' completed' : ' 已完成')
              : en
                ? 'No tasks'
                : '暂无任务'
          }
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
              {en ? 'Running' : '执行中'} <b>{t.running}</b>
            </span>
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
          <h3>{en ? 'Project setup' : '项目准备'}</h3>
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
          <button type="button" className="wb-row" onClick={() => open('health')}>
            <Icon name="shield" />
            <span>
              <b>{en ? 'Model & environment' : '模型与环境'}</b>
              <small>
                {s.model?.model ?? (en ? 'Model not configured · check setup' : '未配置模型，查看准备条件')}
              </small>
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
    page === 'health' || page === 'recovery'
      ? [
          ['health', '环境与用量', 'Environment'],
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
        <button type="button" onClick={() => c.open('health')}>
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
