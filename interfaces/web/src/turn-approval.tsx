import { useEffect, useEffectEvent, useState } from 'react';
import type { Run, Tools } from './channel.js';
import { canApproveSubmission, type Grant, readTurnApproval } from './chat-approval.js';
import { BudgetView } from './privacy.js';
import type { useApprovalDecisions } from './receipt.js';
import { useDeadline } from './ticket.js';
import { ApprovalScope } from './review-summary.js';
import { requestText } from './request-text.js';
import { format, Icon } from './ui.js';

type Decisions = ReturnType<typeof useApprovalDecisions>;
type Verified = Awaited<ReturnType<typeof readTurnApproval>>;

export function TurnApproval({
  tools,
  run,
  cursor,
  epoch,
  decisions,
  grant,
}: {
  tools: Tools;
  run: Run;
  cursor: number;
  epoch: number;
  decisions: Decisions;
  grant: Grant | undefined;
}) {
  const { request, lang: en, project } = tools;
  const version = `${epoch}/${cursor}/${decisions.revision}/${run.revision}`;
  const [loaded, set] = useState<{ version: string; result?: Verified }>();
  const [expanded, expand] = useState<string>();
  const current = loaded?.version === version ? loaded : undefined;
  const verified = current?.result;
  const row = verified?.row;
  const expired = useDeadline(row?.expires);
  const pending = decisions.pendingRun(run.id);
  const blocked = !tools.allow('approval') || decisions.controlling(run.id) || pending || expired;
  const { id } = run;
  useEffect(() => {
    let live = true;
    void readTurnApproval(request, project, run, cursor).then(
      (result) => {
        if (live) set({ version, result });
      },
      () => {
        if (live) set({ version });
      },
    );
    return () => {
      live = false;
    };
  }, [request, project, run, cursor, version]);
  function decide(decision: 'reject' | 'approve') {
    if (!row || blocked || document.hidden || row.expires <= Date.now()) return;
    // An attempt consumes the one-shot instruction, including a failed dispatch.
    grant?.runs.delete(id);
    void decisions.decide(id, { approval: row.id, digest: row.digest, revision: row.revision, decision });
  }
  const apply = useEffectEvent((original: Grant, check: Verified) => {
    if (original !== grant || verified !== check || !original.runs.has(id) || !tools.allow('work')) return;
    decide('approve');
  });
  const awaiting = grant?.runs.get(id);
  useEffect(() => {
    if (!grant || !awaiting || !verified || blocked) return;
    let live = true;
    void canApproveSubmission(request, grant, run, verified).then(
      (ok) => {
        if (live && ok) apply(grant, verified);
      },
      () => {
        /* A missing or stale receipt leaves the decision with the user. */
      },
    );
    return () => {
      live = false;
    };
  }, [grant, awaiting, verified, blocked, run, request]);
  if (!verified || !row)
    return (
      <div role="status" className="approval-sync">
        <Icon name="shield" size={16} />
        {current ? (
          <>
            {en ? 'Approval changed. Check again.' : '审批状态已变更，请重新核对。'}
            <button type="button" className="outline" onClick={tools.refresh}>
              {en ? 'Refresh' : '重新核对'}
            </button>
          </>
        ) : en ? (
          'Checking approval…'
        ) : (
          '正在核对审批范围…'
        )}
      </div>
    );
  const { scope } = verified;
  const build = row.action === 'execute';
  const create =
    build &&
    row.scope &&
    typeof row.scope === 'object' &&
    'create' in row.scope &&
    typeof row.scope.create === 'string'
      ? row.scope.create
      : undefined;
  const includesReference = /\[(Source|Diff) reference /i.test(row.prompt);
  const count = format(Array.from(row.prompt).length);
  return (
    <section className="turn-approval" aria-label={en ? 'Approval request' : '审批请求'} aria-busy={pending}>
      <div className="approval-strip">
        <Icon name="shield" size={16} />
        <strong>
          {build
            ? en
              ? 'Allow isolated execution?'
              : '允许在隔离环境中执行？'
            : en
              ? 'Send to this model?'
              : '允许发送给外部模型？'}
        </strong>
        <small>
          {expired
            ? en
              ? 'Expired'
              : '已过期'
            : (en ? 'Expires ' : '有效至 ') +
              new Date(row.expires).toLocaleTimeString(en ? 'en' : 'zh-CN', {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              })}
        </small>
      </div>
      <div className="approval-body">
        <b>{row.model}</b>
        {build && (
          <span>
            {run.mode === 'work'
              ? en
                ? ' · Work edits here'
                : ' · Work 在当前会话直接执行'
              : en
                ? ' · Super delegates to Work'
                : ' · Super 由主会话派工'}
          </span>
        )}
        <span> · {scope.model?.origin}</span>
        <p>
          {en ? `Request · ${count} characters` : `请求正文 ${count} 字符`}
          {includesReference
            ? en
              ? ' · Includes file references'
              : ' · 含文件引用'
            : scope.approval?.contextUnits
              ? en
                ? ' · Includes history or instructions'
                : ' · 含历史对话或指令'
              : en
                ? ' · Current message only'
                : ' · 仅本条消息'}
        </p>
        {build && (
          <p>
            {create ? (
              <>
                {en ? 'Create and check ' : '在隔离环境中创建并检查 '}
                <code>{create}</code>
                {en
                  ? ' in isolation. Saving to the project requires your confirmation.'
                  : '，写回项目时还需你确认。'}
              </>
            ) : en ? (
              'Allows file access and isolated tests. Applying changes needs separate approval.'
            ) : (
              '允许按清单访问文件和运行隔离测试，写回项目需单独确认。'
            )}
          </p>
        )}
        <details
          key={row.id + row.digest}
          open={expanded === row.digest}
          onToggle={(e) => expand(e.currentTarget.open ? row.digest : undefined)}
        >
          <summary>{en ? 'Review scope and budget' : '查看审批范围与额度'}</summary>
          <div className="approval-details">
            <BudgetView scope={scope} en={en} />
            <strong>{en ? 'Request and context' : '请求正文与上下文'}</strong>
            <pre>{requestText(row.prompt, en)}</pre>
            <ApprovalScope value={row.scope} en={en} />
          </div>
        </details>
      </div>
      <footer>
        <small role="status">
          {expired
            ? en
              ? 'Request expired'
              : '已过期，不能继续审批'
            : pending
              ? en
                ? 'Checking decision…'
                : '正在核对决定…'
              : null}
        </small>
        <button type="button" className="outline" disabled={blocked} onClick={() => decide('reject')}>
          {en ? 'Reject' : '拒绝'}
        </button>
        <button type="button" className="primary" disabled={blocked} onClick={() => decide('approve')}>
          {en ? 'Approve once' : '仅批准本次'}
        </button>
      </footer>
    </section>
  );
}
