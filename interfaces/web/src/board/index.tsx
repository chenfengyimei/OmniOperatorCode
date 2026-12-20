import { useRef, useState } from 'react';
import type { Access, ChangeAnchor, Channel, Tools } from '../channel.js';
import { ReviewPane } from '../inspect.js';
import { ToolObservation } from '../observations.js';
import type { useDelivery } from '../receipt.js';
import { interrupted, runState } from '../turn-recovery.js';
import { Icon, Modal, short } from '../ui.js';
import {
  attention,
  Badge,
  type Board,
  type Focus,
  label,
  nextPage,
  Pager,
  sections,
  time,
  title,
  usePage,
  Wait,
} from './data.js';
import { Flows, TaskDetails, Tasks } from './execution.js';
import { Overview, ResultLine, Team } from './home.js';
import { ActivityFeed } from './timeline.js';

type Props = {
  c: Board;
  tools: Tools;
  delivery: ReturnType<typeof useDelivery>;
  attach: (anchor: ChangeAnchor) => void;
};
function Results({ c, tools, delivery, attach }: Props) {
  const { en, session, run } = c;
  const list = usePage(c, { action: 'overview', scope: 'results' });
  const selected = usePage(c, { action: 'overview', session, run }, !!run && !!session);
  const [evidence, change] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  const w = selected.data?.items.find((w) => w.run === run && w.session === session);
  const r = w?.result;
  const blocked = !w || w.attention === 'inspect' || r?.proof === 'unknown' || r?.proof === 'stale';
  return (
    <div className="wb-card">
      <header className="wrap">
        <h2>{en ? 'Code & results' : '代码与成果'}</h2>
        <span className="spacer" />
        <button type="button" className="outline" onClick={() => c.open('files')}>
          <Icon name="folder" />
          {en ? 'Browse source' : '浏览源码'}
        </button>
      </header>
      {w && r ? (
        <>
          <div className="wb-chain">
            <span>
              {en ? 'Candidate' : '候选'} {short(r.candidate)}
            </span>
            <span>
              {r.files} {en ? 'changed files' : '个文件差异'}
            </span>
            <span>
              {r.tests} {en ? 'tests' : '项测试'}
            </span>
            <span>
              {en ? 'Recheck' : '复验'} · {label(r.proof, en)}
            </span>
            <span>
              {en ? 'Delivery' : '交付'} ·{' '}
              {r.delivery ? label(r.delivery, en) : en ? 'No receipt' : '暂无单据'}
            </span>
          </div>
          <div className="wrap">
            <button type="button" aria-pressed={!evidence} onClick={() => change(false)}>
              {en ? 'Diff & feedback' : '差异与反馈'}
            </button>
            <button type="button" aria-pressed={evidence} onClick={() => change(true)}>
              {en ? 'Test evidence' : '测试证据'}
            </button>
            <button type="button" ref={close} onClick={() => c.open('chat', w)}>
              {en ? 'Source chat' : '来源会话'}
            </button>
            <button type="button" onClick={() => c.inspect(w)}>
              {en ? 'Run details' : '运行详情'}
            </button>
          </div>
          {blocked ? (
            <p role="status" className="warning">
              {en
                ? 'The tree or proof could not be confirmed. Delivery is paused.'
                : '工作树或证据无法确认，已暂停交付。'}
              <button type="button" onClick={() => c.open('recovery', w)}>
                {en ? 'Check original receipt' : '核查原单据'}
              </button>
            </p>
          ) : (
            <p className="muted">
              {en
                ? 'Files checked at refresh. The host checks again before delivery.'
                : '已在刷新时核对工作目录，交付前宿主会再次检查。'}
            </p>
          )}
          <ReviewPane
            key={w.run}
            tools={tools}
            closeInspector={close}
            run={w.run}
            delivery={delivery}
            attach={attach}
            epoch={c.epoch}
            evidence={evidence}
            readOnly={!!blocked}
          />
        </>
      ) : run && !selected.data ? (
        <Wait en={en} error={selected.error} />
      ) : null}
      <h3>{en ? 'Candidates' : '候选记录'}</h3>
      {list.data ? (
        list.data.items.length ? (
          list.data.items.map((w) => <ResultLine key={w.run} w={w} c={c} />)
        ) : (
          <div className="wb-empty">
            <Icon name="diff" size={28} />
            <b>{en ? 'No candidates yet' : '暂无候选版本'}</b>
            <span>
              {en
                ? 'Request a build in chat to review its changes and evidence.'
                : '在会话中发起构建后，可在这里查看候选、文件差异和测试证据。'}
            </span>
            <button type="button" className="outline" onClick={() => c.open('chat')}>
              {en ? 'Open chat' : '进入会话'}
            </button>
          </div>
        )
      ) : (
        <Wait en={en} error={list.error} />
      )}
      <Pager page={list} en={en} />
    </div>
  );
}
export function Workspace(props: Props & { channel: Channel; access: Access }) {
  const { c, channel, access } = props;
  const { page, en } = c;
  return (
    <div className="wb-content">
      {page !== 'team' && (
        <nav className="wb-tabs" aria-label={en ? 'Workbench views' : '工作台视图'}>
          {sections.map(([key, icon, zh, eng]) => (
            <button
              type="button"
              key={key}
              onClick={() => c.open(key)}
              aria-current={key === page ? 'page' : undefined}
            >
              <Icon name={icon} />
              {en ? eng : zh}
            </button>
          ))}
        </nav>
      )}
      {page === 'board' && <Overview c={c} />}
      {page === 'team' && <Team c={c} channel={channel} access={access} />}
      {page === 'activity' && (
        <div className="wb-card">
          <header>
            <h2>{en ? 'Activity' : '活动流'}</h2>
            <small>{c.name}</small>
            <span className="spacer" />
            <button type="button" onClick={() => c.open('team')}>
              {en ? 'Team observation' : '团队观察'}
            </button>
          </header>
          <ActivityFeed c={c} />
        </div>
      )}
      {page === 'execution' && <Flows c={c} />}
      {(page === 'tree' || page === 'agents') && (
        <Tasks key={page + c.run} c={c} agents={page === 'agents'} />
      )}
      {page === 'results' && <Results {...props} />}
      {['tree', 'agents', 'execution'].includes(page) && (
        <footer>
          <button type="button" onClick={() => c.open('organization')}>
            {en ? 'OWA records' : 'OWA 原始记录'}
            <Icon name="arrow" />
          </button>
        </footer>
      )}
    </div>
  );
}

