import type { ExternalHistory, WebCommand } from '@omnioperator/wb-contracts';
import { EventBody } from './external-content.js';
import { ReplyLink } from './reply-resources.js';

type Community = NonNullable<ExternalHistory['items'][number]['community']>;
type Topic = NonNullable<NonNullable<Extract<WebCommand, { action: 'externalEvents' }>['filter']>['topic']>;
const topics: Record<Topic, [string, string]> = {
  pull_request: ['拉取请求', 'Pull requests'],
  merged: ['已合并的 PR', 'Merged PRs'],
  review: ['代码审查', 'Reviews'],
  check: ['远端 CI', 'Remote CI'],
  issue: ['Issue', 'Issues'],
  issue_comment: ['Issue 评论', 'Issue comments'],
  pull_request_comment: ['PR 评论', 'PR comments'],
};

export function TopicFilter({
  en,
  topic,
  change,
}: {
  en: boolean;
  topic: Topic | undefined;
  change: (value: string) => void;
}) {
  return (
    <select
      className="external-topic"
      autoComplete="off"
      aria-label={en ? 'Repository event' : '社区事件类型'}
      value={topic ?? ''}
      onChange={(e) => change(e.target.value)}
    >
      <option value="">{en ? 'All repository events' : '全部社区事件'}</option>
      {Object.entries(topics).map(([key, labels]) => (
        <option value={key} key={key}>
          {labels[en ? 1 : 0]}
        </option>
      ))}
    </select>
  );
}

const status: Record<string, [string, string]> = {
  open: ['开放中', 'Open'],
  closed: ['已关闭', 'Closed'],
  requested: ['已请求', 'Requested'],
  approved: ['已批准', 'Approved'],
  commented: ['已评论', 'Commented'],
  changes_requested: ['要求修改', 'Changes requested'],
  dismissed: ['已撤销', 'Dismissed'],
  queued: ['排队中', 'Queued'],
  in_progress: ['运行中', 'Running'],
  pending: ['等待中', 'Pending'],
  completed: ['已结束', 'Completed'],
  success: ['通过', 'Passed'],
  failure: ['失败', 'Failed'],
  timed_out: ['超时', 'Timed out'],
  skipped: ['已跳过', 'Skipped'],
  cancelled: ['已取消', 'Cancelled'],
  error: ['出错', 'Error'],
};
function state(c: Community, en: boolean) {
  if (c.type === 'pull_request') {
    if (c.merged) return en ? 'Merged' : '已合并';
    if (c.status === 'closed' || c.action === 'closed') {
      if (c.merged === false) return en ? 'Closed without merge' : '已关闭，未合并';
      return en ? 'Closed · merge unknown' : '已关闭，合并情况未知';
    }
    if (c.draft) return en ? 'Draft' : '草稿';
  }
  const key =
    c.type === 'check'
      ? (c.conclusion ?? c.status)
      : c.type === 'review'
        ? c.review
        : c.type.endsWith('_comment')
          ? c.action
          : c.status;
  return key && (Object.hasOwn(status, key) ? status[key]?.[en ? 1 : 0] : key);
}

// Construct a provider link only from normalized identifiers. A hook's URL,
// branch, message or sender can never supply an origin or redirect.
function destination(kind: string, c: Community) {
  if ((kind !== 'github' && kind !== 'gitee') || !/^[\w-][\w.-]*\/[\w-][\w.-]*$/.test(c.repository)) return;
  const base = 'https://' + kind + '.com/' + c.repository;
  if (c.number) {
    const issue = c.type === 'issue' || c.type === 'issue_comment';
    if (!(kind === 'gitee' && issue ? /^[A-Za-z0-9_-]{1,64}$/ : /^[1-9]\d*$/).test(c.number)) return;
    return base + (issue ? '/issues/' : kind === 'github' ? '/pull/' : '/pulls/') + c.number;
  }
  if (c.sha && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(c.sha)) return base + '/commit/' + c.sha;
  return base;
}

export function CommunitySummary({
  info: c,
  kind,
  en,
  content,
  query,
}: {
  info: Community;
  kind: string;
  en: boolean;
  content: string;
  query: string;
}) {
  const url = destination(kind, c);
  const subject = c.repository + (c.number ? ' #' + c.number : '');
  const label = [subject, c.action, c.sender].filter(Boolean).join(' ');
  const text =
    content === label ? '' : content.startsWith(label + '\n') ? content.slice(label.length + 1) : content;
  const result = state(c, en);
  const revision = c.reviewSha ?? (c.type === 'pull_request' ? c.mergeSha : undefined) ?? c.sha;
  const fork = c.headRepository && c.headRepository !== c.repository ? c.headRepository + ':' : '';
  const branches = [c.head && fork + c.head, c.base].filter(Boolean).join(' → ');
  const resultClass =
    (c.merged && c.type === 'pull_request') || c.conclusion === 'success' || c.review === 'approved'
      ? 'good'
      : c.review === 'changes_requested' || ['failure', 'error', 'timed_out'].includes(c.conclusion ?? '')
        ? 'bad'
        : '';
  return (
    <>
      <div className="external-repository">
        <strong>{c.type === 'pull_request' ? 'PR' : topics[c.type][en ? 1 : 0]}</strong>
        {url ? (
          <ReplyLink raw={subject} target={url} image={false}>
            {subject}
          </ReplyLink>
        ) : (
          subject
        )}
        {result && <b className={resultClass}>{result}</b>}
      </div>
      <div className="external-revision">
        {c.sender && <bdi>@{c.sender}</bdi>}
        {branches && <bdi dir="ltr">{branches}</bdi>}
        {revision && <code title={revision}>{revision.slice(0, 8)}</code>}
      </div>
      {text && <EventBody text={text} query={query} en={en} />}
    </>
  );
}

export function CommunityDetails({ info: c, en }: { info: Community; en: boolean }) {
  const fields = [
    [en ? 'Action' : '触发操作', c.action],
    [en ? 'Ref' : '来源分支', c.head],
    [en ? 'Target' : '目标分支', c.base],
    [en ? 'Head commit' : '来源提交', c.sha],
    [en ? 'Base commit' : '基线提交', c.baseSha],
    [en ? 'Reviewed commit' : '审查提交', c.reviewSha],
    [en ? 'Merge commit' : '合并提交', c.merged && c.mergeSha],
  ] as const;
  return (
    <>
      {fields.map(
        ([label, value]) =>
          value && (
            <div key={label}>
              {label} · <code>{value}</code>
            </div>
          ),
      )}
      {c.type === 'check' && (
        <div>
          {en
            ? 'Reported by the provider. This is not a local test result.'
            : '此检查结果来自远端平台，本机验证记录另计。'}
        </div>
      )}
    </>
  );
}
