import { label } from './board/data.js';
import { taskName } from './board/progress.js';

import type { Review } from './changes.js';
import type { Ticket } from './intent.js';
import { Status, when } from './ui.js';

export function ApprovalScope({ value, en }: { value: unknown; en: boolean }) {
  if (!value || typeof value !== 'object') return null;
  const scope = value as Record<string, unknown>;
  const files = scope['files'],
    writable = scope['writable'],
    program = scope['program'],
    create = scope['create'];
  if (
    !Array.isArray(files) ||
    !Array.isArray(writable) ||
    ![...files, ...writable].every((v) => typeof v === 'string')
  )
    return (
      <p className="warning">
        {en
          ? 'Could not display the file scope. Check the project settings before approving.'
          : '文件范围未能显示，请先核对项目配置。'}
      </p>
    );
  return (
    <div className="review-summary">
      <b>
        {scope['inspect'] === true
          ? en
            ? 'Read-only snapshot'
            : '只读快照'
          : en
            ? 'Allowed in isolation'
            : '允许在隔离环境中执行'}
      </b>
      {typeof create === 'string' && (
        <p>
          {en ? 'Create' : '创建'} <code>{create}</code>
        </p>
      )}
      <p>
        {en ? 'Read' : '可读取'} · {files.join('、') || (en ? 'None' : '无')}
      </p>
      <p>
        {en ? 'Edit' : '可修改'} · {writable.join('、') || (en ? 'None' : '无')}
      </p>
      {typeof scope['lines'] === 'number' && (
        <p>
          {en ? 'Required nonblank lines' : '要求的非空行数'} · {scope['lines']}
        </p>
      )}
      {scope['mainReport'] === true && (
        <p>
          {en
            ? 'One optional metered Main summary after checks'
            : '检查后可在本轮额度内额外调用一次 Main 总结'}
        </p>
      )}
      {typeof program === 'string' && (
        <p>
          {en ? 'Check with' : '检查程序'} · <code>{program}</code>
        </p>
      )}
      {scope['bridge'] === true && (
        <small>{en ? 'Uses the paired environment.' : '使用已配对的隔离环境。'}</small>
      )}
    </div>
  );
}
export function TicketSummary({ ticket: t, en }: { ticket: Ticket; en: boolean }) {
  const action = {
    apply: en ? 'Write these changes to the project folder.' : '把这份修改写入项目目录。',
    undo: en
      ? 'Revert the changes made by this write.'
      : '撤销这次写回，恢复原来的文件内容或移除本次新建的文件。',
    commit: en
      ? 'Create a local Git commit. Nothing will be pushed.'
      : '在本地仓库创建一次提交，不会推送到远端。',
  }[t.kind];
  return (
    <div className="review-summary">
      <b>{action}</b>
      {t.observed && (
        <p>
          {en ? 'Files checked on disk' : '已核对磁盘文件'} · {t.observed.length}
        </p>
      )}
      {t.branch && (
        <p>
          {en ? 'Branch' : '所在分支'} · {t.branch}
        </p>
      )}
      <p>
        {t.files.length} {en ? 'affected files' : '个文件受影响'}
      </p>
      <ul>
        {t.files.map((file) => (
          <li key={file}>
            <code>{file}</code>
          </li>
        ))}
      </ul>
      {t.state === 'pending' && (
        <small>
          {en ? 'Valid until' : '有效至'} {when(t.expires)}
        </small>
      )}
      {t.gitVerified !== undefined && (
        <p>
          {t.gitVerified
            ? en
              ? 'Git state verified'
              : '本地仓库状态已核对'
            : en
              ? 'Git state unconfirmed'
              : '本地仓库状态待核查'}
        </p>
      )}
    </div>
  );
}
export function TestSummary({ review, en }: { review: Review; en: boolean }) {
  const tests = Array.isArray(review.tests) ? review.tests : [];
  const evidence = review.decision.evidence?.length ?? 0;
  return (
    <div className="review-summary">
      <b>{en ? 'Checks in isolation' : '隔离环境中的检查'}</b>
      <p>
        {en
          ? `${tests.length} tests · ${evidence} evidence records`
          : `${tests.length} 项测试 · ${evidence} 份执行记录`}
      </p>
      {tests.map((test, i) => (
        <div className="bar" key={test?.operation ?? i}>
          <span>{en ? 'Project test' : '项目测试'}</span>
          {Number.isInteger(test?.exit) && test.exit !== 0 && (
            <small>
              {en ? 'Exit code' : '退出码'} {test.exit}
            </small>
          )}
          <Status
            state={['passed', 'failed', 'cancelled'].includes(test?.status) ? test.status : 'review'}
            en={en}
          />
        </div>
      ))}
      {review.changes.map((change) => (
        <p key={change.file}>
          <code>{change.file}</code>
        </p>
      ))}
    </div>
  );
}

