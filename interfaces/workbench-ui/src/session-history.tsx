import type {
  BranchPage,
  MergedHistory,
  ClearPreview,
  ThreadPage,
  WebCommand,
} from '@omnioperator/wb-contracts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Tools } from './channel.js';
import { checkPage } from './history.js';
import { Text } from './markdown.js';
import { conversationName, requestText } from './request-text.js';
import { SessionMenu } from './session-menu.js';
import { Detail, Icon, Modal, Status, when } from './ui.js';
import type { ChatProps } from './conversation-types.js';
import { CopyMessage, MessageTurn, messageClock } from './message-turn.js';

export function MergedMessages({
  session,
  tools,
  choose,
  cursor,
}: {
  session: string;
  tools: Tools;
  choose: (id: string) => void;
  cursor: number;
}) {
  const { request, project, generation, lang: en } = tools;
  const [trail, move] = useState([0]);
  const [result, set] = useState<MergedHistory>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    const after = trail.at(-1) ?? 0;
    const controller = new AbortController();
    const { signal } = controller;
    fail(false);
    void request<MergedHistory>(
      { action: 'mergedHistory', session, watermark: after ? cursor : 0, after },
      signal,
    )
      .then((page) => {
        if (signal.aborted) return;
        if (
          page.project !== project.id ||
          page.trust !== project.trust ||
          page.generation !== generation ||
          page.session !== session ||
          (after > 0 && page.cursor !== cursor) ||
          (page.next !== null && page.next <= after)
        )
          throw Error('CONFLICT');
        set(page);
      })
      .catch(() => {
        if (!signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, [request, project.id, project.trust, generation, session, trail, cursor]);
  const after = trail.at(-1) ?? 0;
  if (failed)
    return (
      <button
        type="button"
        onClick={() => {
          move([0]);
          tools.refresh();
        }}
      >
        {en ? 'Reload merged history' : '重新读取合并记录'}
      </button>
    );
  if (!result) return <p className="muted">{en ? 'Loading messages…' : '正在读取合并记录…'}</p>;
  const next = result.next;
  return (
    <section className="merged-history" aria-label={en ? 'Merged history' : '合并记录'}>
      {next !== null && (
        <button
          type="button"
          className="older"
          onClick={() => {
            set(undefined);
            move([...trail, next]);
          }}
        >
          {en ? 'Earlier messages' : '更早的合并消息'} ↑
        </button>
      )}
      {result.items.toReversed().map((item) => {
        const user = item.role === 'user';
        const id = item.run + '-' + item.role;
        const name = tools.mergedSessions?.get(item.session) ?? (en ? 'Source conversation' : '来源会话');
        return (
          <MessageTurn
            key={id}
            id={'merged-' + id}
            en={en}
            created={item.at}
            question={user ? requestText(item.text, en) : ''}
            sender={
              <button
                type="button"
                className="merged-source"
                title={when(item.at)}
                onClick={() => choose(item.session)}
              >
                <Icon name="history" size={13} />
                <span>{name}</span> · {user ? (en ? 'You' : '你') : 'Super'} · {messageClock.format(item.at)}
                <Icon name="arrow" size={12} />
              </button>
            }
          >
            {!user &&
              (item.text ? (
                <>
                  <Text value={item.text} />
                  <div className="response-actions">
                    <CopyMessage text={item.text} en={en} />
                  </div>
                </>
              ) : (
                <Status state={item.state} en={en} />
              ))}
          </MessageTurn>
        );
      })}
      {after > 0 && (
        <button
          type="button"
          className="older"
          onClick={() => {
            set(undefined);
            move(trail.slice(0, -1));
          }}
        >
          {en ? 'Newer messages' : '较新的合并消息'} ↓
        </button>
      )}
      <div className="merge-line">{en ? 'Merged history ends here' : '以上为合并记录'}</div>
    </section>
  );
}

export function BranchContext({ thread, tools }: { thread: ThreadPage; tools: Tools }) {
  const { lang: en, request, error, refresh } = tools;
  const count = thread.branchCount ?? thread.branch.length;
  const [rows, show] = useState(() => thread.branch.map((exchange, n) => ({ ordinal: n + 1, exchange })));
  const [busy, pending] = useState(false);
  const sequence = useRef(0);
  const loading = useRef(false);
  useLayoutEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  async function load() {
    if (loading.current || rows.length >= count) return;
    loading.current = true;
    const token = ++sequence.current;
    pending(true);
    try {
      const row = await request<BranchPage>({
        action: 'branchHistory',
        session: thread.current.id,
        after: rows.length,
        watermark: thread.cursor,
      });
      if (token !== sequence.current) return;
      checkPage(row, rows.length, count, thread.cursor);
      show([...rows, ...row.items.map((exchange, n) => ({ ordinal: rows.length + n + 1, exchange }))]);
    } catch (e) {
      if (token === sequence.current) {
        error(e);
        refresh();
      }
    } finally {
      if (token === sequence.current) {
        loading.current = false;
        pending(false);
      }
    }
  }
  if (!count) return null;
  return (
    <details
      className="branch-context"
      onToggle={(e) => {
        if (e.currentTarget.open && !rows.length) void load();
      }}
    >
      <summary>
        {en ? 'Branch context' : '分支来源'} · {count}
      </summary>
      {rows.map(({ ordinal, exchange }) => (
        <details key={ordinal}>
          <summary>
            {ordinal} · {Array.from(requestText(exchange.input, en)).slice(0, 64).join('')}
            {exchange.input.length > 64 ? '…' : ''}
          </summary>
          <Detail
            data={{
              [en ? 'You' : '你']: requestText(exchange.input, en),
              [en ? 'Assistant' : '回复']: requestText(exchange.answer, en),
            }}
          />
        </details>
      ))}
      {rows.length < count && (
        <button type="button" disabled={busy} onClick={() => void load()}>
          {busy ? (en ? 'Loading…' : '加载中…') : en ? 'Load more context' : '继续加载分支'} · {rows.length} /{' '}
          {count}
        </button>
      )}
    </details>
  );
}

export function SessionActions({
  menu,
  branch,
  choose,
  canBranch,
  canArchive,
  worker,
  change,
  thread,
  tools,
  draftRevision,
  disabled,
  commands,
  followChat,
}: Pick<ChatProps, 'tools' | 'commands' | 'followChat' | 'menu' | 'branch' | 'choose'> & {
  canBranch: boolean;
  canArchive: boolean;
  worker: boolean;
  change: (state: 'archive' | 'resume') => Promise<void>;
  thread: ThreadPage;
  draftRevision: number | undefined;
  disabled: boolean;
}) {
  const { request, project, lang: en } = tools;
  const current = thread.current;
  type Target = Extract<WebCommand, { action: 'clearPreview' }>;
  const [review, show] = useState<{ target: Target; preview?: ClearPreview | null }>();
  const preview = review?.preview;
  const label = en ? 'Clear' : '清除';
  async function open() {
    const target: Target = {
      action: 'clearPreview',
      session: current.id,
      revision: current.revision,
      watermark: thread.cursor,
    };
    show({ target });
    // An identical session and watermark may be opened twice. Only the
    // response belonging to this particular opening can enable confirmation.
    const receive = (value: ClearPreview | null) =>
      show((visible) => (visible?.target === target ? { target, preview: value } : visible));
    try {
      const result = await request<ClearPreview>(target);
      if (
        result.project !== project.id ||
        result.trust !== project.trust ||
        result.session !== target.session ||
        result.revision !== target.revision ||
        result.watermark !== target.watermark ||
        !Number.isSafeInteger(result.draftRevision) ||
        result.draftRevision < 0 ||
        typeof result.hasDraft !== 'boolean' ||
        (result.hasDraft && !result.draftRevision) ||
        typeof result.intervention !== 'boolean' ||
        typeof result.digest !== 'string' ||
        !/^[0-9a-f]{64}$/.test(result.digest)
      )
        throw Error('REVIEW');
      receive(result);
    } catch {
      receive(null);
    }
  }
  const close = () => show(undefined);
  const changed =
    preview === null || (!!preview && current.state === 'open' && preview.draftRevision !== draftRevision);
  const ready = preview && !disabled && !changed;
  const archived = current.state === 'archived';
  function dismiss() {
    menu.toggle(false);
    menu.trigger.current?.focus({ preventScroll: true });
  }
  const actions = (
    <>
      {current.parent && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            dismiss();
            if (current.parent) choose(current.parent);
          }}
        >
          <Icon name="history" size={16} />
          {en ? 'Parent conversation' : '返回父会话'}
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        disabled={!canBranch}
        onClick={() => {
          dismiss();
          void followChat(branch.create(current));
        }}
      >
        <Icon name="branch" size={16} />
        {en ? 'Branch' : '分支'}
      </button>
      {!worker && (
        <>
          {' '}
          <button
            type="button"
            role="menuitem"
            disabled={!canArchive}
            onClick={() => {
              dismiss();
              void change(archived ? 'resume' : 'archive');
            }}
          >
            <Icon name={archived ? 'restore' : 'archive'} size={16} />
            {archived ? (en ? 'Restore' : '恢复') : en ? 'Archive' : '归档'}
          </button>
          <button
            type="button"
            role="menuitem"
            className="clear-action"
            disabled={disabled}
            onClick={() => {
              dismiss();
              void open();
            }}
          >
            <Icon name="trash" size={16} />
            {label}
          </button>
        </>
      )}
    </>
  );
  return (
    <>
      {menu.open && (
        <SessionMenu trigger={menu.trigger} toggle={menu.toggle} en={en}>
          {actions}
        </SessionMenu>
      )}
      {review && (
        <Modal title={en ? 'Clear session content?' : '清除会话内容？'} close={close}>
          <b>{conversationName(current, en)}</b>
          <p>
            {en
              ? 'This permanently clears conversation text, drafts and eligible candidate data.'
              : '这将永久清除会话正文、草稿与符合条件的候选数据。'}
          </p>
          <p>
            {en
              ? 'Copies of earlier exchanges in other branches will remain. Clear those branches separately to remove them.'
              : '其他分支仍会保留已复制的问答副本。如需删除，请分别清除这些分支。'}
          </p>
          <p role="status">
            {changed ? (
              en ? (
                'Could not confirm the current version. Reopen the session and check the draft.'
              ) : (
                '无法确认当前版本。请重新打开会话并核对草稿。'
              )
            ) : !preview ? (
              en ? (
                'Checking session…'
              ) : (
                '正在核对会话…'
              )
            ) : (
              <>
                <span data-session-revision={preview.revision} data-draft-revision={preview.draftRevision}>
                  {preview.hasDraft
                    ? en
                      ? 'Your saved draft will also be deleted.'
                      : '已保存的草稿也会一起删除。'
                    : en
                      ? 'No saved draft.'
                      : '没有已保存的草稿。'}
                </span>
                {preview.intervention &&
                  (en ? ' · This also removes the next intervention.' : ' · 将同时移除下一次介入设置。')}
              </>
            )}
          </p>
          <footer>
            <button type="button" onClick={close}>
              取消 / Cancel
            </button>
            <button
              type="button"
              className="primary"
              disabled={!ready}
              onClick={() => {
                if (!ready) return;
                close();
                void followChat(
                  commands.clearSession(preview).then((accepted) => (accepted ? '' : undefined)),
                );
              }}
            >
              {label}
            </button>
          </footer>
        </Modal>
      )}
    </>
  );
}
