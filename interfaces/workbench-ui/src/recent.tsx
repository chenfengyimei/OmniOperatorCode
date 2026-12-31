import { useLayoutEffect, useRef, useState } from 'react';
import type { Tools } from './channel.js';
import { linkedTicket, matchesRecent, type RecentIntent, type RecentPage, validRecent } from './intent.js';
import { InspectTicket } from './ticket.js';
import { describe, Status } from './ui.js';

const actions: Record<string, [string, string]> = {
  save: ['保存草稿', 'Save draft'],
  create: ['新建会话', 'New conversation'],
  change: ['更新会话', 'Update conversation'],
  setSessionPermission: ['修改本会话权限', 'Change chat permissions'],
  pinSession: ['更改会话置顶', 'Change pin'],
  renameSession: ['重命名会话', 'Rename conversation'],
  branch: ['创建分支会话', 'Branch conversation'],
  clearSession: ['清除会话', 'Clear conversation'],
  externalTask: ['处理拉取请求', 'Process pull request'],
  externalSourceSave: ['保存信息源', 'Save source'],
  externalSourceChange: ['更新信息源', 'Change source'],
  externalRun: ['触发外部事件', 'Run source'],
  externalSubscribe: ['订阅外部事件', 'Subscribe to source'],
  externalUnsubscribe: ['取消订阅', 'Unsubscribe from source'],
  submit: ['发送消息', 'Send message'],
  decideBudget: ['本轮并发提额', 'Worker limit decision'],
  setBudgetPolicy: ['调整调度预算', 'Change dispatch limits'],
  setBudget: ['调整项目预算', 'Change project budget'],
  moveMessage: ['调整消息顺序', 'Reorder messages'],
  routeMessage: ['调整排队消息', 'Update queued message'],
  feedback: ['提交修改建议', 'Send feedback'],
  control: ['调整执行状态', 'Change run status'],
  decide: ['审批决定', 'Approval decision'],
  scan: ['扫描项目', 'Scan project'],
  verify: ['重新检查修改', 'Recheck changes'],
  prepare: ['准备交付', 'Prepare delivery'],
  confirm: ['确认交付决定', 'Delivery decision'],
  prepareBuild: ['准备构建环境', 'Prepare build environment'],
  setPreferences: ['保存偏好', 'Save preferences'],
  setPersonalProfile: ['更新个人信息', 'Update profile'],
  modelConfigure: ['配置模型', 'Configure model'],
  'ar.intervene': ['调整协助安排', 'Update assistance'],
  'ar.publish': ['发布协作契约', 'Publish collaboration contract'],
};
function operation(action: string, en: boolean) {
  if (Object.hasOwn(actions, action)) return actions[action]?.[+en];
  if (action.startsWith('ar.')) return en ? 'Update collaboration' : '更新协作设置';
  return en ? 'Project operation' : '项目操作';
}
type Selection = { row: RecentIntent; reply?: RecentIntent | null };

