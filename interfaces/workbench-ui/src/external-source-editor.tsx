import type { ExternalRegistry, SessionDirectory, WebCommand } from '@omnioperator/wb-contracts';
import { useState, type FormEvent } from 'react';
import { Modal } from './ui.js';
export type Source = ExternalRegistry['sources'][number];
export type Write = Extract<
  WebCommand,
  {
    action:
      | 'externalSourceSave'
      | 'externalSourceChange'
      | 'externalSubscribe'
      | 'externalUnsubscribe'
      | 'externalRun'
      | 'externalTask';
  }
>;
export const adapters: Record<Source['adapter'], [string, string]> = {
  hmac: ['网站 / 留言板', 'Website / guestbook'],
  github: ['GitHub Issue 和 PR', 'GitHub issues and PRs'],
  gitee: ['Gitee Issue 和 PR', 'Gitee issues and PRs'],
  feishu: ['飞书消息', 'Feishu messages'],
  qq: ['QQ 机器人', 'QQ bot'],
  custom: ['自定义 Webhook', 'Custom webhook'],
  url: ['订阅网址', 'HTTPS feed'],
  agent: ['Worker 日报', 'Worker report'],
};
const relays = {
  wechat: ['微信消息', 'WeChat'],
  wecom: ['企业微信消息', 'WeCom'],
  'bilibili.reply': ['B 站回复', 'Bilibili replies'],
  'bilibili.message': ['B 站私信', 'Bilibili messages'],
};
export function channelName(s: Source) {
  return s.adapter === 'custom' && Object.hasOwn(relays, s.kind)
    ? relays[s.kind as keyof typeof relays]
    : adapters[s.adapter];
}
export function SourceEditor({
  expanded,
  source,
  en,
  directory,
  close,
  write,
  busy,
  error,
}: {
  expanded: boolean;
  source: Source | null;
  en: boolean;
  directory: SessionDirectory | undefined;
  close: () => void;
  write: (cmd: Write) => Promise<boolean>;
  busy: boolean;
  error: string;
}) {
  const [adapter, select] = useState<Source['adapter']>(source?.adapter ?? 'hmac');
  const [relay, setRelay] = useState(
    source?.adapter === 'custom' && Object.hasOwn(relays, source.kind) ? source.kind : '',
  );
  const community = adapter === 'github' || adapter === 'gitee';
  const [slug] = useState(() => source?.source ?? 'inbox-' + crypto.randomUUID().slice(0, 8));
  const active = adapter === 'agent' || adapter === 'url';
  const [period, setPeriod] = useState(
    source?.schedule?.startsWith('every:') ? 'interval' : source?.schedule ? 'daily' : 'manual',
  );
  const [issue, setIssue] = useState('');
  function save(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const data = new FormData(ev.currentTarget);
    const get = (k: string) => String(data.get(k) ?? '').trim();
    setIssue('');
    const provider = get('provider');
    const kind = community ? adapter : relay || get('kind');
    const secret = get('secret');
    if (!/^[a-z][a-z0-9_.-]{0,63}$/.test(kind) || !/^[a-z][a-z0-9_.-]{0,63}$/.test(provider)) {
      setIssue(en ? 'Use a lowercase identifier in advanced settings.' : '请在高级选项中使用小写英文标识。');
      return;
    }
    const schedule =
      period === 'daily' ? get('daily') : period === 'interval' ? 'every:' + get('minutes') : '';
    void write({
      action: 'externalSourceSave',
      key: crypto.randomUUID(),
      name: get('name'),
      adapter,
      kind,
      source: provider,
      ...(source && { id: source.id, revision: source.revision }),
      path: get('path'),
      description: get('description'),
      ...(secret && { secret }),
      ...(active && schedule && { schedule }),
      ...(active && get('url') && { url: get('url') }),
      ...(adapter === 'agent' && { task: get('task'), ...(get('worker') && { worker: get('worker') }) }),
    }).then((ok) => {
      if (ok) close();
    });
  }
  return (
    <Modal
      title={source ? (en ? 'Edit source' : '编辑信息源') : en ? 'New source' : '新建信息源'}
      close={close}
    >
      <form autoComplete="off" className="external-source-form" onSubmit={save} onChange={() => setIssue('')}>
        <label>
          {en ? 'Source type' : '接收方式'}
          <select
            autoComplete="off"
            disabled={!!source}
            value={adapter}
            onChange={(e) => {
              const value = e.target.value as Source['adapter'];
              select(value);
              setRelay('');
              setPeriod(value === 'agent' ? 'daily' : value === 'url' ? 'interval' : 'manual');
            }}
          >
            {Object.entries(adapters)
              .filter(([key]) => expanded || key !== 'gitee')
              .map(([value, name]) => (
                <option key={value} value={value}>
                  {name[en ? 1 : 0]}
                </option>
              ))}
          </select>
        </label>
        {expanded && adapter === 'custom' && (
          <>
            <label>
              {en ? 'Relay format' : '转接类型'}
              <select
                autoComplete="off"
                disabled={!!source}
                value={relay}
                onChange={(e) => setRelay(e.target.value)}
              >
                <option value="">{en ? 'Custom JSON' : '自定义 JSON'}</option>
                {Object.entries(relays).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label[en ? 1 : 0]}
                  </option>
                ))}
              </select>
            </label>
            <small>
              {en
                ? 'Your authorized relay sends signed JSON with a text field. This does not connect a platform account.'
                : '由你授权的转接服务接收平台消息，再推送含 text 字段的签名 JSON。这里不会登录平台账号。'}
            </small>
          </>
        )}
        <label>
          {en ? 'Name' : '名称'}
          <input
            autoComplete="off"
            name="name"
            required
            maxLength={120}
            defaultValue={source?.name}
            placeholder={en ? 'Community feedback' : '例如，社区留言'}
          />
        </label>
        <label>
          {en ? 'Description' : '来源说明'}
          <input
            autoComplete="off"
            name="description"
            maxLength={512}
            defaultValue={source?.description}
            placeholder={en ? 'Shown with each delivery' : '订阅会话收到消息时会一同显示'}
          />
        </label>
        {active ? (
          <>
            {adapter === 'agent' && (
              <>
                <label>
                  {en ? 'Worker' : '执行会话'}
                  <select autoComplete="off" name="worker" defaultValue={source?.worker ?? ''}>
                    <option value="">{en ? 'Dedicated Worker' : '专属 Worker'}</option>
                    {directory?.workers
                      .filter((w) => !w.recycled)
                      .map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.title} · {w.id.slice(0, 8)}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  {en ? 'Assignment' : '执行任务'}
                  <textarea
                    autoComplete="off"
                    name="task"
                    required
                    rows={3}
                    maxLength={4096}
                    defaultValue={source?.task}
                    placeholder={
                      en
                        ? 'Summarize the latest posts and highlight open questions.'
                        : '汇总最新留言，列出需要跟进的问题。'
                    }
                  />
                </label>
              </>
            )}
            <label>
              {en ? 'Public HTTPS URL' : '公开 HTTPS 网址'}
              <input
                autoComplete="off"
                name="url"
                type="url"
                maxLength={2048}
                required={adapter === 'url'}
                defaultValue={source?.url}
                placeholder="https://example.com/feed.json"
              />
            </label>
            <small>
              {adapter === 'url'
                ? en
                  ? 'Only changed content is delivered.'
                  : '按内容去重，重复内容不会再次投递。'
                : en
                  ? 'Optional. Read this URL at run time. A dedicated Worker can also summarize up to 32 subscribed messages from the last 24 hours.'
                  : '选填。运行时读取此网址。专属 Worker 还可汇总过去 24 小时内收到的最近 32 条订阅消息。'}
            </small>
            <div className="external-pair">
              <label>
                {en ? 'Schedule' : '执行频率'}
                <select autoComplete="off" value={period} onChange={(e) => setPeriod(e.target.value)}>
                  <option value="manual">{en ? 'Manual' : '手动'}</option>
                  <option value="daily">{en ? 'Daily' : '每天'}</option>
                  <option value="interval">{en ? 'Interval' : '按间隔'}</option>
                </select>
              </label>
              {period === 'daily' && (
                <label>
                  {en ? 'Local time' : '本机时间'}
                  <input
                    autoComplete="off"
                    type="time"
                    required
                    name="daily"
                    defaultValue={
                      source?.schedule?.includes('every:') ? '09:00' : (source?.schedule ?? '09:00')
                    }
                  />
                </label>
              )}
              {period === 'interval' && (
                <label>
                  {en ? 'Minutes' : '间隔分钟'}
                  <input
                    autoComplete="off"
                    type="number"
                    required
                    min={1}
                    max={99999}
                    name="minutes"
                    defaultValue={source?.schedule?.split('every:')[1] ?? 60}
                  />
                </label>
              )}
            </div>
            <small>
              {en
                ? 'Requires the local service. Model usage counts toward your budget.'
                : '本机服务运行时生效。模型调用计入项目预算。'}
            </small>
          </>
        ) : (
          <>
            <label>
              {adapter === 'gitee'
                ? en
                  ? 'Gitee webhook password'
                  : 'Gitee WebHook 密码'
                : adapter === 'feishu'
                  ? 'Encrypt Key'
                  : adapter === 'qq'
                    ? 'App Secret'
                    : en
                      ? 'Signing secret'
                      : '签名密钥'}
              <input
                autoComplete="off"
                name="secret"
                type="password"
                minLength={16}
                maxLength={512}
                placeholder={
                  source?.secretConfigured
                    ? en
                      ? 'Leave empty to keep'
                      : '留空保留原密钥'
                    : en
                      ? 'At least 16 characters'
                      : '至少 16 个字符'
                }
              />
            </label>
            <small>
              {en
                ? 'Stored in your local vault. The callback is local. Public senders require an HTTPS relay.'
                : '密钥由本机凭据库保管。回调地址仅限本机，公网来源需通过 HTTPS 转发。'}
            </small>
          </>
        )}
        <details key={adapter + relay}>
          <summary>{en ? 'Advanced' : '高级选项'}</summary>
          <label>
            {en ? 'Source ID' : '来源标识'}
            <input autoComplete="off" name="provider" readOnly={!!source} defaultValue={slug} />
          </label>
          <label>
            {en ? 'Event type' : '事件类型'}
            <input
              autoComplete="off"
              name="kind"
              readOnly={!!source || community || !!relay}
              defaultValue={source?.kind ?? (relay || (adapter === 'hmac' ? 'website' : adapter))}
            />
          </label>
          <label hidden={active}>
            {en ? 'Callback path' : '接收路径'}
            <input
              autoComplete="off"
              name="path"
              maxLength={240}
              defaultValue={source?.path ?? '/hooks/' + slug}
            />
          </label>
        </details>
        {(issue || error) && <p role="alert">{issue || error}</p>}
        <footer>
          <button type="button" onClick={close}>
            {en ? 'Cancel' : '取消'}
          </button>
          <button className="primary" disabled={busy} type="submit">
            {source ? (en ? 'Save' : '保存') : en ? 'Create source' : '创建信息源'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