function summaryLines(lines: string[]) {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  return [...counts].map(([text, count]) => (
    <p key={text}>
      {text}
      {count > 1 && ' × ' + count}
    </p>
  ));
}
// The intervention journal contains internal identifiers, including
// operation keys. Render only the counts, roles and outcomes relevant to people.
export function WorkSummary({ value, en }: { value: unknown; en: boolean }) {
  type Job = {
    run: string;
    state: string;
    mode: string;
    unresolved: boolean;
    tasks: {
      id: string;
      profile: string;
      governance?: {
        requests: number;
        cases: { state: string; kind: string }[];
        transfers: { completed: number; remaining: number; risks: number }[];
        acceptance: { verdict: string; checks: number; evidence: number }[];
      };
    }[];
  };
  const data = value as { recent?: Job[]; alerts?: Job[]; older?: number } | null;
  if (!Array.isArray(data?.recent) || !Array.isArray(data.alerts))
    return <p>{en ? 'No summary available.' : '暂无可用的协作记录。'}</p>;
  const jobs = [...data.alerts, ...data.recent].filter(
    (job) => Array.isArray(job?.tasks) && (job.unresolved || job.tasks.some((t) => t?.governance)),
  );
  return (
    <>
      {!jobs.length && <p>{en ? 'No recent handoffs or decisions.' : '近期没有交接或验收记录。'}</p>}
      {jobs.map((job) => (
        <div className="review-summary" key={job.run}>
          <strong>
            {label(job.mode, en)} · {label(job.state, en)}
          </strong>
          {job.unresolved && (
            <p>{en ? 'Check the original action before continuing.' : '结果尚未确认，请先核查原操作。'}</p>
          )}
          {job.tasks.map(
            (t) =>
              t?.governance && (
                <div key={t.id}>
                  <b>{taskName(t.profile, en)}</b>
                  {!!t.governance.requests && (
                    <p>
                      {en ? 'Suggestions' : '收到建议'} · {t.governance.requests}
                    </p>
                  )}
                  {summaryLines([
                    ...(Array.isArray(t.governance.cases)
                      ? t.governance.cases
                          .filter(Boolean)
                          .map(
                            (item) =>
                              label(item.kind === 'review' ? 'reviewer' : item.kind, en) +
                              ' · ' +
                              label(item.state, en),
                          )
                      : []),
                    ...(Array.isArray(t.governance.transfers)
                      ? t.governance.transfers
                          .filter(Boolean)
                          .map((item) =>
                            en
                              ? `Handoff · ${item.completed} done · ${item.remaining} remaining · ${item.risks} risks`
                              : `工作交接 · 已完成 ${item.completed} 项 · 剩余 ${item.remaining} 项 · 风险 ${item.risks} 项`,
                          )
                      : []),
                    ...(Array.isArray(t.governance.acceptance)
                      ? t.governance.acceptance
                          .filter(Boolean)
                          .map(
                            (item) =>
                              (en ? 'Acceptance' : '验收') +
                              ' · ' +
                              label(item.verdict, en) +
                              ' · ' +
                              (en
                                ? `${item.checks} checks · ${item.evidence} evidence records`
                                : `${item.checks} 项检查 · ${item.evidence} 份记录`),
                          )
                      : []),
                  ])}
                </div>
              ),
          )}
        </div>
      ))}
      {!!data.older && (
        <small>
          {en ? 'Earlier records not shown' : '未展示更早的记录'} · {data.older}
        </small>
      )}
    </>
  );
}
