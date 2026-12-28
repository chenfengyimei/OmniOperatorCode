import type { WebCommand } from '@omnioperator/wb-contracts';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { type Anchor, key, NotSent, type Run } from './channel.js';
import { bindWrite, matchesSave, type RecentIntent, recoverIntent, verifiedIntent } from './intent.js';
import { activeMode, modes as modeChoices } from '@omnioperator/workbench-client';
import { recoverableTurn } from './turn-recovery.js';
import type {
  ChatProps,
  Mode,
  Saved,
  Save,
  Pending,
  DraftOutcome,
  Submission,
  ChatHistory,
} from './conversation-types.js';

export type DraftEditor = ReturnType<typeof useComposerDraft>;

// One editor owns the in-memory input, its saved revision and the original
// write receipt. A later submit can finish before its own draft save.
export function useComposerDraft(
  props: Pick<
    ChatProps,
    | 'tools'
    | 'session'
    | 'anchor'
    | 'drafts'
    | 'modes'
    | 'clear'
    | 'branch'
    | 'commands'
    | 'snapshot'
    | 'retained'
    | 'defaultMode'
    | 'workerSource'
    | 'onMode'
    | 'onBusy'
    | 'active'
    | 'mirror'
    | 'projectResults'
    | 'longTurns'
    | 'permissions'
    | 'enterCreated'
    | 'expire'
    | 'expired'
    | 'direct'
  >,
  { thread, headPage }: ChatHistory,
  latest: () => void,
) {
  const { tools, session, anchor, drafts, modes, clear, branch, commands, snapshot } = props;
  const { request, error, refresh } = tools;
  const [cached] = useState(() => drafts.get(session));
  const [pending, track] = useState<Pending | undefined>(cached?.pending);
  const [conflict, compare] = useState<Saved>();
  const sending = useRef(false),
    mounted = useRef(true);
  const receiving = () => mounted.current || props.retained?.current;
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [value, edit] = useState(cached?.text ?? ''),
    [selectedMode, select] = useState<Mode | undefined>(modes.get(session) ?? cached?.mode),
    [sent, setSent] = useState<{ session: string; text: string }>();
  const worker = props.workerSource;
  const [acceptedFamily, lockFamily] = useState<{ session: string; family: 'super' | 'direct' }>();
  const family = worker
    ? 'direct'
    : ((headPage?.current.id === session ? headPage.family : undefined) ??
      (acceptedFamily?.session === session ? acceptedFamily.family : undefined));
  const allowedModes = modeChoices.filter((m) =>
    worker
      ? m === 'ask' || (worker.role === 'developer' && m === 'work')
      : !family || (family === 'super' ? m === 'build' : m !== 'build'),
  );
  const loadingModes = !!(session && tools.families && !family && headPage?.current.id !== session);
  const preferred = activeMode(
    selectedMode ?? modes.get(session) ?? cached?.mode ?? headPage?.items[0]?.mode ?? props.defaultMode,
  );
  const mode = allowedModes.includes(preferred) ? preferred : (allowedModes[0] ?? 'ask');
  const { onMode } = props;
  useLayoutEffect(() => {
    onMode?.(mode);
  }, [mode, onMode]);
  const canRead = props.active && tools.allow('chat');
  const [composing, setComposing] = useState(false);
  const [phase, setPhase] = useState<'checking' | 'sending'>(),
    [rev, revision] = useState<number | undefined>(cached?.base);
  const busy = !!phase;
  const { onBusy } = props;
  useLayoutEffect(() => onBusy?.(busy || !!pending), [busy, pending, onBusy]);
  const saving = useRef<Promise<DraftOutcome> | undefined>(undefined);
  const [savingDraft, setSavingDraft] = useState(false);
  const draftRead = useRef(0);
  // Reverting an unsaved edit to the current draft must not create a new
  // revision. Only a matching read or confirmed save establishes that baseline.
  const savedDraft = useRef<(Saved & { session: string }) | undefined>(undefined);
  const [failedRead, setFailedRead] = useState<string>();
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
  const [notSent, showNotSent] = useState<string>();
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
    if (props.mirror || !session || current?.state !== 'open' || failedRead === session) return;
    const read = ++draftRead.current;
    void loadDraft()
      .then((d) => {
        if (read !== draftRead.current) return;
        const local = drafts.get(session);
        if (local?.pending?.action === 'save') return;
        // Typing during the first read can overtake a previously cleared
        // draft. An empty slot is safe to adopt only before we have a base.
        const firstEmpty = local?.base === undefined && !d.text;
        if (local && !firstEmpty && (local.base ?? 0) !== d.revision && local.text !== d.text) {
          compare(d);
          return;
        }
        savedDraft.current = { session, text: d.text, revision: d.revision };
        if (!local) edit(d.text);
        else local.base = d.revision;
        revision(d.revision);
      })
      .catch(() => {
        if (read === draftRead.current) setFailedRead(session);
      });
    return () => {
      draftRead.current++;
    };
  }, [loadDraft, session, current?.state, failedRead, drafts, props.mirror]);
  useLayoutEffect(() => {
    if (!session || pending || drafts.has(session) || selectedMode !== undefined) return;
    const remembered = modes.get(session) ?? cached?.mode ?? headPage?.items[0]?.mode;
    if (remembered) {
      modes.set(session, remembered);
      select(remembered);
    }
  }, [session, pending, drafts, modes, selectedMode, cached, headPage]);
  useEffect(() => {
    if (sent?.session === session && thread) setSent(undefined);
  }, [sent, session, thread]);
  function write(text: string, selection: Mode, base = rev) {
    showNotSent(undefined);
    const requested = activeMode(selection);
    const choice = allowedModes.includes(requested) ? requested : mode;
    // Editing while the original save is in flight must not discard its key.
    const dirty = text !== value || drafts.get(session)?.dirty || !!conflict;
    const stored = savedDraft.current;
    if (
      !pending &&
      !conflict &&
      ((!session && !text) ||
        (stored?.session === session && stored.revision === base && stored.text === text))
    )
      drafts.delete(session);
    else drafts.set(session, { text, mode: choice, base, ...(pending && { pending }), dirty });
    modes.set(session, choice);
    edit(text);
    select(choice);
  }
  function recoverRun(run: Run, text: string) {
    if (
      run.session !== session ||
      !recoverableTurn(run) ||
      !canRestore ||
      sending.current ||
      document.hidden ||
      value ||
      anchor ||
      !text.trim()
    )
      return;
    write(text, activeMode(run.mode));
    input.current?.focus({ preventScroll: true });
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
    const body = { action: 'save', key, revision: base, text, session } satisfies WebCommand;
    const result = await request<{ revision: number }>(body).catch(async (error: unknown) => {
      if (!props.projectResults || error instanceof NotSent || !receiving()) throw error;
      // A draft acknowledgement can be lost independently of a submit.
      // Adopt only the original accepted revision, never a newer writer's text.
      const receipt = await recoverIntent(request, command, bindWrite(tools.project, body));
      if (!receipt || receipt.reference !== undefined || !receiving()) throw error;
      if (receipt.state === 'declined') {
        if (receipt.reason === 'CONFLICT') throw Error('CONFLICT');
        throw new NotSent(receipt.reason ?? 'DENIED');
      }
      const saved = await loadDraft();
      if (saved.revision !== receipt.revision || saved.text !== text) throw Error('CONFLICT');
      return saved;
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
    if (base === command.base + 1) savedDraft.current = { session, revision: base, text: command.text };
    // Never promote a concurrent revision to the base of a local edit.
    compare(next && next.revision > base ? next : undefined);
    revision(base);
    releaseSave();
  }
  async function save(command: Save): Promise<DraftOutcome> {
    try {
      const result = await persist(command);
      if (active(command)) finishSave(command, result.revision);
      else if (receiving()) {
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
          if (receiving()) setPhase(undefined);
        }
      }
      return command;
    }
  }
  const draftFits = props.longTurns ? Array.from(value).length <= 32768 : value.length <= 4096;
  function saveDraft() {
    if (
      rev === undefined ||
      failedRead === session ||
      current?.state !== 'open' ||
      conflict ||
      saving.current ||
      sending.current ||
      pending ||
      !tools.allow('chat') ||
      !draftFits ||
      ime.current
    )
      return;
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
        if (receiving()) setSavingDraft(false);
      });
  }
  function active(command: Pending) {
    return receiving() && drafts.get(session)?.pending === command;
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
      savedDraft.current = { session, revision: next.revision, text: next.text };
    }
    compare(undefined);
    revision(next.revision);
    releaseSave();
  }
  async function accepted(command: Submission) {
    // Pin the revision at dispatch, even if the save acknowledgement was
    // overtaken by the run. A later read can describe another writer's draft.
    if (command.family && active(command)) lockFamily({ session: command.target, family: command.family });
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
    if (!session && command.target) {
      // Keep the submitted turn and the mounted editor in place while the
      // first authoritative thread page is read. This avoids a blank frame
      // and lets the new session inherit its selected choices atomically.
      setSent({ session: command.target, text: command.text });
      props.permissions.delete('');
      props.enterCreated(command.target, command.created ? command.title : undefined);
      drafts.delete(session);
      track(undefined);
      return;
    }
    // Revision zero means there was no persisted draft to clear. Keep the
    // same no-op path for an unknown outcome instead of creating a save.
    if (base === undefined || base === 0) {
      drafts.delete(session);
      track(undefined);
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
    if (receiving()) track(command);
  }
  // A session can exist even if its first message was not dispatched. Keep
  // the draft there for a deliberate send, without creating another session.
  function keepDraft(target?: string, source?: Anchor) {
    pin();
    if (!target || target === session) return;
    if (!session) props.permissions.delete('');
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
    props.enterCreated(target);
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
      if (receiving()) error(e);
    } finally {
      setPhase(undefined);
    }
  }
  useLayoutEffect(() => {
    if (!props.mirror) commands.observe(thread);
  });
  const changing = !!current && commands.busy('change', session, current.revision);
  const inFlight = savingDraft && pending?.action === 'save' && pending.purpose === 'manual';
  const unavailable = busy || (!!pending && !inFlight) || !!branch.pending || changing;
  const waitingForDraft = !!session && (!current || rev === undefined || failedRead === session);
  const openSession = !!session && current?.id === session && current.state === 'open' && !loadingModes;
  const loadingDraft = openSession && rev === undefined && failedRead !== session && !pending;
  const source = anchor && !('run' in anchor) ? anchor : undefined;
  const expired = source && (props.expired || source.index !== snapshot.index);
  const archived = current?.state === 'archived';
  const canArchive = !changing && !busy && !branch.pending && (archived || !pending) && canRead;
  const canRestore =
    canRead &&
    !unavailable &&
    !waitingForDraft &&
    current?.state === 'open' &&
    !pending &&
    !conflict &&
    !composing &&
    !savingDraft &&
    !commands.clearing(session);
  // Only a deliberate text edit schedules a save. A lost save stays pinned
  // to its original key. A declined write never schedules another attempt.
  const autosave =
    props.direct &&
    !!session &&
    canRead &&
    current?.state === 'open' &&
    rev !== undefined &&
    !unavailable &&
    !conflict &&
    !waitingForDraft &&
    !savingDraft &&
    !composing &&
    !pending &&
    draftFits &&
    !!drafts.get(session)?.dirty;
  const persistEdit = useEffectEvent((text: string) => {
    if (autosave && text === value && !document.hidden) saveDraft();
  });
  useEffect(() => {
    if (!autosave) return;
    const timer = window.setTimeout(() => persistEdit(value), 900);
    return () => window.clearTimeout(timer);
  }, [autosave, value]);
  const writes = {
    active,
    accepted,
    receiving,
    pin,
    keepAfterRefusal,
    keepDraft,
    begin() {
      input.current?.focus({ preventScroll: true });
      sending.current = true;
      setPhase('sending');
      return saving.current ?? rev;
    },
    finish() {
      sending.current = false;
      setPhase(undefined);
    },
    mounted: () => mounted.current,
  };
  return {
    unavailable,
    mode,
    canRead,
    value,
    openSession,
    family,
    worker,
    canRestore,
    archived,
    canArchive,
    recoverRun,
    source,
    current,
    conflict,
    loadingDraft,
    showNotSent,
    expired,
    waitingForDraft,
    composing,
    ime,
    sending,
    input,
    rev,
    savingDraft,
    pending,
    sent,
    write,
    allowedModes,
    notSent,
    failedRead,
    setFailedRead,
    inFlight,
    busy,
    phase,
    checkButton,
    reconcile,
    comparison,
    resolve,
    quote,
    draftFits,
    setComposing,
    autosave,
    saveDraft,
    loadingModes,
    writes,
  };
}
