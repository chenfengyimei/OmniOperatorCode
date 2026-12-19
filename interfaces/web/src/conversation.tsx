import type { BranchPage, ClearPreview, ThreadPage, WebCommand } from '@omnioperator/wb-contracts';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  type Anchor,
  type Conversation,
  key,
  matchesSource,
  NotSent,
  type Reference,
  type Run,
  type Snapshot,
  type SourcePage,
  type Timeline,
  type Tools,
} from './channel.js';
import { type Bookmark, checkPage, useHistory } from './history.js';
import {
  bindWrite,
  matchesRun,
  matchesSave,
  type RecentIntent,
  verifiedIntent,
  type WriteBinding,
} from './intent.js';
import { ToolObservation } from './observations.js';
import { WorkingFolder } from './projects.js';
import type { useBranchCreation, useChatCommands } from './receipt.js';
import { Confirm, Detail, format, Icon, Mark, Modal, Status, short, Text, when } from './ui.js';

type Mode = 'ask' | 'plan' | 'build';
type Saved = { text: string; revision: number };
type Save = {
  key: string;
  action: 'save';
  base: number;
  text: string;
  purpose: 'manual' | 'submitted' | 'cleanup';
  notSent?: NotSent;
};
type DraftOutcome = number | Save | undefined;
type Submission = {
  key: string;
  action: 'submit' | 'feedback';
  binding: WriteBinding;
  target: string;
  source?: Anchor;
  draft: number | undefined | Promise<DraftOutcome>;
};
type Pending = { key: string; action: 'create'; binding: WriteBinding } | Submission | Save;
export type ComposerDraft = { text: string; mode: Mode; base: number | undefined; pending?: Pending };
type Props = {
  tools: Tools;
  active: boolean;
  snapshot: Snapshot;
  session: string;
  epoch: number;
  anchor: Reference | undefined;
  expired: boolean;
  expire: (source: Anchor, target: string) => void;
  drafts: Map<string, ComposerDraft>;
  branch: ReturnType<typeof useBranchCreation>;
  followChat: (operation: Promise<string | undefined>) => Promise<void>;
  commands: ReturnType<typeof useChatCommands>;
  bookmarks: Map<string, Bookmark>;
  unavailable: () => void;
  title: (name: string) => void;
  clear: () => void;
  choose: (id: string) => void;
  inspect: (id: string) => void;
  reviews: (r: { session: string; ids: string[] }) => void;
  inbox: () => void;
  files: () => void;
  projects: () => void;
  events: Timeline['events'];
};
const saveLabels = {
  manual: ['草稿保存待核查', 'Draft save unconfirmed'],
  submitted: ['消息已受理，原草稿保存待核查', 'Message accepted. Original draft save unconfirmed.'],
  cleanup: ['消息已受理，草稿清理待核查', 'Message accepted. Draft cleanup unconfirmed.'],
};
const checkLabels = {
  manual: ['核查原保存', 'Check original save'],
  submitted: ['核查原保存并清理已发送的草稿', 'Check save and clear sent draft'],
  cleanup: ['核查草稿清理', 'Check draft cleanup'],
};
const textModes = { ask: ['咨询', 'Ask'], plan: ['规划', 'Plan'], build: ['构建', 'Build'] };
function Turn({
  run,
  commands,
  tools,
  events,
  inspect,
  inbox,
}: Pick<Props, 'tools' | 'events' | 'inspect' | 'inbox' | 'commands'> & { run: Run }) {
  const { lang: en } = tools;
  const blocked =
    !tools.allow('chat') || commands.clearing(run.session) || commands.busy('control', run.id, run.revision);
  const [observing, observe] = useState(false);
  const relevant = events.filter((e) => e.run === run.id);
  const diff = run.input.lastIndexOf('\n\n[Diff reference ');
  const split = Math.max(diff, run.input.lastIndexOf('\n\n[Source reference '));
  const text = run.answer || (run.state === 'running' ? relevant.map((e) => e.text ?? '').join('') : '');
  const timeline = relevant.filter((e) => !e.text);
  const cancellable = ['queued', 'running', 'approval', 'paused'].includes(run.state);
  async function control(command: 'pause' | 'resume' | 'cancel') {
    await commands.control(run, command);
  }
  return (
    <article className="turn" data-turn={run.id}>
      <div className="question">
        {split < 0 ? (
          run.input
        ) : (
          <>
            {run.input.slice(0, split)}
            <details>
              <summary>
                {split === diff ? (en ? 'Diff reference' : '差异引用') : en ? 'Source reference' : '源码引用'}
              </summary>
              {run.input.slice(split + 2)}
            </details>
          </>
        )}
      </div>
      <header>
        <Mark size={24} />
        <b>Main</b>
        <small>{when(run.created)}</small>
        <Status state={run.state} en={en} />
      </header>
      {text && <Text value={text} />}
      {run.reason && (
        <p className="warning">
          {run.reason === 'TEST_FAILED'
            ? en
              ? 'The pinned test failed. Review the original candidate for the test result.'
              : '原测试未通过。请在原候选的差异与证据中查看复验结果。'
            : run.reason +
              (en
                ? ' · Inspect the original request before continuing.'
                : ' · 继续前请在核查中心查看原操作。')}
        </p>
      )}
      {run.state === 'running' && !text && (
        <p className="muted">{en ? 'Waiting for the next event…' : '正在等待下一条执行事件…'}</p>
      )}
      {/* The thread can arrive before its events. Keep the disclosure in place
          so the first event cannot move Cancel between pointerdown and up. */}
      {(cancellable || timeline.length > 0) && (
        <details className="timeline">
          <summary>
            {en ? 'Timeline' : '执行时间线'} · {timeline.length || '—'}
          </summary>
          {!timeline.length && (
            <p>
              {en
                ? 'No timeline entries for this run in the current view.'
                : '当前视图暂无本次运行的时间线记录。'}
            </p>
          )}
          {timeline.map((e) => (
            <p key={e.sequence}>
              <code>#{e.sequence}</code> {e.kind} · {when(e.at)}
            </p>
          ))}
        </details>
      )}
      <div className="wrap">
        {run.review && (
          <button type="button" className="outline" onClick={() => inspect(run.id)}>
            <Icon name="diff" />
            {en ? 'Inspect changes' : '审查差异与证据'}
          </button>
        )}
        {run.mode === 'build' && (
          <button
            type="button"
            className="outline"
            aria-expanded={observing}
            onClick={() => observe((v) => !v)}
          >
            {run.terminal ? (en ? 'Observe terminal' : '终端观察') : en ? 'Tool trace' : '工具轨迹'}
          </button>
        )}
        {run.state === 'approval' && (
          <button type="button" className="primary" onClick={inbox}>
            {en ? 'View approval' : '查看审批范围'}
          </button>
        )}
        {['queued', 'paused'].includes(run.state) && (
          <button
            type="button"
            className="outline"
            disabled={blocked}
            onClick={() => void control(run.state === 'paused' ? 'resume' : 'pause')}
          >
            {run.state === 'paused' ? (en ? 'Resume' : '继续') : en ? 'Pause' : '暂停'}
          </button>
        )}
        {cancellable && (
          <Confirm
            label={en ? 'Cancel run' : '取消运行'}
            title={en ? 'Cancel this run?' : '取消本次运行？'}
            disabled={blocked}
            run={() => control('cancel')}
          >
            <p>
              {short(run.id)} ·{' '}
              {en
                ? 'Disclosed content cannot be recalled. Unknown effects remain under review.'
                : '已经外发的内容无法撤回。效果未明的工程操作仍需核查。'}
            </p>
          </Confirm>
        )}
      </div>
      {observing && <ToolObservation key={run.revision} tools={tools} run={run.id} />}
    </article>
  );
}
function BranchContext({ thread, tools }: { thread: ThreadPage; tools: Tools }) {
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
            {ordinal} · {Array.from(exchange.input).slice(0, 64).join('')}
            {exchange.input.length > 64 ? '…' : ''}
          </summary>
          <Detail data={exchange} />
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

function ClearSession({
  thread,
  tools,
  draftRevision,
  disabled,
  commands,
  followChat,
}: Pick<Props, 'tools' | 'commands' | 'followChat'> & {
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
  return (
    <>
      <button type="button" className="outline" disabled={disabled} onClick={() => void open()}>
        {label}
      </button>
      {review && (
        <Modal title={en ? 'Clear session content?' : '清除会话内容？'} close={close}>
          <b>{current.title}</b>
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
                {en ? 'Session revision' : '会话修订'} {preview.revision} ·{' '}
                {preview.hasDraft
                  ? (en ? 'Saved draft revision' : '已保存草稿修订') + ' ' + preview.draftRevision
                  : en
                    ? 'No saved draft'
                    : '无已保存草稿'}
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

export function Chat(props: Props) {
  const { tools, snapshot, session, epoch, choose, events, anchor, clear } = props;
  const { request, error, lang: en, refresh } = tools;
  const { drafts, title, bookmarks, unavailable: missing } = props;
  const [cached] = useState(() => drafts.get(session));
  const [pending, track] = useState<Pending | undefined>(cached?.pending);
  const [conflict, compare] = useState<Saved>();
  const sending = useRef(false),
    mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { scroller, scroll, thread, more, page, paging, latest } = useHistory({
    session,
    epoch,
    tools,
    events,
    title,
    bookmarks,
    unavailable: missing,
  });
  const { reviews } = props;
  useLayoutEffect(() => {
    reviews({ session, ids: thread?.items.filter((r) => r.review).map((r) => r.id) ?? [] });
  }, [session, thread, reviews]);
  const [value, edit] = useState(cached?.text ?? ''),
    [mode, select] = useState<Mode>(cached?.mode ?? 'ask');
  const [phase, setPhase] = useState<'checking' | 'sending'>(),
    [rev, revision] = useState<number | undefined>(cached?.base);
  const busy = !!phase;
  const saving = useRef<Promise<DraftOutcome> | undefined>(undefined);
  const [savingDraft, setSavingDraft] = useState(false);
  const draftRead = useRef(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const quote = useRef<HTMLButtonElement>(null);
  const checkButton = useRef<HTMLButtonElement>(null);
  const comparison = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(false);
  useLayoutEffect(() => {
    if (!returnFocus.current || pending || busy) return;
    returnFocus.current = false;
    if (document.hidden || document.activeElement !== document.body) return;
    const target = comparison.current ?? input.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [pending, busy]);
  function releaseSave() {
    returnFocus.current = document.activeElement === checkButton.current && !document.hidden;
    track(undefined);
  }
  useEffect(() => {
    if (anchor) quote.current?.focus();
  }, [anchor]);
  const current = thread?.current,
    ime = useRef(false);
  const enIndex = en ? 1 : 0;
  const loadDraft = useCallback(async () => {
    const row = await request<Saved & { trust: number }>({ action: 'draft', session });
    if (
      row.trust !== tools.project.trust ||
      typeof row.text !== 'string' ||
      !Number.isSafeInteger(row.revision) ||
      row.revision < 0
    )
      throw Error('REVIEW');
    return row;
  }, [request, session, tools.project.trust]);
  useEffect(() => {
    if (!session || current?.state !== 'open') return;
    const read = ++draftRead.current;
    void loadDraft()
      .then((d) => {
        if (read !== draftRead.current) return;
        const local = drafts.get(session);
        if (local?.pending?.action === 'save') return;
        if (local && (local.base ?? 0) !== d.revision && local.text !== d.text) {
          compare(d);
          return;
        }
        if (!local) edit(d.text);
        else local.base = d.revision;
        revision(d.revision);
      })
      .catch((e) => {
        if (read === draftRead.current) error(e);
      });
    return () => {
      draftRead.current++;
    };
  }, [loadDraft, session, current?.state, error, drafts]);
  function write(text: string, choice: Mode, base = rev) {
    // Editing while the original save is in flight must not discard its key.
    drafts.set(session, { text, mode: choice, base, ...(pending && { pending }) });
    edit(text);
    select(choice);
  }
  function resolve(row: Saved, keep: boolean) {
    compare(undefined);
    revision(row.revision);
    if (keep) write(value, mode, row.revision);
    else {
      drafts.delete(session);
      edit(row.text);
    }
  }
  async function persist(command: Save): Promise<Saved> {
    const { text, key, base } = command;
    const result = await request<{ revision: number }>({
      action: 'save',
      key,
      revision: base,
      text,
      session,
    });
    if (result.revision !== base + 1) throw Error('REVIEW');
    return { text, revision: result.revision };
  }
  function finishSave(command: Save, base: number, next?: Saved) {
    if (!active(command)) return;
    draftRead.current++;
    const local = drafts.get(session);
    if (
      local &&
      base === command.base + 1 &&
      local.text === command.text &&
      (!next || next.revision === base)
    )
      drafts.delete(session);
    else if (local) {
      delete local.pending;
      local.base = base;
    }
    // Never promote a concurrent revision to the base of a local edit.
    compare(next && next.revision > base ? next : undefined);
    revision(base);
    releaseSave();
  }
  async function save(command: Save): Promise<DraftOutcome> {
    try {
      const result = await persist(command);
      if (active(command)) finishSave(command, result.revision);
      else if (mounted.current) {
        // A submit may have overtaken this save. Its own key stays pinned.
        const local = drafts.get(session);
        if (local?.pending?.action === 'submit' || local?.pending?.action === 'feedback') {
          draftRead.current++;
          local.base = result.revision;
          revision(result.revision);
        }
      }
      return result.revision;
    } catch (e) {
      if (e instanceof NotSent) {
        command.notSent = e;
        if (active(command)) {
          finishSave(command, command.base);
          error(e);
        }
        return undefined;
      }
      // A transport error labelled CONFLICT is not proof of refusal.
      // Only the host's original receipt can release the edit for comparison.
      if (active(command) && e instanceof Error && e.message === 'CONFLICT') {
        setSavingDraft(false);
        setPhase('checking');
        try {
          await inspectSave(command);
        } finally {
          if (mounted.current) setPhase(undefined);
        }
      }
      return command;
    }
  }
  function saveDraft() {
    if (rev === undefined || !current || conflict || saving.current || sending.current || pending) return;
    const command: Save = { action: 'save', purpose: 'manual', key: key(), text: value, base: rev };
    pin(command);
    setSavingDraft(true);
    saving.current = save(command)
      .catch((e) => {
        if (active(command)) error(e);
        return command;
      })
      .finally(() => {
        saving.current = undefined;
        if (mounted.current) setSavingDraft(false);
      });
  }
  function active(command: Pending) {
    return mounted.current && drafts.get(session)?.pending === command;
  }
  function finishCleanup(command: Save, next: Saved) {
    if (!active(command)) return;
    draftRead.current++;
    // A refused clear leaves the submitted revision on the host. Keep the
    // empty local edit in this binding until a newer revision is observed.
    if (next.revision === command.base) {
      drafts.set(session, { text: '', mode, base: command.base });
      edit('');
    } else {
      drafts.delete(session);
      edit(next.text);
    }
    compare(undefined);
    revision(next.revision);
    releaseSave();
  }
  async function accepted(command: Submission) {
    // Pin the revision at dispatch, even if the save acknowledgement was
    // overtaken by the run. A later read can describe another writer's draft.
    const base = await command.draft;
    if (!active(command)) return;
    draftRead.current++;
    compare(undefined);
    edit('');
    clear();
    latest();
    refresh();
    if (typeof base === 'object') {
      // The message is already accepted. Resolve its independent save first.
      const original: Save = { ...base, purpose: 'submitted' };
      drafts.set(session, { text: '', mode, base: base.base, pending: original });
      track(original);
      return;
    }
    if (session !== command.target || !base) {
      drafts.delete(session);
      track(undefined);
      choose(command.target);
      return;
    }
    await cleanupDraft(base);
  }
  async function cleanupDraft(base: number) {
    // Acknowledging the run never acknowledges the separate draft write.
    // Switch keys before dispatch so a remount can only query this save.
    const cleanup: Save = { action: 'save', purpose: 'cleanup', key: key(), base, text: '' };
    drafts.set(session, { text: '', mode, base, pending: cleanup });
    track(cleanup);
    try {
      finishCleanup(cleanup, await persist(cleanup));
    } catch (e) {
      if (!active(cleanup)) return;
      if (e instanceof NotSent) {
        finishCleanup(cleanup, { text: '', revision: base });
        error(e);
      } else if (e instanceof Error && e.message === 'CONFLICT') {
        try {
          await inspectSave(cleanup);
        } catch (reason) {
          if (active(cleanup)) error(reason);
        }
      } else error(Error('REVIEW'));
    }
  }
  // Pin the command before sending. A lost reply or remounted composer must
  // reconcile the original key and must never silently create a second run.
  function pin(command?: Pending) {
    if (command) drafts.set(session, { text: value, mode, base: rev, pending: command });
    else {
      const local = drafts.get(session);
      if (local) delete local.pending;
    }
    if (mounted.current) track(command);
  }
  // A session can exist even if its first message was not dispatched. Keep
  // the draft there for a deliberate send, without creating another session.
  function keepDraft(target?: string, source?: Anchor) {
    pin();
    if (!target || target === session) return;
    if (drafts.has(target)) {
      // The user may already have selected the newly listed conversation
      // and edited its draft while the original receipt was pending.
      error(Error('CONFLICT'));
      return;
    }
    drafts.set(target, { text: value, mode, base: 0 });
    drafts.delete(session);
    // A refused first submit can still have created its conversation. Keep
    // the original selection visible, but never transfer it as ready to send.
    if (source) props.expire(source, target);
    else clear();
    choose(target);
    refresh();
  }
  async function inspectSave(command: Save) {
    if (command.notSent) {
      finishSave(command, command.base);
      error(command.notSent);
      return;
    }
    const { intent } = await request<{ intent: RecentIntent | null }>({
      action: 'lookup',
      intent: command.key,
    });
    if (!intent || !(await matchesSave(tools.project, session, command, intent))) throw Error('REVIEW');
    if (!active(command)) return;
    const row = await loadDraft();
    if (!active(command)) return;
    const accepted = intent.state === 'accepted';
    const base = command.base + (accepted ? 1 : 0);
    if (row.revision < base || (accepted && row.revision === base && row.text !== command.text))
      throw Error('REVIEW');
    if (command.purpose === 'manual') finishSave(command, base, row);
    else if (command.purpose === 'submitted' && accepted && row.revision === base) await cleanupDraft(base);
    else finishCleanup(command, row);
    if (!accepted && intent.reason && intent.reason !== 'CONFLICT') error(Error(intent.reason));
  }
  async function keepAfterRefusal(command: Submission) {
    const outcome = await command.draft;
    if (!active(command)) return;
    if (command.source && command.target === session) props.expire(command.source, session);
    if (typeof outcome === 'object') pin(outcome);
    else keepDraft(command.target, command.source);
  }
  async function reconcile() {
    if (!pending || busy) return;
    setPhase('checking');
    try {
      if (pending.action === 'save') {
        await inspectSave(pending);
        return;
      }
      const { intent } = await request<{ intent: RecentIntent | null }>({
        action: 'lookup',
        intent: pending.key,
      });
      if (!active(pending)) return;
      const result = await verifiedIntent(pending, pending.binding, intent);
      if (!active(pending)) return;
      if (!result) throw Error('REVIEW');
      if (result.state === 'declined') {
        if (pending.action === 'create') keepDraft();
        else await keepAfterRefusal(pending);
        if (result.reason) error(Error(result.reason));
        return;
      }
      if (pending.action === 'create') {
        keepDraft(result.reference, source);
        return;
      }
      await accepted(pending);
    } catch (e) {
      if (mounted.current) error(e);
    } finally {
      setPhase(undefined);
    }
  }
  const { branch, followChat, commands } = props;
  useLayoutEffect(() => commands.observe(thread));
  const changing = !!current && commands.busy('change', session, current.revision);
  const inFlight = savingDraft && pending?.action === 'save' && pending.purpose === 'manual';
  const unavailable = busy || (!!pending && !inFlight) || !!branch.pending || changing;
  // Count only the free text here. The host checks the assembled reference
  // and model prompt independently before it queues the run.
  const bytes = value.length > 4096 && value.length <= 8000 ? new TextEncoder().encode(value).byteLength : 0;
  const tooLong = value.length > 8000 || bytes > 16384;
  const waitingForDraft = !!session && (!current || rev === undefined);
  const source = anchor && !('run' in anchor) ? anchor : undefined;
  const expired = source && (props.expired || source.index !== snapshot.index);
  // Navigation or a different selection ends a read-only check. A late
  // reply cannot start a write, even on a return to the same conversation.
  const checking = useRef(0);
  const canRead = props.active && tools.allow('chat');
  // biome-ignore lint/correctness/useExhaustiveDependencies: bind the read to this view and selection.
  useLayoutEffect(() => {
    return () => {
      checking.current++;
    };
  }, [canRead, source, snapshot.index, current?.revision, conflict]);
  async function send() {
    if (
      unavailable ||
      expired ||
      !canRead ||
      sending.current ||
      conflict ||
      !value.trim() ||
      tooLong ||
      ime.current ||
      !snapshot.model ||
      waitingForDraft
    )
      return;
    sending.current = true;
    setPhase('sending');
    const draft = saving.current ?? rev;
    let target: Conversation | undefined = current;
    let submission: Submission | undefined;
    try {
      if (source) {
        const visit = checking.current;
        const { file, digest, index, line, end } = source;
        try {
          const page = await request<SourcePage>({
            action: 'source',
            file,
            digest,
            index,
            after: line - 1,
          });
          if (visit !== checking.current || document.hidden) return;
          if (!matchesSource(source, line - 1, end, page)) throw Error('CONFLICT');
        } catch (reason) {
          if (visit !== checking.current) return;
          if (reason instanceof Error && ['CONFLICT', 'DENIED'].includes(reason.message)) {
            props.expire(source, session);
            refresh();
          } else error(reason);
          return;
        }
      }
      if (!target) {
        const create = {
          action: 'create',
          title: Array.from(value.trim().replace(/\s+/g, ' ')).slice(0, 48).join(''),
          key: key(),
        } satisfies WebCommand;
        pin({ key: create.key, action: 'create', binding: bindWrite(tools.project, create) });
        target = await request<Conversation>(create);
      }
      if (!mounted.current) return;
      const body = { key: key(), text: value, mode, revision: target.revision, session: target.id };
      let message: Extract<WebCommand, { action: 'submit' | 'feedback' }>;
      if (anchor && 'run' in anchor) {
        const { run, ...change } = anchor;
        message = { action: 'feedback', ...body, run, change };
      } else message = { action: 'submit', ...body, ...(anchor ? { anchor } : {}) };
      const command: Submission = {
        key: body.key,
        action: message.action,
        binding: bindWrite(tools.project, message),
        target: target.id,
        ...(source && { source }),
        draft,
      };
      submission = command;
      pin(command);
      const result = await request<Record<string, unknown>>(message);
      if (!matchesRun(command.target, result)) throw Error('REVIEW');
      await accepted(command);
    } catch (e) {
      if (mounted.current) {
        if (e instanceof NotSent) {
          if (submission) await keepAfterRefusal(submission);
          else keepDraft(target?.id, source);
          error(e);
        } else error(Error('REVIEW'));
      }
      refresh();
    } finally {
      sending.current = false;
      setPhase(undefined);
    }
  }
  async function change(state: 'archive' | 'resume') {
    if (!current) return;
    await followChat(
      commands.change(current, state).then((accepted) => (accepted && state !== 'resume' ? '' : undefined)),
    );
  }
  const archived = current?.state === 'archived';
  const tips: Record<Mode, string[]> = {
    ask: ['解释当前问题，先列出需要补充的信息', 'Explain this problem and identify missing information'],
    plan: [
      '把需求拆分为可验证的步骤，列出风险与依赖',
      'Break this goal into verifiable steps, risks and dependencies',
    ],
    build: [
      '修复授权范围内的问题，运行固定测试，提供候选差异',
      'Fix the issue within scope and verify the candidate with the pinned tests',
    ],
  };
  return (
    <section className="chat">
      <div ref={scroller} onScroll={scroll} className="scroll">
        <div className="feed">
          {current && (
            <div className="bar tools">
              <code>{short(session)}</code>
              {current.parent && (
                <button type="button" onClick={() => choose(current.parent ?? '')}>
                  ↖ {short(current.parent)}
                </button>
              )}
              <span className="spacer" />
              <button
                type="button"
                disabled={unavailable || !tools.allow('chat')}
                onClick={() =>
                  void followChat(branch.create(current.title.slice(0, 96) + (en ? ' · Branch' : ' · 分支')))
                }
              >
                <Icon name="branch" />
                {en ? 'Branch' : '分支'}
              </button>
              {branch.pending && (
                <div className="wrap" role="status">
                  <span>
                    {branch.pending.state === 'sending'
                      ? en
                        ? 'Creating branch…'
                        : '正在创建分支…'
                      : en
                        ? 'Branch unconfirmed'
                        : '分支待核查'}{' '}
                    · <code>{short(branch.pending.key)}</code>
                  </span>
                  {branch.pending.state !== 'sending' && (
                    <button
                      type="button"
                      data-testid="branch-lookup"
                      disabled={branch.pending.state === 'checking'}
                      onClick={() => void followChat(branch.inspect())}
                    >
                      {en ? 'Check original branch' : '核查原分支'}
                    </button>
                  )}
                </div>
              )}
              <button
                type="button"
                disabled={
                  changing || busy || !!branch.pending || (!archived && !!pending) || !tools.allow('chat')
                }
                onClick={() => void change(archived ? 'resume' : 'archive')}
              >
                {archived ? (en ? 'Restore' : '恢复') : en ? 'Archive' : '归档'}
              </button>
              {archived && pending && (
                <span role="status">
                  {en
                    ? 'Restore to check the original request. Nothing will be resent.'
                    : '恢复会话后可核查原请求，不会重发。'}
                </span>
              )}
              {props.active && thread && (
                <ClearSession
                  key={current.revision}
                  thread={thread}
                  tools={tools}
                  commands={commands}
                  followChat={followChat}
                  draftRevision={rev}
                  disabled={
                    unavailable ||
                    savingDraft ||
                    !!conflict ||
                    (!archived && waitingForDraft) ||
                    commands.hasControl(session) ||
                    !tools.allow('chat')
                  }
                />
              )}
            </div>
          )}
          {thread?.next != null && (
            <button type="button" className="older" disabled={paging} onClick={() => void page(true)}>
              {en ? 'Load earlier' : '加载更早记录'} ↑
            </button>
          )}
          {thread && <BranchContext key={session + '-' + thread.cursor} thread={thread} tools={tools} />}
          {thread?.items.toReversed().map((r) => (
            <Turn
              key={r.id}
              run={r}
              commands={commands}
              tools={tools}
              inbox={props.inbox}
              inspect={props.inspect}
              events={events}
            />
          ))}
          {(!session || thread?.items.length === 0) && (
            <div className="welcome">
              <Mark size={46} />
              <h1>{en ? 'What would you like to work on?' : '今天想完成什么？'}</h1>
              <p>
                {en
                  ? 'Start a conversation, plan a change or request an isolated build.'
                  : '先聊聊问题，制定计划，或在隔离环境中验证改动。'}
              </p>
              <div className="workspace-links">
                <WorkingFolder name={tools.project.name} en={en} show={props.projects} />
                <button type="button" onClick={props.files}>
                  {en ? 'Browse files' : '浏览文件'}
                  <Icon name="arrow" size={14} />
                </button>
              </div>
              <div className="prompts">
                {(['ask', 'plan', 'build'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={unavailable}
                    onClick={() => {
                      write(value || (tips[m][enIndex] ?? ''), m);
                      input.current?.focus();
                    }}
                  >
                    <Icon name={m === 'ask' ? 'chat' : m === 'build' ? 'code' : 'task'} />
                    {
                      [
                        { ask: '分析问题', plan: '拆解需求', build: '修复并验证' },
                        { ask: 'Analyze', plan: 'Plan steps', build: 'Fix & test' },
                      ][enIndex]?.[m]
                    }
                  </button>
                ))}
              </div>
            </div>
          )}
          {!!thread?.offset && (
            <button className="older" type="button" disabled={paging} onClick={() => void page(false)}>
              {en ? 'Load newer' : '加载较新记录'} ↓
            </button>
          )}
        </div>
      </div>
      {(more || !!thread?.offset) && (
        <button type="button" className="latest" onClick={latest}>
          ↓ {en ? 'Latest' : '回到最新'}
        </button>
      )}
      {session && !current && (
        <p role="status" className="muted">
          {en ? 'Checking conversation…' : '正在读取会话…'}
        </p>
      )}
      {!archived && (!session || !!current) && (
        <div className="composeWrap">
          {!snapshot.model && (
            <div className="warning">
              {en
                ? 'No model bound. Configure a model in the local CLI first.'
                : '尚未绑定模型。请在本机通过 omnicode model 配置后刷新。'}
            </div>
          )}
          {!tools.allow('chat') ? (
            <p className="muted">{en ? 'No chat access for this page' : '当前页面未授予会话操作权限'}</p>
          ) : (
            <form
              autoComplete="off"
              className="composer"
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              {pending && !inFlight && (!busy || (pending.action === 'save' && phase === 'checking')) && (
                <div className="draft-conflict">
                  <p role="status">
                    {pending.action === 'save'
                      ? saveLabels[pending.purpose][enIndex]
                      : en
                        ? 'Awaiting confirmation'
                        : '等待确认受理结果'}{' '}
                    · <code>{short(pending.key)}</code>
                  </p>
                  <button
                    ref={checkButton}
                    type="button"
                    aria-disabled={busy || undefined}
                    aria-busy={busy || undefined}
                    onKeyDown={(e) => {
                      if (e.repeat && e.key === 'Enter') e.preventDefault();
                    }}
                    onClick={() => void reconcile()}
                  >
                    {pending.action === 'save'
                      ? checkLabels[pending.purpose][enIndex]
                      : en
                        ? 'Inspect original request'
                        : '按原请求核查'}
                  </button>
                </div>
              )}
              {!pending && conflict && (
                <div className="draft-conflict" ref={comparison} tabIndex={-1} role="alert">
                  <strong>{en ? 'Draft updated elsewhere' : '另一个客户端已保存新草稿'}</strong>
                  <pre>{conflict.text || (en ? 'Empty draft' : '空草稿')}</pre>
                  <div className="bar">
                    <button type="button" onClick={() => resolve(conflict, false)}>
                      {en ? 'Use saved draft' : '使用已保存的草稿'}
                    </button>
                    <button type="button" onClick={() => resolve(conflict, true)}>
                      {en ? 'Keep my edits' : '保留本地编辑'}
                    </button>
                  </div>
                </div>
              )}
              {anchor && (
                <button
                  className="chip"
                  type="button"
                  ref={quote}
                  aria-description={en ? 'Remove reference' : '移除引用'}
                  onClick={() => {
                    clear();
                    input.current?.focus();
                  }}
                >
                  {'run' in anchor &&
                    (anchor.side === 'base' ? (en ? 'Base · ' : '基准 · ') : en ? 'Candidate · ' : '候选 · ')}
                  {anchor.file} · L{anchor.line}
                  {anchor.end > anchor.line ? '–' + anchor.end : ''}
                  <Icon name="close" />
                </button>
              )}
              {expired && (
                <p className="warning" role="status">
                  {en
                    ? 'Reference expired. Rescan and select the lines again, or remove the reference.'
                    : '引用已失效。请重新扫描并选行，或移除引用。'}
                </p>
              )}
              {value.length > 4096 && (
                <p className={tooLong ? 'warning' : 'muted'} role="status">
                  {value.length > 8000
                    ? (en ? 'Shorten by ' : '请缩短 ') +
                      format(value.length - 8000) +
                      (en ? ' UTF-16 units before sending.' : ' 个 UTF-16 码元，原文已保留。')
                    : bytes > 16384
                      ? (en ? 'Shorten by ' : '请缩短 ') +
                        format(bytes - 16384) +
                        (en ? ' UTF-8 bytes before sending.' : ' 个 UTF-8 字节，原文已保留。')
                      : (en
                          ? 'Draft saving is limited to 4,096 units. Remaining before references: '
                          : '保存草稿上限 4,096，加入引用前可再输入 ') + format(8000 - value.length)}
                </p>
              )}
              <textarea
                autoComplete="off"
                ref={input}
                aria-label={en ? 'Message' : '消息'}
                placeholder={en ? 'Describe a task or ask a question…' : '描述任务或提出问题…'}
                rows={3}
                value={value}
                aria-invalid={tooLong}
                onChange={(e) => {
                  write(e.target.value, mode);
                }}
                onFocus={() => {
                  // A blur can interrupt composition without compositionend.
                  // A new focus starts a new editing interval.
                  ime.current = false;
                }}
                onCompositionStart={() => {
                  ime.current = true;
                }}
                onCompositionEnd={() => {
                  ime.current = false;
                }}
                disabled={unavailable}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Enter' &&
                    !e.shiftKey &&
                    !ime.current &&
                    !e.nativeEvent.isComposing &&
                    e.keyCode !== 229
                  ) {
                    e.preventDefault();
                    // A held Enter can outlive the focused lookup button.
                    if (!e.repeat) void send();
                  }
                }}
              />
              <div className="bar">
                <button type="button" aria-label={en ? 'Reference source' : '引用源码'} onClick={props.files}>
                  <Icon name="add" size={20} />
                </button>
                <div className="seg">
                  {(['ask', 'plan', 'build'] as const).map((m) => (
                    <button
                      type="button"
                      disabled={unavailable}
                      onClick={() => write(value, m)}
                      aria-pressed={mode === m}
                      key={m}
                    >
                      {textModes[m][enIndex]}
                    </button>
                  ))}
                </div>
                <span className="spacer" />
                {session && (
                  <button
                    type="button"
                    disabled={
                      unavailable || savingDraft || !!conflict || rev === undefined || value.length > 4096
                    }
                    onClick={saveDraft}
                  >
                    {en ? 'Save draft' : '保存草稿'}
                  </button>
                )}
                <button
                  type="submit"
                  className="primary send"
                  aria-label={en ? 'Send' : '发送'}
                  disabled={
                    unavailable ||
                    !!expired ||
                    !!conflict ||
                    !value.trim() ||
                    tooLong ||
                    !snapshot.model ||
                    waitingForDraft
                  }
                >
                  <Icon name="send" size={21} />
                </button>
              </div>
            </form>
          )}
          {snapshot.model && (
            <details className="outbound">
              <summary>
                {snapshot.model.provider === 'go'
                  ? en
                    ? 'External model · review disclosure'
                    : '外部模型 · 查看披露范围'
                  : en
                    ? 'Local model · review inputs'
                    : '本机模型 · 查看输入范围'}
              </summary>
              <p>
                {en
                  ? 'The prompt may include your text, selected lines and up to 12 previous exchanges, including branch context.'
                  : '请求可能包含当前文本、所选引用和最近至多 12 轮对话（含分支上下文）。'}
              </p>
              {mode === 'build' && (
                <p>
                  {en
                    ? 'Building requires separate approval for the file scope and isolated tests.'
                    : '构建还需核准文件清单、可写范围及隔离测试。'}
                </p>
              )}
              <p>
                {snapshot.model.provider === 'go'
                  ? en
                    ? 'Check the exact scope in the approval inbox before anything is sent.'
                    : '发送前请在审批中心核对实际披露内容。'
                  : en
                    ? 'The local service receives the request on submit. Check its forwarding policy.'
                    : '提交后由回环服务接收，请确认该服务的转发策略。'}
              </p>
            </details>
          )}
          <div className="bar caption">
            <span>{snapshot.model?.model ?? '—'}</span>
            <span className="spacer" />
            <span>
              {mode === 'build'
                ? en
                  ? 'Requires approval · Candidate only'
                  : '需审批 · 仅生成候选'
                : 'Shift + Enter ' + (en ? 'for a new line' : '换行')}
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