export function RecentIntents({ initial, tools }: { initial: RecentPage; tools: Tools }) {
  const {
    request,
    lang: en,
    project: { trust },
  } = tools;
  const [page, set] = useState(initial);
  const [offset, move] = useState(0);
  const [selected, select] = useState<Selection>();
  const [loading, load] = useState(false);
  const [changed, warn] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const paging = useRef(false);
  const focus = useRef(false);

  useLayoutEffect(() => {
    if (!focus.current) return;
    focus.current = false;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  });

  async function inspect(row: RecentIntent) {
    const visit: Selection = { row };
    select(visit);
    let reply: RecentIntent | null = null;
    try {
      const { intent } = await request<{ intent: RecentIntent | null }>({
        action: 'lookup',
        intent: row.key,
      });
      if (matchesRecent(row, intent)) reply = intent;
    } catch {
      // Remain on this key. No failed or mismatched read is evidence of refusal.
    }
    // Even two visits to the same row have independent replies.
    select((current) => (current === visit ? { row, reply } : current));
  }

  async function read(after: number, trigger: HTMLButtonElement) {
    if (paging.current) return;
    paging.current = true;
    load(true);
    warn(false);
    select(undefined);
    try {
      const result = await request<RecentPage>({ action: 'recent', after });
      if (
        !validRecent(result, after, trust, initial.total) ||
        result.items.length !== Math.min(initial.items.length, initial.total - after) ||
        result.items.some((item) => page.items.some((current) => current.key === item.key))
      )
        throw Error('CONFLICT');
      focus.current = document.activeElement === trigger && !document.hidden;
      set(result);
      move(after);
    } catch {
      warn(true);
    } finally {
      paging.current = false;
      load(false);
    }
  }

  const newer = Math.max(0, offset - initial.items.length);
  const older = page.next;
  const receipt = selected?.reply && linkedTicket(selected.reply);
  return (
    <section className="recent" aria-labelledby="recent-title">
      <div className="wrap">
        <h3 id="recent-title" ref={heading} tabIndex={-1}>
          {en ? 'Recent intents' : '近期操作'}
        </h3>
        <small role="status">
          {page.total
            ? offset + 1 + '–' + (offset + page.items.length) + ' / ' + page.total
            : en
              ? 'None'
              : '暂无'}
        </small>
        {initial.next !== null && (
          <>
            <span className="spacer" />
            <button
              type="button"
              className="outline"
              disabled={!offset}
              aria-disabled={loading || undefined}
              onClick={(e) => void read(newer, e.currentTarget)}
            >
              {en ? 'Newer operations' : '较新操作'}
            </button>
            <button
              type="button"
              className="outline"
              disabled={older === null}
              aria-disabled={loading || undefined}
              onClick={(e) => {
                if (older !== null) void read(older, e.currentTarget);
              }}
            >
              {en ? 'Older operations' : '较早操作'}
            </button>
          </>
        )}
      </div>
      {changed && (
        <p className="warning" role="status" data-testid="recent-changed">
          {en
            ? 'Could not verify this page. Refresh the list before continuing.'
            : '无法核对这一页，请刷新列表后继续。'}
          <button type="button" className="outline" onClick={tools.refresh}>
            {en ? 'Refresh list' : '刷新列表'}
          </button>
        </p>
      )}
      {page.items.map((row) => {
        const active = selected?.row === row;
        return (
          <div className="recent-row" key={row.key}>
            <button
              type="button"
              data-intent={row.key}
              className={'nav' + (active ? ' selected' : '')}
              disabled={loading}
              aria-expanded={active}
              onClick={() => void inspect(row)}
            >
              <span className="recent-info">
                <strong>{operation(row.action, en)}</strong>
                <small>{new Date(row.at).toLocaleString(en ? 'en' : 'zh-CN')}</small>
              </span>
              <span className="spacer" />
              {active && !selected.reply ? (
                <span className="status" data-state="review">
                  {selected.reply === null ? (en ? 'Unverified' : '未核实') : en ? 'Checking…' : '核查中…'}
                </span>
              ) : (
                <Status state={active && selected.reply ? selected.reply.state : row.state} en={en} />
              )}
            </button>
            {active && (
              <div data-testid="intent-detail" className="recent-detail">
                {selected.reply === undefined ? (
                  <p role="status">{en ? 'Checking original request…' : '正在核查原请求…'}</p>
                ) : selected.reply === null ? (
                  <div data-testid="intent-unconfirmed" role="status" className="warning">
                    <p>
                      {en
                        ? 'Could not verify this reply. Check the same operation again.'
                        : '回执未能核实，请重新核查同一操作。'}
                    </p>
                  </div>
                ) : (
                  <>
                    <p role="status" className="muted">
                      {selected.reply.state === 'checking'
                        ? en
                          ? 'Still pending. Do not resubmit.'
                          : '仍待核查，请勿重发。'
                        : en
                          ? 'Request receipt only. Check the original operation for actual effects.'
                          : '这里只显示请求回执，实际效果请核对原操作。'}
                    </p>
                    <div
                      className="receipt-result"
                      data-intent={selected.reply.key}
                      data-reference={selected.reply.reference}
                      data-reason={selected.reply.reason}
                    >
                      <b>{operation(selected.reply.action, en)}</b>
                      {selected.reply.reason && <p>{describe(selected.reply.reason, en)}</p>}
                    </div>
                    {receipt && <InspectTicket key={selected.reply.key} tools={tools} id={receipt} />}
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
