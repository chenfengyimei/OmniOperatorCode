import type { ModelScope } from '@omnioperator/wb-contracts';
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type Board, type Link, title } from './board/data.js';
import { InterruptedTurns } from './board/home.js';
import type { Page, Tools } from './channel.js';
import { type Approval, checkedScope } from './chat-approval.js';
import { type RecentPage, type Ticket, validRecent } from './intent.js';
import { engineeringMode } from '@omnioperator/workbench-client';
import { BudgetView } from './privacy.js';
import type { useApprovalDecisions } from './receipt.js';
import { RecentIntents } from './recent.js';
import { requestText } from './request-text.js';
import { ApprovalScope, WorkSummary } from './review-summary.js';
import { Confirm, Status, when } from './ui.js';
import { type Delivery, DeliveryNotice, TicketView } from './review-pane.js';

export function Inbox({
  tools,
  epoch,
  decisions,
  returnToChat,
  initial = 0,
  cursor,
  source,
}: {
  initial?: number;
  cursor: number;
  source: (run: string) => ReactNode;
  tools: Tools;
  epoch: number;
  decisions: ReturnType<typeof useApprovalDecisions>;
  returnToChat: RefObject<HTMLButtonElement | null>;
}) {
  const { request, error, lang: en } = tools;
  const heading = useRef<HTMLHeadingElement>(null);
  const deciding = useRef<string | undefined>(undefined);
  const { revision: version, receipt, entries } = decisions;
  const [verified, preview] = useState<{ scope: ModelScope; version: number; epoch: number }>();
  const scope = verified?.version === version && verified.epoch === epoch ? verified.scope : undefined;
  const [expired, expire] = useState(false);
  const [page, update] = useState<Page<Approval>>(),
    [pos, set] = useState({ after: initial, watermark: cursor });
  useEffect(() => {
    if (!epoch) return;
    let alive = true;
    let timer: number | undefined;
    void request<Page<Approval>>({ action: 'inbox', ...pos })
      .then(async (x) => {
        if (!alive) return;
        update(x);
        preview(undefined);
        expire(false);
        const row = x.items[0];
        if (!row) return;
        const { expires } = row;
        timer = window.setTimeout(
          () => {
            if (alive) expire(true);
          },
          Math.max(0, expires - Date.now()),
        );
        const s = await checkedScope(request, row);
        if (!alive) return;
        preview({ scope: s, version, epoch });
      })
      .catch((e) => {
        if (!alive) return;
        preview(undefined);
        if (pos.after) set({ after: 0, watermark: 0 });
        else error(e);
      });
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [pos, epoch, request, error, version]);
  const synced = page?.cursor === cursor;
  const a = synced ? page.items[0] : undefined;
  useLayoutEffect(() => {
    // The event refresh can arrive before the decision's reply. Only move
    // focus if the submitted card disappeared and the user didn't move away.
    if (!synced || !deciding.current || deciding.current === a?.id) return;
    deciding.current = undefined;
    if (document.activeElement !== document.body || document.hidden) return;
    if (a) {
      // The scroller can still be at the previous card's footer. Native
      // focus scrolling alone can leave the new heading above the viewport.
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    } else returnToChat.current?.focus();
  }, [a, returnToChat, synced]);
  const pending = (
    <>
      {[...entries.values()].map((item) => (
        <div className="wrap warning" key={item.key} data-intent={item.key} role="status">
          <span>
            {item.decision === 'approve' ? (en ? 'Approve once' : '仅批准本次') : en ? 'Reject' : '拒绝'}
            {' · '}
            {item.state === 'sending'
              ? en
                ? 'Sending decision…'
                : '正在提交决定…'
              : en
                ? 'Decision unconfirmed'
                : '决定待核查'}
          </span>
          {item.state !== 'sending' && (
            <button
              type="button"
              data-testid="approval-lookup"
              disabled={item.state === 'checking'}
              onClick={() => void decisions.inspect(item.approval)}
            >
              {en ? 'Check original decision' : '核查原决定'}
            </button>
          )}
        </div>
      ))}
      {receipt && (
        <div className="wrap warning" role="status">
          {en ? 'Decision request' : '决定请求'}
          <Status state={receipt.state} en={en} />
        </div>
      )}
    </>
  );
  if (!a || !page) return pending;
  return (
    <section className="contents">
      {pending}
      <div className="bar">
        <h2 ref={heading} tabIndex={-1}>
          {a.action === 'execute'
            ? en
              ? 'Isolated execution'
              : '隔离执行申请'
            : en
              ? 'Model disclosure'
              : '模型外发申请'}
        </h2>
        <span className="spacer" />
        <button
          type="button"
          disabled={!pos.after}
          onClick={() => set({ after: pos.after - 1, watermark: page.cursor })}
        >
          ←
        </button>
        {pos.after + 1} / {page.total}
        <button
          type="button"
          disabled={page.next === null}
          onClick={() => set({ after: page.next ?? 0, watermark: page.cursor })}
        >
          →
        </button>
      </div>
      {source(a.run)}
      <p className="warning">
        {a.provider} · {a.model} · {en ? 'Expires' : '到期'} {when(a.expires)}
      </p>
      {expired ? (
        <p role="alert" className="warning">
          {en ? 'Approval expired' : '已过期，不能继续审批'}
        </p>
      ) : scope ? (
        <BudgetView scope={scope} en={en} />
      ) : (
        <p role="status">{en ? 'Scope not verified.' : '尚未核实披露和额度。'}</p>
      )}
      <h3>{en ? 'Request text, including referenced context' : '请求正文及引用内容'}</h3>
      <pre>{requestText(a.prompt, en)}</pre>
      <ApprovalScope value={a.scope} en={en} />
      <footer>
        {(['reject', 'approve'] as const).map((decision) => (
          <Confirm
            key={decision + a.id + a.revision + a.digest}
            title={en ? 'Confirm this decision' : '确认本次决定'}
            primary={decision === 'approve'}
            label={decision === 'approve' ? (en ? 'Approve once' : '仅批准本次') : en ? 'Reject' : '拒绝'}
            disabled={
              !a.run ||
              decisions.controlling(a.run) ||
              entries.has(a.id) ||
              !scope ||
              expired ||
              !tools.allow('approval') ||
              a.expires <= Date.now()
            }
            run={async () => {
              if (!scope || Date.now() >= a.expires) {
                expire(true);
                return;
              }
              deciding.current = a.id;
              await decisions.decide(a.run, {
                decision,
                approval: a.id,
                revision: a.revision,
                digest: a.digest,
              });
            }}
          >
            <p>
              {scope?.model?.origin} · {a.model} · {when(a.expires)}
            </p>
            <p>
              {en
                ? 'This decision does not write to your project. Review the candidate separately.'
                : '本次只决定所示请求。候选写回需要单独确认。'}
            </p>
          </Confirm>
        ))}
      </footer>
    </section>
  );
}
type DiagnosticRun = {
  id: string;
  session: string;
  mode: import('./channel.js').Run['mode'];
  state: string;
  reason?: string;
};
type Diagnostics = { checkpoint?: unknown; unresolved?: DiagnosticRun[] };
// Fetch the project-wide handoff summary only when explicitly expanded.
function HandoffSummary({ board, refresh }: { board: Board; refresh: () => void }) {
  const { request, en, cursor, epoch } = board;
  const [open, toggle] = useState(false);
  const [result, set] = useState<{ cursor: number; epoch: number; cases?: unknown }>();
  useEffect(() => {
    if (!open) return;
    let live = true;
    void request<{ cursor: number; cases: unknown }>({ action: 'organization', after: 0 })
      .then((view) => {
        if (live) set(view.cursor === cursor ? { cursor, epoch, cases: view.cases } : { cursor, epoch });
      })
      .catch(() => {
        if (live) set({ cursor, epoch });
      });
    return () => {
      live = false;
    };
  }, [open, cursor, epoch, request]);
  return (
    <details onToggle={(event) => toggle(event.currentTarget.open)}>
      <summary>{en ? 'Interventions and handoff evidence' : '介入、交接与验收事实'}</summary>
      {open &&
        (result?.cursor !== cursor || result.epoch !== epoch ? (
          <p role="status">{en ? 'Syncing…' : '正在同步…'}</p>
        ) : result.cases === undefined ? (
          <p role="alert">
            {en ? 'Handoff records are out of sync.' : '交接记录未同步。'}
            <button type="button" onClick={refresh}>
              {en ? 'Refresh' : '刷新数据'}
            </button>
          </p>
        ) : (
          <WorkSummary value={result.cases} en={en} />
        ))}
    </details>
  );
}

export function Recovery({
  tools,
  epoch,
  delivery,
  openChat,
  board,
  selected,
}: {
  board: Board;
  selected: Link | undefined;
  tools: Tools;
  epoch: number;
  delivery: Delivery;
  openChat: (session: string, run: string) => void;
}) {
  const { trust } = tools.project;
  const revision = delivery.revision;
  type RecoveryPage = RecentPage & { tickets: Ticket[] };
  const [data, set] = useState<
    RecoveryPage & { revision: number; epoch: number; diagnostics: Diagnostics }
  >();
  const { request, error, lang: en } = tools;
  useEffect(() => {
    if (!epoch) return;
    let live = true;
    void Promise.all([
      request<Diagnostics>({ action: 'diagnostics' }),
      request<RecoveryPage>({ action: 'recent', after: 0 }),
    ])
      .then(([diagnostics, v]) => {
        if (!live) return;
        if (!validRecent(v, 0, trust) || !Array.isArray(v.tickets)) throw Error('REVIEW');
        if (!diagnostics || typeof diagnostics !== 'object' || !Array.isArray(diagnostics.unresolved))
          throw Error('REVIEW');
        set({ ...v, diagnostics, revision, epoch });
      })
      .catch((reason) => {
        if (live) error(reason);
      });
    return () => {
      live = false;
    };
  }, [epoch, request, error, revision, trust]);
  const unresolved =
    data?.diagnostics.unresolved?.filter((r) => engineeringMode(r.mode) || !board.recovery) ?? [];
  return (
    <section className="contents">
      <h2>{en ? 'Verification & recovery' : '核查与恢复'}</h2>
      <p>
        {en
          ? 'Check the original receipt after a disconnect. Resolve uncertain results locally.'
          : '断线后按原单据核查。未知效果请在本机核销，避免重复操作。'}
      </p>
      <DeliveryNotice delivery={delivery} en={en} />
      {selected && (
        <div className="wrap">
          <button type="button" className="primary" onClick={() => board.inspect(selected)}>
            {en ? 'Inspect original run' : '查看原运行记录'}
          </button>
          <button type="button" className="outline" onClick={() => openChat(selected.session, selected.run)}>
            {en ? 'Open source chat' : '定位原消息'}
          </button>
        </div>
      )}
      {!!unresolved.length && (
        <section className="recovery-runs">
          <h3>{en ? 'Runs to check' : '待核查的运行'}</h3>
          {unresolved.map((item) => (
            <div className="wb-row" key={item.id}>
              <span>
                <b>
                  {engineeringMode(item.mode)
                    ? en
                      ? 'Build outcome unconfirmed'
                      : '工程结果待核查'
                    : en
                      ? 'Reply interrupted'
                      : '回复中断'}
                </b>
                <small>{title(board, item.session)}</small>
              </span>
              <button type="button" className="outline" onClick={() => openChat(item.session, item.id)}>
                {en ? 'Open source chat' : '定位原消息'}
              </button>
            </div>
          ))}
        </section>
      )}
      <HandoffSummary board={board} refresh={tools.refresh} />
      {board.recovery && <InterruptedTurns c={board} />}
      {data?.tickets.map((t) => (
        <TicketView
          tools={tools}
          key={t.id + t.state}
          delivery={delivery}
          stale={data.revision !== revision || data.epoch !== epoch}
          ticket={t}
          epoch={epoch}
        />
      ))}
      {data?.diagnostics && (
        <p className="muted">
          {data.diagnostics.checkpoint
            ? en
              ? 'Local recovery checkpoint available.'
              : '已保存本地恢复点。'
            : en
              ? 'No saved recovery checkpoint.'
              : '暂时没有可用的本地恢复点。'}
        </p>
      )}
      {data && data.epoch === epoch && data.revision === revision && (
        <RecentIntents key={epoch + '/' + revision} initial={data} tools={tools} />
      )}
    </section>
  );
}
