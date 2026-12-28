import { workerLocation } from '../worker-routing.js';
import { engineeringMode, roleName } from '@omnioperator/workbench-client';
import type { ExecutionPage } from '@omnioperator/wb-contracts';
import { useState } from 'react';
import { nextStep, taskName, workStatus } from './progress.js';
import { Decision, useTasks, WorkerLink } from './tasks.js';
import { ancestors } from './ancestors.js';
import { Icon } from '../ui.js';
import {
  activityState,
  Badge,
  type Activity,
  type Board,
  label,
  modeLabel,
  Pager,
  type Task,
  time,
  title,
  usePage,
  Wait,
  type Work,
  workName,
} from './data.js';

type Node = ExecutionPage['items'][number]['target'];
function Blank({ c }: { c: Board }) {
  return (
    <div className="wb-empty">
      <Icon name="graph" size={30} />
      <b>{c.en ? 'No matching records' : '没有符合条件的记录'}</b>
      <span>
        {c.en
          ? 'Start a build in chat to see development and review progress.'
          : '从会话发起一次构建，就能在这里查看开发和评审进度。'}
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
export function Runs({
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
        aria-label={en ? 'Request' : '选择请求'}
        onChange={(e) => select(e.target.value)}
      >
        {all && <option value="">{en ? 'All requests' : '全部请求'}</option>}
        {run && !options.some((x) => x.run === run) && (
          <option value={run}>{en ? 'Selected request' : '已选请求'}</option>
        )}
        {options.map((w) => (
          <option key={w.run} value={w.run}>
            {workName(c, w)}
          </option>
        ))}
      </select>
      <Pager page={runs} en={en} />
    </>
  );
}
export function Flows({ c }: { c: Board }) {
  const { en } = c;
  const [chosen, select] = useState(c.run);
  const run = chosen || c.overview?.items[0]?.run || '';
  const current = c.overview?.items.find((item) => item.run === run);
  const request = usePage(c, { action: 'overview', run }, !!run && !current);
  const w = current ?? request.data?.items.find((item) => item.run === run);
  if (!run) return <Blank c={c} />;
  return (
    <section className="flow-progress">
      <div className="flow-select">
        <h2>{en ? 'Request progress' : '需求进展'}</h2>
        <Runs c={c} run={run} select={select} />
      </div>
      {w ? (
        <RequestProgress key={w.run} c={c} w={w} />
      ) : (
        <Wait en={en} error={request.data ? 'CONFLICT' : request.error} />
      )}
    </section>
  );
}

function RequestProgress({ c, w }: { c: Board; w: Work }) {
  const { en } = c;
  const [expanded, toggle] = useState(false);
  const t = w.tasks;
  const topic = c.topics?.session === w.session && c.topics.names.get(w.run);
  const result = w.result;
  return (
    <>
      <div className="flow-title">
        <h3>{topic || title(c, w.session)}</h3>
        <Badge state={workStatus(w, undefined, c.overview)} en={en} />
      </div>
      {w.attention && (
        <div className="progress-decisions">
          <Decision w={w} c={c} />
        </div>
      )}
      <ol className="flow-steps">
        <li>
          <button type="button" onClick={() => c.open('chat', w)}>
            <Icon name="chat" />
            <span>
              <b>{roleName(w.mode, en)}</b>
              <small>
                {modeLabel(w.mode, en)} · {time(w.created, en)} · {en ? 'View source message' : '查看原消息'}
              </small>
            </span>
            <Icon name="arrow" size={15} />
          </button>
        </li>
        {!!t.total && (
          <li>
            <button type="button" onClick={() => c.open('tree', w)}>
              <Icon name="task" />
              <span>
                <b>
                  {en
                    ? `${t.completed} of ${t.total} tasks complete`
                    : `已完成 ${t.completed} / ${t.total} 项任务`}
                </b>
                <small>
                  {[
                    t.running && (en ? `${t.running} in progress` : `${t.running} 项开发中`),
                    t.blocked && (en ? `${t.blocked} blocked or waiting` : `${t.blocked} 项受阻或等待协作`),
                    t.waiting && (en ? `${t.waiting} awaiting checks` : `${t.waiting} 项等待确认或核查`),
                  ]
                    .filter(Boolean)
                    .join(' · ') || (en ? 'View task progress' : '查看任务进度')}
                </small>
              </span>
              <Icon name="arrow" size={15} />
            </button>
          </li>
        )}
        {w.current && (
          <li>
            <button
              type="button"
              onClick={() =>
                c.worker && w.mode === 'build' && !!w.workers
                  ? c.worker(workerLocation(w, w.current?.profile))
                  : c.inspect({
                      run: w.run,
                      session: w.session,
                      ...(w.current && { task: w.current.task }),
                      tab: 3,
                    })
              }
            >
              <Icon name="person" />
              <span>
                <b>{taskName(w.current.profile, en)}</b>
                <small>
                  {c.worker && w.mode === 'build' && !!w.workers
                    ? w.recheck
                      ? en
                        ? 'Original Worker conversation'
                        : '查看原 Worker 会话'
                      : en
                        ? 'View Worker conversation'
                        : '查看 Worker 会话'
                    : en
                      ? 'Work sessions and handoffs'
                      : '查看工作会话与交接记录'}
                </small>
              </span>
              <Icon name="arrow" size={15} />
            </button>
          </li>
        )}
        {!t.total && !w.workers && (
          <li className="flow-note">
            {w.mode === 'work'
              ? en
                ? 'Waiting for the first execution record in this conversation.'
                : '正在等待当前会话的执行记录。'
              : engineeringMode(w.mode)
                ? en
                  ? 'No assignments have been recorded yet.'
                  : '暂未收到工作会话的分工记录。'
                : en
                  ? 'Chat only. No tasks or tools.'
                  : 'Chat 只负责对话，没有派工或调用工具。'}
          </li>
        )}
        {result ? (
          <li>
            <button type="button" onClick={() => c.open('results', w)}>
              <Icon name="diff" />
              <span>
                <b>
                  {en
                    ? `${result.files} changed files · ${result.tests} checks`
                    : `修改了 ${result.files} 个文件 · ${result.tests} 项检查`}
                </b>
                <small>
                  {en ? 'Recheck' : '复验'} · {label(result.proof, en)}
                  {result.delivery && ' · ' + label(result.delivery, en)}
                </small>
              </span>
              <Icon name="arrow" size={15} />
            </button>
          </li>
        ) : (
          !!w.proofs && (
            <li>
              <button type="button" onClick={() => c.inspect({ run: w.run, session: w.session, tab: 4 })}>
                <Icon name="shield" />
                <span>
                  {en ? 'View recorded checks' : '查看检查记录'} · {w.proofs}
                </span>
                <Icon name="arrow" size={15} />
              </button>
            </li>
          )
        )}
      </ol>
      <button
        className="flow-toggle"
        type="button"
        aria-expanded={expanded}
        onClick={() => toggle(!expanded)}
      >
        <Icon name={expanded ? 'down' : 'arrow'} size={15} />
        {en ? 'Task links and sources' : '任务关系与内容来源'}
      </button>
      {expanded && <Links c={c} w={w} />}
    </>
  );
}

function Links({ c, w }: { c: Board; w: Work }) {
  const { en } = c;
  const [info, switchFlow] = useState(false),
    [graph, toggle] = useState(false);
  const run = w.run;
  const flow = info ? 'information' : 'execution';
  const page = usePage(c, { action: 'execution', flow, run });
  const data = page.data;
  if (data && (data.run !== run || data.session !== w.session || data.flow !== flow))
    return <Wait en={en} error="CONFLICT" />;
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
          <strong>
            {n.kind === 'approval'
              ? en
                ? 'Approval'
                : '审批'
              : n.kind === 'task'
                ? taskName(n.owner, en)
                : label(n.kind, en)}
          </strong>
          <Badge
            state={n.kind === 'run' && n.id === run ? workStatus(w, undefined, c.overview) : n.state}
            en={en}
          />
        </span>
        {n.kind !== 'task' && <span>{label(n.owner, en)}</span>}
        {(n.updated || n.block || n.proof !== 'missing') && (
          <small>
            {[
              n.updated && time(n.updated, en),
              n.proof !== 'missing' && label(n.proof, en),
              n.block && label(n.block, en),
            ]
              .filter(Boolean)
              .join(' · ')}
          </small>
        )}
      </button>
    );
  }
  return (
    <>
      <div className="flow-filters">
        <div className="wb-switch">
          <button type="button" aria-pressed={!info} onClick={() => switchFlow(false)}>
            {en ? 'Task links' : '任务关系'}
          </button>
          <button type="button" aria-pressed={info} onClick={() => switchFlow(true)}>
            {en ? 'Sources' : '内容来源'}
          </button>
        </div>
        <Mode en={en} graph={graph} toggle={toggle} />
      </div>
      <p className="muted">
        {info
          ? en
            ? 'Follow the sources of requests, plans and checks.'
            : '查看需求、计划和检查结果之间的引用关系。'
          : en
            ? 'Follow the prerequisites, handoffs and checks for this request.'
            : '查看这次需求由谁处理、要等哪些任务，以及做过哪些检查。'}
      </p>
      {!data ? (
        <Wait en={en} error={page.error} />
      ) : (
        <>
          {!!data.missing && (
            <p className="warning">{en ? 'Some dependencies are unavailable.' : '部分依赖资料尚未同步。'}</p>
          )}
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
  const activity = usePage(c, { action: 'activity', run: t.run, task: t.id });
  const events = activity.data?.items ?? [];
  const role =
    t.profile === 'developer'
      ? en
        ? 'Implements the change and runs the allowed checks.'
        : '负责实现修改并运行允许的检查。'
      : t.profile === 'reviewer'
        ? en
          ? 'Independently reviews the result and its evidence.'
          : '负责独立评审结果和证据。'
        : en
          ? 'Handles the assigned project task and reports back to Main.'
          : '负责这项项目任务并向主会话回报。';
  const eventRow = (e: Activity) => (
    <li className="wb-event" key={e.sequence}>
      <div className="wb-row">
        <Icon name={e.agent === 'worker' ? 'person' : e.agent === 'tool' ? 'pulse' : 'task'} />
        <span>
          <b>{label(e.kind, en)}</b>
          <small>
            {time(e.at, en)} · {label(e.agent, en)}
            {e.count > 1 && ` · ${e.count} ${en ? 'events' : '条活动'}`}
          </small>
        </span>
        <Badge state={activityState(e)} en={en} />
      </div>
    </li>
  );
  return (
    <>
      <div className="wb-facts">
        <h3>{en ? 'Work session details' : '工作会话详情'}</h3>
        <WorkerLink c={c} t={t} />
        <p>
          <b>{taskName(t.profile, en, t.stream)}</b>
          <br />
          {role}
        </p>
        <p>
          {t.mode === 'work'
            ? en
              ? 'This conversation runs the tools directly. No Main planning step.'
              : '当前会话直接执行开发工具，无需主会话派工。'
            : en
              ? 'Main assigned this task and collects the Work result here.'
              : '主会话已分配这项任务，Work 的结果会在这里回报。'}
        </p>
      </div>
      {!!t.transfers && (
        <p>
          {en ? 'Handoffs' : '已交接'} · {t.transfers}
        </p>
      )}
      {!!t.requests && (
        <p>
          {en ? 'Suggestions' : '收到建议'} · {t.requests}
        </p>
      )}
      {t.intervention && (
        <p>
          {en ? 'Assistance' : '协助进度'} · {label(t.intervention, en)}
        </p>
      )}
      {!t.workers.length && <p>{en ? 'No assignments reported yet.' : '尚未收到工作会话的分工记录。'}</p>}
      {t.attempts > t.workers.length && (
        <small>{en ? 'Showing recent assignments only.' : '只显示最近的分工记录。'}</small>
      )}
      {t.workers.toReversed().map((w) => (
        <div className="wb-row" key={w.id}>
          <Icon name="person" />
          <span>
            {w.generation === t.generation
              ? en
                ? 'Current work session'
                : '当前工作会话'
              : en
                ? 'Previous work session'
                : '此前的工作会话'}
          </span>
          <Badge state={w.state} en={en} />
        </div>
      ))}
      <div className="wb-work-activity">
        <h4>{en ? 'Execution activity' : '执行活动'}</h4>
        <p className="muted">
          {en
            ? 'Only safe stages and statuses are shown. Prompts, credentials and raw tool arguments stay hidden.'
            : '这里只显示经过安全投影的阶段和状态，原始提示词、凭证和工具参数不会展示。'}
        </p>
        {!activity.data ? (
          <Wait en={en} error={activity.error} />
        ) : events.length ? (
          <ol className="wb-timeline">{events.map(eventRow)}</ol>
        ) : (
          <p className="wb-empty">
            {en ? 'No execution activity has been recorded yet.' : '暂未记录执行活动。'}
          </p>
        )}
      </div>
    </>
  );
}
export function TaskDetails({ t, c, tab }: { t: Task; c: Board; tab: number }) {
  const { en } = c;
  if (tab === 3) return <Assignment t={t} c={c} />;
  if (tab === 2) return <Paths t={t} c={c} />;
  return (
    <div className="wb-facts">
      <h3>{taskName(t.profile, en, t.stream)}</h3>
      <p>{nextStep(t, en, [])}</p>
      {!!t.updated && (
        <small>
          {en ? 'Updated' : '最近更新'} · {time(t.updated, en)}
        </small>
      )}
      {t.requires && !t.missing ? (
        <p>
          {t.requires.length
            ? en
              ? `${t.requires.length} prerequisites`
              : `依赖 ${t.requires.length} 项任务`
            : en
              ? 'No prerequisites'
              : '没有前置任务'}
        </p>
      ) : (
        <p>{en ? 'Prerequisites are incomplete.' : '前置任务信息不完整。'}</p>
      )}
      {(!!t.checks || !!t.proofs || t.verdict) && (
        <p>
          {en ? 'Checks' : '检查'} {t.checks} · {en ? 'Evidence' : '证据'} {t.proofs}
          {t.verdict && ' · ' + label(t.verdict, en)}
        </p>
      )}
      {(t.intervention === 'escalated' || t.state === 'blocked') && (
        <button type="button" className="outline" onClick={() => (c.reply ? c.reply(t) : c.open('chat', t))}>
          {en ? 'Add context in chat' : '在会话补充信息'}
        </button>
      )}
    </div>
  );
}
function Paths({ t, c }: { t: Task; c: Board }) {
  const { en } = c;
  const [limit, more] = useState(32);
  const batch = useTasks(c, t.session, t.run);
  const items = batch?.data?.items;
  if (!items) return <Wait error={batch?.error} en={en} />;
  const graph = ancestors(
    (items.some((item) => item.id === t.id) ? items : [t, ...items]).map((item) => ({
      ...item,
      dependencies: item.requires ? { requires: item.requires } : null,
    })),
    t,
  );
  return (
    <>
      <h3>
        {taskName(t.profile, en, t.stream)} · {en ? 'Prerequisites' : '前置任务'}
      </h3>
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
            {row ? taskName(row.profile, en, row.stream) : en ? 'Task unavailable' : '任务尚未同步'}
            <small>
              {distance === 1
                ? en
                  ? 'Direct prerequisite'
                  : '直接依赖'
                : en
                  ? 'Indirect prerequisite'
                  : '间接依赖'}
              {row?.updated && ' · ' + time(row.updated, en)}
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
