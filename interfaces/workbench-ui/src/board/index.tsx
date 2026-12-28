import { type ReactNode, useRef, useState } from 'react';
import type { Access, ChangeAnchor, Channel, Tools } from '../channel.js';
import { ReviewPane } from '../review-pane.js';
import { engineeringMode } from '@omnioperator/workbench-client';
import { ToolObservation } from '../observations.js';
import type { useDelivery } from '../receipt.js';
import { interrupted } from '../turn-recovery.js';
import { Icon, Modal } from '../ui.js';
import {
  Badge,
  type Board,
  type Focus,
  label,
  modeLabel,
  Pager,
  sections,
  time,
  title,
  usePage,
  Wait,
} from './data.js';
import { Flows, TaskDetails } from './execution.js';
import { Overview, ResultLine, Team } from './home.js';
import { taskName, workStatus } from './progress.js';
import { Decision, Tasks } from './tasks.js';
import { ActivityFeed } from './timeline.js';

type Props = {
  c: Board;
  tools: Tools;
  delivery: ReturnType<typeof useDelivery>;
  attach: (anchor: ChangeAnchor, origin: string) => boolean;
};
export function Results({ c, tools, delivery, attach, actions }: Props & { actions?: ReactNode }) {
  const { en, session, run } = c;
  const list = usePage(c, { action: 'overview', scope: 'results' });
  const selected = usePage(c, { action: 'overview', session, run }, !!run && !!session);
  const [deliveryRun, openDelivery] = useState('');
  const close = useRef<HTMLButtonElement>(null);
  const w = selected.data?.items.find((w) => w.run === run && w.session === session);
  const r = w?.result;
  const blocked = !w || w.attention === 'inspect' || r?.proof === 'unknown' || r?.proof === 'stale';
  const browse = (
    <button type="button" onClick={() => c.open('files')}>
      <Icon name="folder" />
      {en ? 'Browse source' : '浏览源码'}
    </button>
  );
  if (w && r)
    return (
      <ReviewPane
        key={w.run}
        session={w.session}
        tools={tools}
        closeInspector={close}
        run={w.run}
        delivery={delivery}
        attach={attach}
        epoch={c.epoch}
        readOnly={!!blocked}
        navigation={{
          actions,
          delivery: { open: deliveryRun === run, set: (on) => openDelivery(on ? run : '') },
          history: (
            <>
              <button type="button" onClick={() => c.open('results')}>
                <Icon name="history" />
                {en ? 'Change history' : '修改记录'}
              </button>
              {browse}
              <button type="button" onClick={() => c.open('chat', w)}>
                <Icon name="chat" />
                {en ? 'Source chat' : '来源会话'}
              </button>
              <button type="button" onClick={() => c.inspect(w)}>
                <Icon name="info" />
                {en ? 'Request details' : '请求详情'}
              </button>
            </>
          ),
        }}
        info={
          <>
            <div className="wb-chain">
              <b>
                {title(c, w.session)} · {time(w.created, en)}
              </b>
              <span>
                {r.files} {en ? 'changed files' : '个文件有改动'}
              </span>
              <span>
                {r.tests} {en ? 'tests' : '项测试'}
              </span>
              <span>
                {en ? 'Recheck' : '复验'} · {label(r.proof, en)}
              </span>
              <span>
                {en ? 'Delivery' : '交付'} ·{' '}
                {r.delivery ? label(r.delivery, en) : en ? 'No receipt' : '暂未写回'}
              </span>
            </div>
            <div className="wrap">
              <button type="button" ref={close} onClick={() => c.open('chat', w)}>
                {en ? 'Source chat' : '来源会话'}
              </button>
              <button type="button" onClick={() => c.inspect(w)}>
                {en ? 'Request details' : '请求详情'}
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
          </>
        }
      />
    );
  return (
    <>
      {actions}
      <div className="wb-card">
        <header className="wrap">
          <h2>{en ? 'Code & results' : '代码与成果'}</h2>
          <span className="spacer" />
          {browse}
        </header>
        {run && !selected.data && <Wait en={en} error={selected.error} />}
        <h3>{en ? 'Change history' : '修改记录'}</h3>
        {list.data ? (
          list.data.items.length ? (
            list.data.items.map((w) => <ResultLine key={w.run} w={w} c={c} />)
          ) : (
            <div className="wb-empty">
              <Icon name="diff" size={28} />
              <b>{en ? 'No changes yet' : '暂无修改'}</b>
              <span>
                {en
                  ? 'Start a Super or Work request to review changes and checks here.'
                  : '用 Super 或 Work 开发后，可在这里查看文件改动和测试结果。'}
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
    </>
  );
}
export function Workspace(props: Props & { channel: Channel; access: Access }) {
  const { c, channel, access } = props;
  const { page, en } = c;
  return (
    <div className="wb-content">
      {page !== 'team' && (
        <div className="wb-navigation">
          <nav className="wb-tabs" aria-label={en ? 'Workbench views' : '工作台视图'}>
            {sections.map(([key, icon, zh, eng]) => (
              <button
                type="button"
                key={key}
                onClick={() => c.open(key)}
                onPointerDown={(event) => event.currentTarget.blur()}
                aria-current={key === page ? 'page' : undefined}
              >
                <Icon name={icon} />
                {en ? eng : zh}
              </button>
            ))}
          </nav>
          <div className="wb-utilities">
            <button
              type="button"
              onClick={() => c.open('collaboration')}
              onPointerDown={(event) => event.currentTarget.blur()}
            >
              <Icon name="arcs" size={15} />
              {en ? 'Collaboration' : '协作'}
            </button>
            <button
              type="button"
              onClick={() => c.open('recovery')}
              onPointerDown={(event) => event.currentTarget.blur()}
            >
              <Icon name="history" size={15} />
              {en ? 'Recovery' : '核查与恢复'}
            </button>
          </div>
        </div>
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
  const { en } = c;
  return (
    <Modal
      title={target.task ? (en ? 'Task details' : '任务详情') : en ? 'Request details' : '请求详情'}
      close={close}
    >
      <DetailContent c={c} target={target} tools={tools} />
    </Modal>
  );
}

export function DetailContent({ c, target, tools }: { c: Board; target: Focus; tools: Tools }) {
  const { run, session, task } = target;
  const { en } = c;
  const [selected, select] = useState(target.tab ?? 0);
  const summary = usePage(c, { action: 'overview', run, session });
  const w = summary.data?.items[0];
  const chatOnly = !!w && !task && !engineeringMode(w.mode) && !w.tasks.total && !w.workers && !w.proofs;
  const resume = chatOnly && interrupted(w) && !w.attention;
  const visibleTab = (index: number) => !chatOnly || index < 2 || index === 5;
  const tab = visibleTab(selected) ? selected : 0;
  const tasks = usePage(
    c,
    { action: 'tasks', run, session, ...(task ? { task } : {}) },
    !!task || (!chatOnly && (tab === 2 || tab === 3)),
  );
  const row = tasks.data?.items.find(
    (item) => item.run === run && item.session === session && (!task || item.id === task),
  );
  const tabs = en
    ? ['Summary', 'Timeline', 'Prerequisites', 'Team', 'Checks', 'Decision']
    : ['摘要', '时间线', '依赖', '分工', '检查', '决定'];
  return (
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
            <Badge state={task ? (row?.state ?? null) : workStatus(w, undefined, c.overview)} en={en} />
            <small>
              {modeLabel(w.mode, en)} · {time(w.updated, en)}
            </small>
          </div>
          {tab === 0 && (
            <>
              {task ? (
                row ? (
                  <TaskDetails tab={tab} t={row} c={c} />
                ) : (
                  <Wait en={en} error={tasks.data ? 'CONFLICT' : tasks.error} />
                )
              ) : chatOnly ? (
                <p>
                  {en ? 'Chat only. No development tasks or tools.' : 'Chat 只负责对话，没有派工或调用工具。'}
                  {resume &&
                    (en
                      ? ' Return to the message to recover your question or continue from a saved excerpt.'
                      : ' 回到原消息可恢复问题，有回复片段时还可从断点继续。')}
                </p>
              ) : (
                <p>
                  {en ? 'Completed' : '已完成'} {w.tasks.completed}/{w.tasks.total} {en ? 'tasks' : '项任务'}
                  {w.current && ' · ' + taskName(w.current.profile, en)}
                </p>
              )}
              {w.block && (
                <p className="warning">
                  {en ? 'Blocked by' : '阻塞原因'} · {label(w.block, en)}
                </p>
              )}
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
                      {taskName(t.profile, en, t.stream)}
                      <small>
                        {en ? 'Prerequisites' : '前置任务'} {t.requires?.length ?? '—'}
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
                {en ? 'Recorded checks' : '已记录的检查'} {w.proofs}
              </p>
              {engineeringMode(w.mode) && <ToolObservation key={run + c.epoch} tools={tools} run={run} />}
              {w.result && <ResultLine c={c} w={w} />}
            </>
          )}
          {tab === 5 && (
            <>
              {w.attention ? (
                <Decision c={c} w={w} />
              ) : (
                <p>{en ? 'No decision requested.' : '当前无需决定。'}</p>
              )}
            </>
          )}
          <footer>
            <button
              type="button"
              className={resume ? 'primary' : 'outline'}
              onClick={() => (resume && c.reply ? c.reply(w) : c.open('chat', w))}
            >
              {resume ? (en ? 'Continue in chat' : '回到会话继续') : en ? 'Source chat' : '来源会话'}
            </button>
            {!chatOnly && (
              <button type="button" className="outline" onClick={() => c.open('tree', w)}>
                {en ? 'Task progress' : '任务进度'}
              </button>
            )}
            {w.result && (
              <button type="button" className="outline" onClick={() => c.open('results', w)}>
                {en ? 'Review changes' : '查看改动'}
              </button>
            )}
          </footer>
        </>
      )}
    </div>
  );
}
