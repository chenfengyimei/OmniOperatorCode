import { useEffect, useEffectEvent, useState } from 'react';
import type { Run, Tools } from './channel.js';
import { canApproveSubmission, type Grant, readTurnApproval } from './chat-approval.js';
import { BudgetView } from './privacy.js';
import type { useApprovalDecisions } from './receipt.js';
import { requestText } from './request-text.js';
import { ApprovalScope } from './review-summary.js';
import { useDeadline } from './ticket.js';
import { format, Icon } from './ui.js';

type Decisions = ReturnType<typeof useApprovalDecisions>;
type Verified = Awaited<ReturnType<typeof readTurnApproval>>;

export function TurnApproval({
  tools,
  run,
  cursor,
  epoch,
  decisions,
  projectResults,
  grant,
}: {
  tools: Tools;
  run: Run;
  cursor: number;
  epoch: number;
  decisions: Decisions;
  projectResults: boolean;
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
  function decide(decision: 'reject' | 'approve', automatic?: number) {
    if (!row || blocked || document.hidden || row.expires <= Date.now()) return;
    // An attempt consumes the one-shot instruction, including a failed dispatch.
    grant?.runs.delete(id);
    void decisions.decide(id, {
      approval: row.id,
      digest: row.digest,
      revision: row.revision,
      decision,
      ...(automatic && { automatic }),
      ...(decision === 'approve' &&
        projectResults &&
        run.delivery === 'ask' &&
        !observe && { saveToProject: true as const }),
    });
  }
  const apply = useEffectEvent((original: Grant, check: Verified) => {
    if (original !== grant || verified !== check || !original.runs.has(id) || !tools.allow('work')) return;
    if (original.permissionRevision) decide('approve', original.permissionRevision);
  });
  const awaiting = grant?.runs.get(id);
  useEffect(() => {
    if (run.delivery || !grant || !awaiting || !verified || blocked) return;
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
  const details =
    row.scope && typeof row.scope === 'object' ? (row.scope as Record<string, unknown>) : undefined;
  const lines = details?.['lines'];
  const inspect = details?.['inspect'] === true;
  const inputs = inspect && Array.isArray(details?.['files']) ? details['files'].join('、') : '';
  const observe =
    build &&
    !inspect &&
    Array.isArray(details?.['writable']) &&
    details['writable'].length === 0 &&
    !create &&
    !details['createRoots'] &&
    !details['createFiles'];
  const save = projectResults && run.delivery === 'ask' && build && !inspect && !observe;
  const created = Array.isArray(details?.['createFiles']) ? details['createFiles'] : create ? [create] : [];
  const targets = Array.isArray(details?.['writable'])
    ? details['writable'].filter((f) => !created.includes(f)).join(en ? ', ' : '、')
    : '';
  const paths = (
    <>
      {!!created.length && (
        <>
          {en ? 'Create ' : '新建 '}
          <code>{created.join(en ? ', ' : '、')}</code>
        </>
      )}
      {targets && (
        <>
          {created.length ? ' · ' : ''}
          {en ? 'Edit ' : '修改 '}
          <code>{targets}</code>
        </>
      )}
    </>
  );
  const roots = Array.isArray(details?.['createRoots']) ? details['createRoots'] : [];

  const context = row.prompt.slice(0, scope.approval?.contextUnits ?? 0);
  const includesReference = /\[(Source|Diff) reference /i.test(row.prompt);
  const count = format(Array.from(row.prompt).length);
  return (
    <section className="turn-approval" aria-label={en ? 'Approval request' : '审批请求'} aria-busy={pending}>
      <div className="approval-strip">
        <Icon name="shield" size={16} />
        <strong>
          {save
            ? en
              ? 'Allow changes and save to this project?'
              : '允许本次修改并保存到当前项目？'
            : inspect
              ? en
                ? 'Allow read-only analysis?'
                : '允许只读分析？'
              : build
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
        {save ? (
          <p>
            {paths}
            {typeof lines === 'number' &&
              (en ? ' (' + lines + ' nonblank lines)' : '（' + lines + ' 行非空文本）')}
            <br />
            {en ? 'Share the request and relevant content with ' : '向所选模型发送本次需求和相关内容 · '}
            {row.model} · {scope.model?.origin}
          </p>
        ) : (
          <>
            <b>{row.model}</b>
            {inspect && (
              <p>
                {en
                  ? 'Send only these files and this message to the selected model. Long files may be excerpted. No execution or changes.'
                  : '本轮只向所选模型发送以下文件和当前消息，长文件可能只发送首尾摘录。不执行程序、不修改项目。'}{' '}
                {inputs}
              </p>
            )}
            {build && !inspect && (
              <span>
                {run.mode === 'work'
                  ? en
                    ? ' · Work runs here'
                    : ' · Work 在当前会话直接执行'
                  : en
                    ? ' · Super delegates to Work'
                    : ' · Super 由主会话派工'}
              </span>
            )}
            <span> · {scope.model?.origin}</span>
            {context.includes('Approved delegation tools and external snapshot') &&
              context.includes('"delegation":"create-v1"') && (
                <p>
                  {en
                    ? 'Main can manage sources and subscriptions. Each delegated setup uses a separate Worker request to this model and counts toward project usage.'
                    : 'Main 可管理信息源和订阅。每次委托 Worker 配置都会单独请求当前模型，计入项目用量。'}
                </p>
              )}
            <p>
              {en ? `Request · ${count} characters` : `请求正文 ${count} 字符`}
              {inspect
                ? en
                  ? ' · Includes the listed snapshots'
                  : ' · 含上述文件快照'
                : includesReference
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
            {build && !inspect && (
              <p>
                {observe ? (
                  en ? (
                    'Runs in a disposable copy. The model receives the result. No project files will be changed.'
                  ) : (
                    '在隔离副本中执行，结果会返回给模型。不会修改项目文件。'
                  )
                ) : create ? (
                  <>
                    {paths}
                    {typeof lines === 'number' &&
                      (en ? ' (' + lines + ' nonblank lines)' : '（' + lines + ' 行非空文本）')}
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
          </>
        )}
        {!!roots.length && (
          <p>
            {en ? 'Supporting files may be created under ' : '可按需在以下目录新建配套文件 '}
            <code>
              {roots
                .map((r) => (r === '.' ? (en ? 'Project root' : '项目根目录') : r))
                .join(en ? ', ' : '、')}
            </code>
          </p>
        )}
        {!save && !observe && details?.['mainReport'] === true && (
          <p>
            {en
              ? 'After verification, Main may make one additional metered request with this message, a short Worker report and check results.'
              : '检查通过后，Main 可在本轮额度内额外调用一次模型，根据本条需求、Worker 简报和检查结果总结。'}
          </p>
        )}
        <details
          key={row.id + row.digest}
          open={expanded === row.digest}
          onToggle={(e) => expand(e.currentTarget.open ? row.digest : undefined)}
        >
          <summary>{en ? 'Review scope and budget' : '查看审批范围与额度'}</summary>
          <div className="approval-details">
            {save && details?.['mainReport'] === true && (
              <p>
                {en
                  ? 'Main may use one more model call to summarize results.'
                  : 'Main 可在本轮额度内额外调用一次模型总结结果。'}
              </p>
            )}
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
          {save
            ? en
              ? 'Allow and save'
              : '允许并保存'
            : observe
              ? en
                ? 'Allow execution'
                : '允许执行'
              : en
                ? 'Approve once'
                : '仅批准本次'}
        </button>
      </footer>
    </section>
  );
}
