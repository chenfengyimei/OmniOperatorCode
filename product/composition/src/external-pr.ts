import type { ProductInput, ProductProject, ProductRun } from '@omnioperator/pd-contracts';
import { cleanText, publicPath, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { extendedCandidateFileLimit } from '@omnioperator/wb-contracts';
import { observationReport } from './execution-receipts.js';
import { sensitiveFragment } from './external-records.js';
import { taskPrompt, taskRecipient } from './external-task.js';
import { latestTask, type ExternalTaskRecord } from './external-task-records.js';
import { captureSource, inspectionPrompt, maximumEdge } from './inspection-prompt.js';
import { pullRequestObjects } from './repository.js';
import { observationView } from './verification.js';
import { inventory, sourceText } from './workspace.js';

type Problem = 'PR_METADATA' | 'PR_CHECKOUT' | 'PR_HISTORY' | 'PR_WORKTREE' | 'PR_SCOPE' | 'PR_SETUP';
export class PullRequestError extends Error {
  readonly reason: Problem;
  constructor(reason: Problem) {
    super(reason);
    this.reason = reason;
  }
}

function tree(data: Buffer) {
  const entries = new Map<string, { mode: string; oid: string }>();
  for (const line of new TextDecoder('utf-8', { fatal: true }).decode(data).split('\0')) {
    if (!line) continue;
    const match = /^([0-7]{6}) (?:blob|commit) ([0-9a-f]{40}|[0-9a-f]{64})\t(.+)$/s.exec(line);
    requireThat(match?.[1] && match[2] && match[3] && !entries.has(match[3]), 'DENIED');
    entries.set(match[3], { mode: match[1], oid: match[2] });
  }
  return entries;
}

function checkout(p: ProductProject, directory: string, sha: string, base: string, review: boolean) {
  let objects: ReturnType<typeof pullRequestObjects>;
  try {
    objects = pullRequestObjects(p.path, directory, sha, base, review);
  } catch {
    throw new PullRequestError('PR_HISTORY');
  }
  if (!objects) throw new PullRequestError('PR_CHECKOUT');
  const before = tree(objects.before),
    after = tree(objects.after);
  const files = [...new Set([...before.keys(), ...after.keys()])].filter((file) => {
    const a = before.get(file),
      b = after.get(file);
    return a?.mode !== b?.mode || a?.oid !== b?.oid;
  });
  const regular = (mode?: string) => !mode || mode === '100644' || mode === '100755';
  // No raw patch may leave the host if even one affected path is private.
  if (
    !files.length ||
    files.length > extendedCandidateFileLimit ||
    files.some(
      (file) =>
        !publicPath(file) ||
        file.length > 512 ||
        !regular(before.get(file)?.mode) ||
        !regular(after.get(file)?.mode),
    )
  )
    throw new PullRequestError('PR_SCOPE');
  const expected = new Map<string, string>();
  for (const [file, entry] of after) {
    if (publicPath(file) && regular(entry.mode)) expected.set(file, entry.oid);
  }
  try {
    const { entries, identities } = inventory(p.path, undefined, expected);
    return {
      files,
      changed: files.filter((file) => after.has(file)),
      data: objects.data,
      ancestor: objects.ancestor,
      entries,
      identities,
    };
  } catch {
    throw new PullRequestError('PR_WORKTREE');
  }
}

// Read only the latest attempt for each operation. A cancelled, failed,
// stale or uncertain retry cannot inherit the previous attempt's result.
function recommendation(
  db: Journal,
  task: ExternalTaskRecord,
  base: string,
  blocked: boolean,
  changed: string[],
) {
  const read = latestTask(db, task.trust, { ...task, operation: 'review' });
  const test = latestTask(db, task.trust, { ...task, operation: 'test' });
  function evidence(run: ProductRun | undefined) {
    if (!run?.answer || run.state !== 'completed') return;
    const proof = db.get<{ base: string; partial: boolean; seal: string }>('external-task-proof', run.id);
    if (
      proof?.base === base &&
      typeof proof.partial === 'boolean' &&
      proof.seal === digest([run.id, run.answer, base, proof.partial])
    )
      return proof;
    return;
  }
  const review = evidence(read);
  let passed = false,
    tests = '尚无本次提交的有效隔离测试回执。';
  if (test && evidence(test)) {
    const request = db.need<ProductInput>('input', test.id).text;
    const observed = observationView(db, test, task.trust, request);
    if (
      observed?.spec.commandOnly === 'test' &&
      observed.spec.workspaceRevision === db.get('workspace', 'revision')
    ) {
      const result = observationReport(observed.spec, observed.observations, request);
      tests = result.status + '。结果仅适用于本次配置的检查。';
      // A command can exit successfully in a project with a narrow configured
      // file set. Its receipt only covers the inputs actually supplied to it.
      const included = new Set(observed.spec.files);
      const absent = changed.filter((file) => !included.has(file));
      if (absent.length) tests += '检查输入未包含 ' + absent.length + ' 个变更文件。';
      passed = result.passed && !absent.length;
    }
  }
  const report = Array.from(review && read?.answer ? read.answer : '尚无本次提交的有效审查。');
  const clipped = report.length > 24000;
  const advice = blocked
    ? '此事件标记为草稿、已关闭或已合并，不建议发起合并。'
    : !review || review.partial || clipped || !passed
      ? '暂不建议合并。请先补齐完整审查和通过的测试。'
      : '已取得本次提交的审查和本地测试结果。请核对审查意见、远端 CI 和分支保护后再决定是否合并。';
  const notes =
    report.slice(0, 24000).join('') + (clipped ? '\n\n审查记录有省略，请打开原审查查看全文。' : '');
  return [
    '## 合并建议',
    advice,
    '本次未合并、推送或发布。',
    '### 本地测试',
    tests,
    '### 审查记录',
    notes,
  ].join('\n\n');
}

export function preparePullRequest(
  db: Journal,
  p: ProductProject,
  directory: string,
  run: ProductRun,
  input: ProductInput,
  binding: { direct?: true; inspect?: true },
  available: number,
  window: number,
) {
  const task = db.need<ExternalTaskRecord>('external-task', run.id);
  const row = taskRecipient(db, p.revision, task);
  requireThat(
    task.trust === p.revision &&
      task.id === run.id &&
      task.session === run.session &&
      row.source === task.source &&
      input.project === p.id &&
      input.session === run.session &&
      input.key === run.key &&
      input.mode === 'build' &&
      run.mode === 'build' &&
      input.text === taskPrompt(row, task.operation) &&
      !!binding.direct === !!task.worker &&
      !!binding.inspect === (task.operation !== 'test'),
    'DENIED',
  );
  const pr = row.community;
  if (!pr?.sha || !pr.baseSha) throw new PullRequestError('PR_METADATA');
  const observed = checkout(p, directory, pr.sha, pr.baseSha, task.operation === 'review');
  const { entries, identities, files, ancestor } = observed;
  const base = digest([
    p.id,
    p.revision,
    task.event,
    task.session,
    task.worker,
    pr.sha,
    pr.baseSha,
    ancestor,
    entries,
  ]);
  if (task.operation === 'merge-plan') {
    const blocked = !!pr.merged || !!pr.draft || pr.status === 'closed' || pr.action === 'closed';
    return { advice: recommendation(db, task, base, blocked, observed.changed) };
  }
  const revision = db.get<number>('workspace', 'revision') ?? 0;
  if (task.operation === 'test') {
    if (!revision) throw new PullRequestError('PR_SETUP');
    if (
      digest([entries, identities]) !==
      digest([db.get('workspace', 'index'), db.get('workspace', 'identities')])
    )
      throw new PullRequestError('PR_WORKTREE');
    return { proof: { base, partial: false } };
  }
  requireThat(observed.data, 'DENIED');
  let patch: string;
  try {
    patch = cleanText(sourceText(observed.data));
  } catch {
    throw new PullRequestError('PR_SCOPE');
  }
  if (/^Binary files /m.test(patch) || sensitiveFragment(patch)) throw new PullRequestError('PR_SCOPE');
  const edge = maximumEdge([observed.data.length], window);
  const result = inspectionPrompt(
    [captureSource('PR.diff', patch, edge)],
    input.text,
    available,
    window,
    edge,
  );
  cleanText(result.prompt);
  return {
    proof: { base, partial: result.partial },
    readOnly: {
      ...result,
      inspection: {
        files,
        revision,
        direct: !!binding.direct,
        base,
        ...(result.pages && { pageUnits: result.pages.map((page) => page.length) }),
      },
    },
  };
}
