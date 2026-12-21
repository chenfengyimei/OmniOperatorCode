import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Tools } from './channel.js';
import { matchesInspection, type Ticket } from './intent.js';
import { Status } from './ui.js';
import { TicketSummary } from './review-summary.js';

// Re-render an open confirmation at its deadline. The host still decides
// against its own clock, digest, original proof and current working tree.
export function useDeadline(at?: number) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!at) return;
    let timeout: number;
    function check(end: number) {
      const left = end - Date.now();
      if (left <= 0) tick((n) => n + 1);
      else timeout = window.setTimeout(() => check(end), Math.min(left, 2147483647));
    }
    check(at);
    return () => window.clearTimeout(timeout);
  }, [at]);
  return at !== undefined && at <= Date.now();
}

export function unresolved(t: Ticket) {
  return t.state === 'writing' || t.state === 'review';
}

// This component only reads the ticket. In particular, an older intent
// never exposes approval, retry, undo or settlement controls.
export function InspectTicket({ tools, id, original }: { tools: Tools; id: string; original?: Ticket }) {
  const { request, lang: en, project, refresh } = tools;
  const [record, show] = useState<Ticket | 'reading' | 'unverified'>();
  const expired = useDeadline(
    !original && typeof record === 'object' && record.state === 'pending' ? record.expires : undefined,
  );
  const sequence = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = trigger.current;
    if (record && button && button === document.activeElement) {
      button.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
  }, [record]);
  useLayoutEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  async function inspect() {
    const visit = ++sequence.current;
    show('reading');
    try {
      const result = await request<Ticket>({ action: 'ticket', ticket: id });
      const matches = await matchesInspection(result, project, id, original);
      if (visit !== sequence.current) return;
      if (!matches) {
        show('unverified');
        return;
      }
      if (original && result.state !== original.state && !(unresolved(original) && unresolved(result))) {
        show('unverified');
        refresh();
        return;
      }
      show(result);
    } catch {
      if (visit === sequence.current) show('unverified');
    }
  }
  return (
    <>
      <button ref={trigger} className="receipt-check" type="button" onClick={() => void inspect()}>
        {original
          ? en
            ? 'Inspect receipt'
            : '按原单据核查'
          : en
            ? 'Inspect linked receipt'
            : '核查关联单据'}
      </button>
      {record === 'reading' ? (
        <p role="status">{en ? 'Checking receipt…' : '正在核查单据…'}</p>
      ) : record === 'unverified' ? (
        <p role="status" className="warning" data-testid="receipt-unconfirmed">
          {en
            ? 'Receipt could not be verified. Check the original locally before taking action.'
            : '单据未能核实。请先在本机核对原单，不要重发。'}
        </p>
      ) : (
        record && (
          <>
            {!original && (
              <p role="status">
                {en ? 'Current receipt status' : '单据当前状态'}{' '}
                <Status en={en} state={unresolved(record) ? 'review' : expired ? 'expired' : record.state} />
              </p>
            )}
            {!original && unresolved(record) && (
              <p className="warning">
                {en
                  ? 'Outcome unknown. Check the original locally. Do not repeat the operation.'
                  : '效果未确认，请在本机核实原单，勿重复操作。'}
              </p>
            )}
            <div data-verified-ticket={record.id}>
              <TicketSummary ticket={record} en={en} />
            </div>
          </>
        )
      )}
    </>
  );
}
