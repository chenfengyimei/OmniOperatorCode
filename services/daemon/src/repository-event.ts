import type { WebhookJson } from '@omnioperator/pd-contracts/webhook-v1';
import { privateText, safeText } from '@omnioperator/product-core';

type Fields = Record<string, WebhookJson>;
function object(value: WebhookJson | undefined) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

function label(value: WebhookJson | undefined, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || privateText(value)) return;
  if (safeText(value) === value && !/[\n\t]/.test(value)) return value;
  return;
}
function repository(value: WebhookJson | undefined) {
  const name = label(object(value)?.['full_name'], 192);
  if (name && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(name)) return name;
  return;
}
function commit(value: WebhookJson | undefined) {
  return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value)
    ? value.toLowerCase()
    : undefined;
}
function status(value: WebhookJson | undefined) {
  return typeof value === 'string' && /^[a-z_]{1,48}$/i.test(value) ? value.toLowerCase() : undefined;
}

// Only provider-authenticated body fields may select a topic or thread.
// A check shared by several PRs belongs to a commit, never an arbitrary PR.
export function repositoryEvent(kind: 'github' | 'gitee', record: Fields) {
  const name = repository(record['repository']) ?? repository(record['project']);
  const issue = object(record['issue']);
  const pull = object(record['pull_request']);
  const subject = pull ?? issue;
  const comment = object(record['comment']);
  const review = object(record['review']);
  const check =
    object(record['check_run']) ?? object(record['workflow_run']) ?? object(record['check_suite']);
  const commitStatus = !subject && !check && commit(record['sha']) && status(record['state']);
  const related = check?.['pull_requests'];
  const linked = Array.isArray(related) && related.length === 1 ? object(related[0]) : undefined;
  const raw =
    subject?.['number'] ??
    (check ? linked?.['number'] : pull || kind === 'gitee' ? record['number'] : undefined);
  const number =
    kind === 'gitee' && typeof raw === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw)
      ? raw
      : typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0
        ? raw
        : undefined;
  const topic =
    check || commitStatus
      ? 'check'
      : review && pull
        ? 'review'
        : comment
          ? pull || object(issue?.['pull_request'])
            ? 'pull_request_comment'
            : 'issue_comment'
          : pull
            ? 'pull_request'
            : issue
              ? 'issue'
              : undefined;
  const action = label(record['action'], 64);
  const sender = label(object(record['sender'])?.['login'], 128);
  const head = object(pull?.['head']);
  const base = object(pull?.['base']);
  const merged =
    typeof pull?.['merged'] === 'boolean'
      ? pull['merged']
      : pull?.['state'] === 'merged' || (kind === 'gitee' && pull && action === 'merge')
        ? true
        : undefined;
  const state = status(check?.['status'] ?? subject?.['state']);
  const sha = commit(check?.['head_sha'] ?? head?.['sha'] ?? record['sha']);
  const headRef = label(check?.['head_branch'] ?? head?.['ref'], 256);
  const baseRef = label(base?.['ref'], 256);
  const headRepository = repository(head?.['repo']);
  const baseSha = commit(base?.['sha']);
  // A pre-merge test commit is not evidence of a merge.
  const mergeSha = merged && commit(pull?.['merge_commit_sha']);
  const reviewState = status(review?.['state']);
  const reviewSha = commit(review?.['commit_id'] ?? comment?.['commit_id']);
  const checkName = label(check?.['name'] ?? (commitStatus ? record['context'] : undefined), 160);
  const conclusion = status(check?.['conclusion'] ?? commitStatus);
  const community = name &&
    topic && {
      type: topic,
      repository: name,
      ...(number !== undefined && { number: String(number) }),
      ...(action && { action }),
      ...(sender && { sender }),
      ...(state && { status: state }),
      ...(sha && { sha }),
      ...(baseSha && { baseSha }),
      ...(mergeSha && { mergeSha }),
      ...(headRef && { head: headRef }),
      ...(baseRef && { base: baseRef }),
      ...(headRepository && { headRepository }),
      ...(merged !== undefined && { merged }),
      ...(typeof pull?.['draft'] === 'boolean' && { draft: pull['draft'] }),
      ...(reviewState && { review: reviewState }),
      ...(reviewSha && { reviewSha }),
      ...(checkName && { check: checkName }),
      ...(conclusion && { conclusion }),
    };
  const title = subject?.['title'] ?? checkName;
  // A review without a body must not attribute the PR author's description to the reviewer.
  const body = (review ?? comment ?? subject)?.['body'];
  const event = {
    name: comment ? 'issue_comment' : pull ? 'pull_request' : issue ? 'issues' : (topic ?? kind),
    ...(action && { action }),
    ...(name && { repository: name }),
    ...(number !== undefined && { number }),
    ...(typeof title === 'string' && { title }),
    ...(typeof body === 'string' && { body }),
    ...(sender && { sender }),
    ...(community && { community }),
  } satisfies WebhookJson;
  const thread = name && number !== undefined ? name + '#' + number : undefined;
  return { event, ...(thread && thread.length <= 256 && { thread }) };
}
