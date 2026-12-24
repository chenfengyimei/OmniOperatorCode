import type { ThreadPage, WebCommand } from '@omnioperator/wb-contracts';
import { useRef, useState } from 'react';
import { key, NotSent, type Tools } from './channel.js';
import { bindWrite, recoverIntent } from './intent.js';
import { Icon } from './ui.js';

type Decision = Extract<WebCommand, { action: 'decideBudget' }>;

// Keep the composer usable while Main waits. An uncertain response may only
// be checked against the original key, never resubmitted as a new decision.
export function BudgetRequest({
  session,
  offer,
  tools,
}: {
  session: string;
  offer: NonNullable<ThreadPage['budgetRequest']>;
  tools: Tools;
}) {
  const { lang: en, request, refresh, error, project } = tools;
  const locked = useRef(false);
  const [busy, wait] = useState(false);
  const [uncertain, review] = useState<Decision>();
  async function decide(decision?: Decision['decision']) {
    if (locked.current || !tools.allow('work')) return;
    const command: Decision | undefined =
      uncertain ??
      (decision && {
        action: 'decideBudget',
        key: key(),
        session,
        run: offer.run,
        revision: offer.revision,
        decision,
      });
    if (!command) return;
    const binding = bindWrite(project, command);
    locked.current = true;
    wait(true);
    try {
      if (!uncertain) {
        try {
          const result = await request<{ id: string; revision: number }>(command);
          if (result.id === offer.run && result.revision === offer.revision + 1) return;
        } catch (e) {
          if (e instanceof NotSent) throw e;
        }
      }
      review(command);
      const receipt = await recoverIntent(request, command, binding);
      if (!receipt) throw Error('REVIEW');
      if (receipt.state === 'declined') {
        review(undefined);
        throw Error(receipt.reason ?? 'CONFLICT');
      }
      if (
        receipt.state !== 'accepted' ||
        receipt.reference !== offer.run ||
        receipt.revision !== offer.revision + 1
      )
        throw Error('REVIEW');
    } catch (e) {
      locked.current = false;
      wait(false);
      error(e);
    } finally {
      refresh();
    }
  }
  const time = new Date(offer.expires).toLocaleTimeString(en ? 'en-GB' : 'zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const title = en ? 'Main requests more Workers' : 'Main 申请提升并发预算';
  return (
    <section className="budget-request" aria-label={title} aria-live="polite" aria-busy={busy}>
      <div className="budget-title">
        <Icon name="meter" />
        <b>{title}</b>
        <strong>
          {offer.current} → {offer.requested} {en ? 'Workers' : '个 Worker'}
        </strong>
      </div>
      <p>
        {en
          ? 'Main can work on ' +
            offer.files.length +
            ' independent modules in parallel. Only this task changes. Request, token and cost limits stay the same.'
          : '本轮有 ' +
            offer.files.length +
            ' 个模块可并行开发。提额仅对本轮有效，不增加请求次数、Token 或费用上限。'}
      </p>
      <div className="budget-files">
        {offer.files.map((file) => (
          <code key={file} title={file}>
            {file}
          </code>
        ))}
      </div>
      <div className="budget-actions">
        <small>
          {en
            ? 'Decline or skip until ' + time + ' to run in batches.'
            : '拒绝或 ' + time + ' 前未处理，将按原上限分批执行。'}
        </small>
        {uncertain ? (
          <button type="button" disabled={busy} onClick={() => void decide()}>
            {en ? 'Check decision' : '核对决定'}
          </button>
        ) : (
          <div className="wrap">
            <button type="button" className="outline" disabled={busy} onClick={() => void decide('decline')}>
              {en ? 'Decline and batch' : '拒绝，分批执行'}
            </button>
            <button type="button" className="primary" disabled={busy} onClick={() => void decide('approve')}>
              {en ? 'Approve once' : '同意本轮提额'}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