export function Details({
  c,
  target,
  tools,
  close,
}: {
  c: Board;
  target: Focus;
  tools: Tools;
  close: () => void;
}) {
  const { run, session, task } = target;
  const { en } = c;
  const [selected, select] = useState(target.tab ?? 0);
  const summary = usePage(c, { action: 'overview', run, session });
  const w = summary.data?.items[0];
  const chatOnly = !!w && !task && w.mode !== 'build' && !w.tasks.total && !w.workers && !w.proofs;
  const resume = chatOnly && interrupted(w) && !w.attention;
  const visibleTab = (index: number) => !chatOnly || index < 2 || index === 5;
  const tab = visibleTab(selected) ? selected : 0;
  const tasks = usePage(
    c,
    { action: 'tasks', run, session, ...(task ? { task } : {}) },
    !!task || (!chatOnly && (tab === 2 || tab === 3)),
  );
  const row = tasks.data?.items[0];
  const tabs = en
    ? ['Summary', 'Timeline', 'Dependencies', 'Assignment', 'Evidence', 'Decision']
    : ['摘要', '时间线', '依赖', '分配', '证据', '决定'];
  return (
    <Modal title={task ? (en ? 'Task details' : '任务详情') : en ? 'Run details' : '运行详情'} close={close}>
      <div className="wb-detail">
        <div className="wb-sub">
          {tabs.map(
            (text, i) =>
              visibleTab(i) && (
                <button type="button" key={text} aria-pressed={tab === i} onClick={() => select(i)}>
                  {text}
                </button>
              ),
          )}
        </div>
        {!w || w.session !== session || w.run !== run ? (
          <Wait en={en} error={summary.data ? 'CONFLICT' : summary.error} />
        ) : (
          <>
            <h3>{title(c, session)}</h3>
            <div className="wrap">
              <Badge state={task ? (row?.state ?? null) : runState(w)} en={en} />
              <small>
                {label(w.mode, en)} · {time(w.updated, en)}
              </small>
            </div>
            {tab === 0 && (
              <>
                {task && row ? (
                  <TaskDetails tab={tab} t={row} c={c} />
                ) : chatOnly ? (
                  <p>
                    {en
                      ? 'This message is for Main. No Worker was assigned.'
                      : '这是发给 Main 的消息，没有派发 Worker 任务。'}
                    {resume &&
                      (en
                        ? ' Return to the message to recover your question or continue from a saved excerpt.'
                        : ' 回到原消息可恢复问题，有回复片段时还可从断点继续。')}
                  </p>
                ) : (
                  <p>
                    {en ? 'Tasks' : '任务'} {w.tasks.completed}/{w.tasks.total} · Worker {w.workers} ·{' '}
                    {label(w.current?.profile ?? 'main', en)}
                  </p>
                )}
                {w.block && (
                  <p className="warning">
                    {en ? 'Blocked by' : '阻塞原因'} · {label(w.block, en)}
                  </p>
                )}
                <details>
                  <summary>{en ? 'Source IDs' : '来源编号'}</summary>
                  <p>
                    {en ? 'Session' : '会话'} · {session}
                  </p>
                  <p>
                    {en ? 'Run' : '运行'} · {run}
                  </p>
                </details>
              </>
            )}
            {tab === 1 && <ActivityFeed c={c} source={run} {...(task ? { task } : {})} />}
            {(tab === 2 || tab === 3) &&
              (!tasks.data ? (
                <Wait en={en} error={tasks.error} />
              ) : !row ? (
                <p>{en ? 'Assignment or dependency not synced.' : '分配或依赖未同步。'}</p>
              ) : task ? (
                <TaskDetails t={row} c={c} tab={tab} />
              ) : (
                <>
                  {tasks.data.items.map((t) => (
                    <button
                      type="button"
                      className="wb-row"
                      key={t.id}
                      onClick={() => c.inspect({ run, session, task: t.id, tab })}
                    >
                      <span>
                        {label(t.profile, en)} · {short(t.id)}
                        <small>
                          {en ? 'Attempts' : '尝试'} {t.attempts} · {en ? 'Dependencies' : '前置依赖'}{' '}
                          {t.requires?.length ?? '—'}
                        </small>
                      </span>
                      <Badge state={t.state} en={en} />
                    </button>
                  ))}
                  <Pager page={tasks} en={en} />
                </>
              ))}
            {tab === 4 && (
              <>
                {row && (
                  <p>
                    {en ? 'Task checks' : '任务检查'} {row.checks} · {en ? 'Evidence' : '证据'} {row.proofs}
                  </p>
                )}
                <p>
                  {en ? 'Run receipts' : '运行证明'} {w.proofs}
                </p>
                {w.mode === 'build' && <ToolObservation key={run + c.epoch} tools={tools} run={run} />}
                {w.result && <ResultLine c={c} w={w} />}
              </>
            )}
            {tab === 5 && (
              <>
                {w.attention ? (
                  <>
                    <p>{attention(w, en)}</p>
                    <button type="button" className="primary" onClick={() => c.open(nextPage(w), w)}>
                      {w.attention === 'inspect'
                        ? en
                          ? 'Inspect original'
                          : '核查原操作'
                        : en
                          ? 'Review scope'
                          : '查看影响范围'}
                    </button>
                  </>
                ) : (
                  <p>{en ? 'No decision requested.' : '当前无需决定。'}</p>
                )}
              </>
            )}
            <footer>
              <button
                type="button"
                className={resume ? 'primary' : 'outline'}
                onClick={() => c.open('chat', w)}
              >
                {resume ? (en ? 'Continue in chat' : '回到会话继续') : en ? 'Source chat' : '来源会话'}
              </button>
              {!chatOnly && (
                <button type="button" className="outline" onClick={() => c.open('tree', w)}>
                  {en ? 'Task tree' : '任务树'}
                </button>
              )}
              {w.result && (
                <button type="button" className="outline" onClick={() => c.open('results', w)}>
                  {en ? 'Results' : '成果证据'}
                </button>
              )}
            </footer>
          </>
        )}
      </div>
    </Modal>
  );
}
