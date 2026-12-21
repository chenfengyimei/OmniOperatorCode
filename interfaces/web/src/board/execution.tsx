import type { ExecutionPage, TasksPage } from '@omnioperator/wb-contracts';
import { useEffect, useId, useState } from 'react';
import { ancestors } from '../trace.js';
import { runState } from '../turn-recovery.js';
import { Icon, short } from '../ui.js';
import { Badge, type Board, label, Pager, type Task, time, title, usePage, Wait } from './data.js';

type Node = ExecutionPage['items'][number]['target'];
function Blank({ c }: { c: Board }) {
  return (
    <div className="wb-empty">
      <Icon name="graph" size={30} />
      <b>{c.en ? 'No matching records' : '没有符合条件的记录'}</b>
      <span>
        {c.en ? 'Assignments appear when the host reports them.' : '宿主回传任务和分配后，可在这里查看。'}
      </span>
      <button type="button" className="outline" onClick={() => c.open('chat')}>
        {c.en ? 'Open chat' : '进入会话'}
      </button>
    </div>
  );
}
function Mode({ en, graph, toggle }: { en: boolean; graph: boolean; toggle: (v: boolean) => void }) {
  return (
    <div className="wb-switch">
      <button type="button" aria-pressed={graph} onClick={() => toggle(true)}>
        <Icon name="branch" />
        {en ? 'Graph' : '图形'}
      </button>
      <button type="button" aria-pressed={!graph} onClick={() => toggle(false)}>
        <Icon name="task" />
        {en ? 'List' : '列表'}
      </button>
    </div>
  );
}
function Runs({
  c,
  run,
  select,
  all = false,
}: {
  c: Board;
  run: string;
  select: (id: string) => void;
  all?: boolean;
}) {
  const { en } = c;
  const runs = usePage(c, { action: 'overview' }, (c.overview?.total ?? 0) > 16);
  const options = runs.data?.items ?? c.overview?.items ?? [];
  return (
    <>
      <select
        autoComplete="off"
        value={run}
        aria-label={en ? 'Run' : '选择运行'}
        onChange={(e) => select(e.target.value)}
      >
        {all && <option value="">{en ? 'All runs' : '所有运行'}</option>}
        {run && !options.some((x) => x.run === run) && <option value={run}>{short(run)}</option>}
        {options.map((w) => (
          <option key={w.run} value={w.run}>
            {label(w.mode, en)} · {title(c, w.session)} · {short(w.run)}
          </option>
        ))}
      </select>
      <Pager page={runs} en={en} />
    </>
  );
}
export function Flows({ c }: { c: Board }) {
  const { en } = c;
  const [info, switchFlow] = useState(false),
    [graph, toggle] = useState(true),
    [chosen, select] = useState(c.run);
  const run = chosen || c.overview?.items[0]?.run || '';
  const page = usePage(c, { action: 'execution', flow: info ? 'information' : 'execution', run }, !!run);
  const data = page.data;
  if (!run) return <Blank c={c} />;
  function node(n: Node) {
    return (
      <button
        type="button"
        className="wb-node"
        onClick={() =>
          data &&
          c.inspect({
            run,
            session: data.session,
            ...(n.task ? { task: n.task } : {}),
            tab: n.kind === 'tool' || n.kind === 'candidate' ? 4 : n.kind === 'worker' ? 3 : 0,
          })
        }
      >
        <span className="wrap">
          <Icon
            name={n.kind === 'task' ? 'task' : n.kind === 'worker' ? 'person' : info ? 'folder' : 'pulse'}
          />
          <strong>{n.kind === 'approval' ? (en ? 'Approval' : '审批') : label(n.kind, en)}</strong>
          <Badge
            state={n.kind === 'run' && data ? runState({ mode: data.mode, state: n.state }) : n.state}
            en={en}
          />
        </span>
        <span>
          {label(n.owner, en)}
          {n.attempt !== null && ' · ' + (en ? 'Attempt ' : '尝试 ') + n.attempt} · {short(n.id)}
        </span>
        <small>
          {time(n.updated, en)} · {label(n.proof, en)}
          {n.block && ' · ' + label(n.block, en)}
        </small>
      </button>
    );
  }
  return (
    <>
      <div className="wb-filters">
        <Runs c={c} run={run} select={select} />
        <div className="wb-switch">
          <button type="button" aria-pressed={!info} onClick={() => switchFlow(false)}>
            {en ? 'Execution' : '执行流'}
          </button>
          <button type="button" aria-pressed={info} onClick={() => switchFlow(true)}>
            {en ? 'Information' : '信息流'}
          </button>
        </div>
        <Mode en={en} graph={graph} toggle={toggle} />
      </div>
      <p className="muted">
        {info
          ? en
            ? 'Dashed links show where inputs and evidence came from.'
            : '虚线表示内容来源与使用关系，不代表执行先后。'
          : en
            ? 'Solid links show recorded dependencies, assignments and checks.'
            : '实线表示已记录的依赖、分配和检查关系。独立起点之间没有已知顺序。'}
      </p>
      {!data ? (
        <Wait en={en} error={page.error} />
      ) : (
        <>
          <header className="wrap">
            <h3>{title(c, data.session)}</h3>
            {!!data.missing && <Badge state={null} en={en} />}
            <span className="spacer" />
            {data.mode === 'build' && (
              <button type="button" onClick={() => c.open('tree', data)}>
                {en ? 'Tasks' : '查看任务'}
              </button>
            )}
            <button type="button" onClick={() => c.open('chat', data)}>
              {en ? 'Source chat' : '来源会话'}
            </button>
          </header>
          <ol className={'wb-flow ' + (graph ? 'graph' : 'list') + (info ? ' information' : '')}>
            {data.items.map((e) => (
              <li key={[e.source?.kind, e.source?.id, e.target.kind, e.target.id, e.edge].join(':')}>
                {e.source ? (
                  node(e.source)
                ) : (
                  <span className="wb-root">
                    <Icon name={e.edge === 'origin' ? 'target' : 'info'} />
                    {label(e.edge, en)}
                  </span>
                )}
                <span className="wb-edge">
                  {e.source && label(e.edge, en)}
                  {e.source && <Icon name="arrow" size={14} />}
                </span>
                {node(e.target)}
              </li>
            ))}
          </ol>
          <Pager page={page} en={en} />
        </>
      )}
    </>
  );
}
function Assignment({ t, c }: { t: Task; c: Board }) {
  const { en } = c;
  return (
    <>
      <p>
        {en ? 'Assigned profile' : '分配角色'} · <b>{label(t.profile, en)}</b> · {en ? 'Generation' : '代次'}{' '}
        {t.generation}
      </p>
      <small>
        {en
          ? 'Assignment reason and capabilities are only shown when reported by the host.'
          : '宿主未提供改派原因与完整能力范围。'}
      </small>
      <p>
        {en ? 'Handoffs' : '交接'} {t.transfers} · {en ? 'Suggestions' : '建议'} {t.requests} ·{' '}
        {en ? 'Intervention' : '介入'} {label(t.intervention, en)}
      </p>
      {!t.workers.length && <p>{en ? 'Worker not synced' : 'Worker 未同步'}</p>}
      {t.attempts > t.workers.length && <p>{en ? 'Latest 64 assignments' : '显示最近 64 条分配'}</p>}
      {t.workers.map((w) => (
        <div className="wb-row" key={w.id}>
          <span>
            <b>Worker · {short(w.id)}</b>
            <small>
              {en ? 'Generation' : '代次'} {w.generation} · {en ? 'Attempt' : '尝试'} {w.attempt}
            </small>
          </span>
          <Badge state={w.state} en={en} />
        </div>
      ))}
      <button type="button" className="outline" onClick={() => c.open('intervention', t)}>
        {en ? 'Controlled intervention' : '受控介入'}
      </button>
    </>
  );
}
export function TaskDetails({ t, c, tab }: { t: Task; c: Board; tab: number }) {
  const { en } = c;
  if (tab === 3) return <Assignment t={t} c={c} />;
  if (tab === 2) return <Paths t={t} c={c} />;
  return (
    <div className="wb-facts">
      <p>
        {en ? 'Task' : '任务'} · {t.id}
      </p>
      <p>
        {en ? 'Goal' : '目标'} · {short(t.goal)}
      </p>
      <p>
        {en ? 'Plan' : '计划'} · {short(t.plan)}
      </p>
      <p>
        {en ? 'Stream' : '工作流'} · {t.stream ?? label(null, en)}
      </p>
      <p>
        {label(t.profile, en)} · {en ? 'Generation' : '代次'} {t.generation}
      </p>
      <p>
        {en ? 'Updated' : '最近更新'} · {time(t.updated, en)}
      </p>
      {t.block && (
        <p>
          {en ? 'Blocked by' : '阻塞原因'} · {label(t.block, en)}
        </p>
      )}
      <p>
        {en ? 'Checks' : '检查'} {t.checks} · {en ? 'Evidence' : '证据'} {t.proofs} · {label(t.verdict, en)}
      </p>
    </div>
  );
}
function Paths({ t, c }: { t: Task; c: Board }) {
  const { en, request, cursor } = c;
  const [items, set] = useState<Task[]>(),
    [error, fail] = useState(false),
    [limit, more] = useState(32);
  useEffect(() => {
    let live = true;
    async function read() {
      const rows: Task[] = [];
      let after: number | null = 0;
      while (live && after !== null && rows.length < 512) {
        const page: TasksPage = await request({ action: 'tasks', run: t.run, watermark: cursor, after });
        if (page.cursor !== cursor || (page.next !== null && page.next <= after)) throw Error('CONFLICT');
        rows.push(...page.items);
        after = page.next;
      }
      if (live) set(rows);
    }
    void read().catch(() => {
      if (live) fail(true);
    });
    return () => {
      live = false;
    };
  }, [t.run, request, cursor]);
  if (!items) return <Wait error={error ? 'CONFLICT' : undefined} en={en} />;
  const graph = ancestors(
    items.map((item) => ({ ...item, dependencies: item.requires ? { requires: item.requires } : null })),
    t,
  );
  return (
    <>
      <h3>{en ? 'Prerequisite paths' : '前置依赖路径'}</h3>
      {graph.cycle && <p className="warning">{en ? 'Cycle detected' : '检测到循环依赖'}</p>}
      {(graph.incomplete || graph.nodes.some((n) => n.row?.missing)) && (
        <p className="warning">
          {en ? 'Some dependencies are not synced.' : '部分依赖未同步，无法确认就绪。'}
        </p>
      )}
      {!graph.incomplete && graph.nodes.length === 1 && !t.missing && (
        <p>{en ? 'No prerequisites' : '无前置依赖'}</p>
      )}
      {graph.nodes.slice(1, limit).map(({ id, row, distance }) => (
        <button
          type="button"
          className="wb-row"
          key={id}
          disabled={!row}
          onClick={() => c.inspect({ ...t, task: id, tab: 2 })}
        >
          <span>
            {short(id)} → {short(graph.trail.get(id))}
            <small>
              {en ? 'Depth' : '层级'} {distance} · {row?.profile}
            </small>
          </span>
          <Badge state={row?.state ?? null} en={en} />
        </button>
      ))}
      {graph.nodes.length > limit && (
        <button type="button" onClick={() => more((n) => n + 32)}>
          {en ? 'More' : '更多'}
        </button>
      )}
    </>
  );
}
function grouped(rows: Task[], key: (t: Task) => string) {
  const groups = new Map<string, Task[]>();
  for (const t of rows) {
    const k = key(t),
      items = groups.get(k) ?? [];
    items.push(t);
    groups.set(k, items);
  }
  return Array.from(groups);
}
export function Tasks({ c, agents = false }: { c: Board; agents?: boolean }) {
  const { en } = c;
  const unique = useId();
  const [state, status] = useState(''),
    [agent, who] = useState(''),
    [block, reason] = useState<
      NonNullable<Extract<import('@omnioperator/wb-contracts').WebCommand, { action: 'tasks' }>['block']> | ''
    >(''),
    [search, match] = useState(''),
    [run, select] = useState(c.run),
    [graph, toggle] = useState(true),
    [selected, pick] = useState('');
  const page = usePage(
    c,
    {
      action: 'tasks',
      ...(state ? { state } : {}),
      ...(agent ? { agent } : {}),
      ...(block ? { block } : {}),
      ...(run ? { run } : {}),
      ...(search ? { search } : {}),
    },
    !agent || /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(agent),
  );
  const rows = page.data?.items;
  const t = rows?.find((t) => t.id === selected) ?? rows?.[0];
  const task = (row: Task) => (
    <button
      type="button"
      key={row.id}
      className="wb-row"
      aria-pressed={row === t}
      onClick={() => pick(row.id)}
    >
      <Icon name="task" />
      <span>
        <b>
          {label(row.profile, en)} · {short(row.id)}
        </b>
        <small>
          {en ? 'Generation' : '代次'} {row.generation} · {en ? 'Attempts' : '尝试'} {row.attempts} ·{' '}
          {time(row.updated, en)}
        </small>
      </span>
      <Badge state={row.state} en={en} />
    </button>
  );
  const options = (values: string[]) =>
    values.map((v) => (
      <option key={v} value={v}>
        {label(v, en)}
      </option>
    ));
  return (
    <>
      <div className="wb-filters">
        <Runs c={c} run={run} select={select} all />
        <input
          autoComplete="off"
          type="search"
          aria-label={en ? 'Search tasks' : '搜索任务'}
          maxLength={96}
          value={search}
          onChange={(e) => match(e.target.value)}
          placeholder={en ? 'Search tasks or workflows' : '搜索任务或工作流'}
        />
        <select
          autoComplete="off"
          aria-label={en ? 'Task status' : '任务状态'}
          value={state}
          onChange={(e) => status(e.target.value)}
        >
          <option value="">{en ? 'All statuses' : '所有状态'}</option>
          {options([
            'created',
            'planned',
            'waiting-dependency',
            'ready',
            'assigned',
            'running',
            'verifying',
            'waiting-approval',
            'waiting-review',
            'pausing',
            'paused',
            'blocked',
            'replanning',
            'cancelling',
            'completed',
            'cancelled',
            'failed',
          ])}
        </select>
        <input
          autoComplete="off"
          aria-label="Agent"
          list={unique}
          value={agent}
          placeholder="Agent / Worker"
          maxLength={96}
          onChange={(e) => who(e.target.value)}
        />
        <datalist id={unique}>
          {[
            ...new Set([
              ...(c.overview?.items.map((w) => w.current?.profile) ?? []),
              ...(rows?.map((t) => t.profile) ?? []),
            ]),
          ].map((id) => id && <option key={id} value={id} />)}
        </datalist>
        <select
          autoComplete="off"
          aria-label={en ? 'Blocker' : '阻塞原因'}
          value={block}
          onChange={(e) => reason(e.target.value as typeof block)}
        >
          <option value="">{en ? 'All blockers' : '阻塞原因'}</option>
          {options(['dependency', 'approval', 'blocked', 'review', 'paused', 'intervention'])}
        </select>
      </div>
      {agents && c.overview?.items[0] && (
        <button
          type="button"
          className="wb-row wb-card"
          onClick={() => {
            const w = c.overview?.items[0];
            if (w) c.inspect(w);
          }}
        >
          <Icon name="person" />
          <span>
            <b>Main · {title(c, c.overview.items[0].session)}</b>
            <small>
              {en ? 'Planning & coordination · no development tools' : '规划与协调 · 无开发工具权限'}
            </small>
          </span>
          <Badge state={runState(c.overview.items[0])} en={en} />
        </button>
      )}
      {!rows && agent && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(agent) ? (
        <Blank c={c} />
      ) : !rows ? (
        <Wait en={en} error={page.error} />
      ) : !t ? (
        <Blank c={c} />
      ) : agents ? (
        <div className="wb-grid">
          {rows.map((row) => {
            const w = row.workers.findLast((w) => w.generation === row.generation);
            return (
              <section key={row.id} className="wb-card">
                <header>
                  <Icon name="person" />
                  <h3>{label(row.profile, en)}</h3>
                  <Badge state={w?.state ?? row.state} en={en} />
                </header>
                <p>
                  {title(c, row.session)} · {short(row.id)}
                </p>
                <p>
                  Worker {short(w?.id)} · {en ? 'Generation' : '代次'} {row.generation} ·{' '}
                  {en ? 'Attempt' : '尝试'} {w?.attempt ?? '—'}
                </p>
                <small>
                  {time(row.updated, en)} · {label(row.proof, en)}
                  {row.block && ' · ' + label(row.block, en)}
                </small>
                <footer>
                  <button type="button" onClick={() => c.inspect({ ...row, task: row.id, tab: 4 })}>
                    {en ? 'Tools & evidence' : '工具与证据'}
                  </button>
                  <button
                    type="button"
                    className="outline"
                    onClick={() => c.inspect({ ...row, task: row.id, tab: 3 })}
                  >
                    {en ? 'Assignment history' : '分配与尝试'}
                  </button>
                </footer>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="wb-grid wb-tree">
          <section className="wb-card">
            <header>
              <h3>
                {en ? 'Task hierarchy' : '任务层级'} · {page.data?.total}
              </h3>
            </header>
            {grouped(rows, (r) => r.run + '/' + r.goal).map(([id, group]) => (
              <details open key={id}>
                <summary>
                  {title(c, group[0]?.session ?? '')} · {short(group[0]?.goal)}
                </summary>
                {grouped(group, (r) => r.plan + '/' + r.stream).map(([key, items]) => (
                  <details key={key} open>
                    <summary>
                      {items[0]?.stream ?? label(null, en)} · {items.length}
                    </summary>
                    {items.map(task)}
                  </details>
                ))}
              </details>
            ))}
          </section>
          <section className="wb-card">
            <header className="wrap">
              <h3>{en ? 'Dependencies' : '任务依赖'}</h3>
              <span className="spacer" />
              <Mode graph={graph} toggle={toggle} en={en} />
            </header>
            <div className={'wb-deps ' + (graph ? 'graph' : 'list')}>
              <b>
                {label(t.profile, en)} · {short(t.id)}
              </b>
              <p>
                {t.block ? label(t.block, en) : time(t.updated, en)} · {label(t.proof, en)}
              </p>
              {(!t.requires || !!t.missing) && (
                <p className="warning">{en ? 'Dependency not synced' : '依赖未同步'}</p>
              )}
              {t.requires && !t.requires.length && !t.missing && (
                <p>{en ? 'No prerequisites' : '无前置依赖'}</p>
              )}
              {t.requires?.slice(0, 16).map((id, i) => (
                <Dependency
                  key={id}
                  id={id}
                  t={t}
                  c={c}
                  current={rows.find((r) => r.run === t.run && r.id === id)}
                  graph={graph}
                  read={i < 4}
                />
              ))}
              {!!t.requires && t.requires.length > 16 && (
                <small>
                  {en ? 'Open blocker paths for all prerequisites.' : '其余前置任务可在阻塞路径中查看。'}
                </small>
              )}
            </div>
            <div className="wrap">
              <button
                type="button"
                className="outline"
                onClick={() => c.inspect({ ...t, task: t.id, tab: 2 })}
              >
                {en ? 'Blocker paths' : '阻塞路径'}
              </button>
              <button type="button" className="primary" onClick={() => c.inspect({ ...t, task: t.id })}>
                {en ? 'Task details' : '任务详情'}
              </button>
            </div>
          </section>
        </div>
      )}
      <Pager page={page} en={en} />
    </>
  );
}

// Resolve only the first few off-page endpoints. The full traversal is opt-in.
function Dependency({
  c,
  id,
  t,
  current,
  graph,
  read,
}: {
  c: Board;
  id: string;
  t: Task;
  current: Task | undefined;
  graph: boolean;
  read: boolean;
}) {
  const extra = usePage(c, { action: 'tasks', task: id, run: t.run }, read && !current);
  const target = current ?? extra.data?.items[0];
  return (
    <button type="button" onClick={() => c.inspect({ run: t.run, session: t.session, task: id })}>
      <Icon name={graph ? 'branch' : 'task'} />
      {c.en ? 'Requires' : '依赖'} {short(id)}
      {read || target ? (
        <Badge state={target?.state ?? null} en={c.en} />
      ) : (
        <small>{c.en ? 'Open' : '查看'}</small>
      )}
    </button>
  );
}
