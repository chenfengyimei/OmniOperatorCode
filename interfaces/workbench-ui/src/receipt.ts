import type { ClearPreview, WebCommand } from '@omnioperator/wb-contracts';
import { useRef, useState } from 'react';
import { conversationName } from './request-text.js';
import { type Conversation, key, NotSent, type Run, type Thread, type Tools } from './channel.js';
import {
  bindWrite,
  type DeliveryCommand,
  type Intent,
  matchesTicket,
  type Pending,
  type RecentIntent,
  recoverIntent,
  verifiedIntent,
  type WriteBinding,
} from './intent.js';

// Branching never transfers the parent's draft. Keep each outstanding create
// with the project binding so that changing conversations cannot drop its key.
type Branch = { key: string; binding: WriteBinding; state: 'sending' | 'unknown' | 'checking' };
export function useBranchCreation(tools: Tools, selected: string) {
  const [entries, set] = useState(() => new Map<string, Branch>());
  const active = useRef(new Set<string>());
  function update(parent: string, entry?: Branch) {
    set((previous) => {
      const next = new Map(previous);
      if (entry) next.set(parent, entry);
      else next.delete(parent);
      return next;
    });
  }
  async function create(row: Conversation) {
    const parent = row.id;
    if (!parent || entries.has(parent) || active.current.has(parent) || !tools.allow('chat')) return;
    const title =
      Array.from(conversationName(row, tools.lang)).slice(0, 96).join('') +
      (tools.lang ? ' · Branch' : ' · 分支');
    const command = { action: 'create', key: key(), parent, title } satisfies WebCommand;
    const original = { key: command.key, binding: bindWrite(tools.project, command) };
    active.current.add(parent);
    update(parent, { ...original, state: 'sending' });
    try {
      const child = await tools.request<Conversation>(command);
      if (child.parent !== parent || !child.id || child.id === parent) throw Error('REVIEW');
      update(parent);
      return child.id;
    } catch (e) {
      if (e instanceof NotSent) {
        update(parent);
        tools.error(e);
      } else update(parent, { ...original, state: 'unknown' });
    } finally {
      active.current.delete(parent);
      tools.refresh();
    }
    return undefined;
  }
  async function inspect(parent = selected) {
    const pending = entries.get(parent);
    if (pending?.state !== 'unknown' || active.current.has(parent)) return;
    active.current.add(parent);
    update(parent, { ...pending, state: 'checking' });
    try {
      const { intent } = await tools.request<{ intent: RecentIntent | null }>({
        action: 'lookup',
        intent: pending.key,
      });
      const result = await verifiedIntent({ action: 'create', key: pending.key }, pending.binding, intent);
      if (!result || (result.state === 'accepted' && result.reference === parent)) throw Error('REVIEW');
      update(parent);
      tools.refresh();
      if (result.state === 'accepted') return result.reference;
      tools.error(Error(result.reason || 'DENIED'));
    } catch (e) {
      update(parent, pending);
      tools.error(e);
    } finally {
      active.current.delete(parent);
    }
    return undefined;
  }
  return { pending: entries.get(selected), entries, create, inspect };
}

type Change = Extract<WebCommand, { action: 'change' }>;
type Control = Extract<WebCommand, { action: 'control' }>;
type Command =
  | (Omit<Change, 'key' | 'state'> & { state: 'archive' | 'resume' })
  | Omit<Extract<WebCommand, { action: 'pinSession' }>, 'key'>
  | Omit<Extract<WebCommand, { action: 'renameSession' }>, 'key'>
  | Omit<Control, 'key'>
  | Omit<Extract<WebCommand, { action: 'clearSession' }>, 'key'>;
type ChatEntry = {
  session: string;
  command: Command;
  key: string;
  phase: 'sending' | 'unknown' | 'checking' | 'unresolved';
};
const subject = (cmd: Command) => (cmd.action === 'control' ? cmd.run : cmd.session);
// All conversation revisions share one pending slot, but keep their own
// wire action when checking the original receipt.
const kind = (cmd: Command) => (cmd.action === 'control' ? 'control' : 'change');
const slot = (cmd: Command) => kind(cmd) + ':' + subject(cmd);

// A run can settle or a conversation disappear before the reply arrives.
// Keep its original key with the project, outside the lifetime of either row.
export function useChatCommands(tools: Tools, cleared: (id: string) => void) {
  const active = useRef(new Map<string, ChatEntry>());
  // Cancelling a run awaiting approval also rejects that approval. Both
  // views consult the same in-flight entries, including before a re-render.
  const decisions = useApprovalDecisions(tools, (run) => active.current.has('control:' + run));
  const [entries, show] = useState<ChatEntry[]>([]);
  const [receipt, report] = useState<{ key: string; state: 'declined' | 'accepted' }>();
  // Once accepted, the old projection cannot be used again during refresh.
  const applied = useRef(new Map<string, { session: string; revision: number }>());
  function update(entry: ChatEntry, phase?: ChatEntry['phase']) {
    const id = slot(entry.command);
    if (phase) active.current.set(id, { ...entry, phase });
    else active.current.delete(id);
    show(Array.from(active.current.values()).filter((v) => v.phase !== 'sending'));
  }
  function busy(action: 'change' | 'control', id: string, revision: number) {
    const k = action + ':' + id;
    return (
      active.current.has(k) ||
      (action === 'control' && decisions.pendingRun(id)) ||
      (applied.current.get(k)?.revision ?? -1) >= revision
    );
  }
  // Only a still-rendered, stale row can submit its old revision. Reopening a
  // conversation or paging in another run requires a fresh thread read.
  function observe(thread: Thread | undefined) {
    if (!applied.current.size) return;
    const visible = new Map<string, number>();
    if (thread) {
      visible.set('change:' + thread.current.id, thread.current.revision);
      for (const run of thread.items) visible.set('control:' + run.id, run.revision);
    }
    for (const [id, base] of applied.current) {
      // A sidebar thread cannot release another editor's revision guard.
      if (thread?.current.id !== base.session) continue;
      const revision = visible.get(id);
      if (revision === undefined || revision > base.revision) applied.current.delete(id);
    }
  }
  function hasControl(session: string) {
    for (const entry of active.current.values())
      if (entry.session === session && entry.command.action === 'control') return true;
    return false;
  }
  function clearing(session: string) {
    const command = active.current.get('change:' + session)?.command;
    return command?.action === 'clearSession';
  }
  function finish(entry: ChatEntry) {
    const { command } = entry;
    applied.current.set(slot(command), { session: entry.session, revision: command.revision });
    if (command.action === 'clearSession') cleared(command.session);
    update(entry);
    tools.refresh();
  }
  async function submit(session: string, command: Command) {
    const target = subject(command);
    if (!tools.allow('chat') || busy(kind(command), target, command.revision)) return false;
    if (
      command.action === 'control'
        ? clearing(session)
        : command.action === 'clearSession' && hasControl(session)
    )
      return false;
    const entry: ChatEntry = { session, command, key: key(), phase: 'sending' };
    update(entry, 'sending');
    report(undefined);
    try {
      const reply = await tools.request<{ id: string; revision: number; session?: string; state?: string }>({
        ...command,
        key: entry.key,
      });
      if (
        reply.id !== target ||
        reply.revision !== command.revision + 1 ||
        (command.action === 'clearSession' && reply.state !== 'cleared') ||
        (command.action === 'control' && reply.session !== session)
      )
        throw Error('REVIEW');
      finish(entry);
      return true;
    } catch (e) {
      if (e instanceof NotSent) {
        update(entry);
        tools.error(e);
      } else {
        update(entry, 'unknown');
        tools.refresh();
      }
      return false;
    }
  }
  async function inspect(entry: ChatEntry) {
    const { command } = entry;
    if (
      active.current.get(slot(command)) !== entry ||
      entry.phase === 'checking' ||
      entry.phase === 'sending'
    )
      return;
    update(entry, 'checking');
    try {
      const { intent } = await tools.request<{ intent: RecentIntent | null }>({
        action: 'lookup',
        intent: entry.key,
      });
      const result = await verifiedIntent(
        { key: entry.key, action: command.action, target: subject(command), base: command.revision },
        bindWrite(tools.project, { ...command, key: entry.key }),
        intent,
      );
      if (!result || result.state === 'checking') {
        update(entry, 'unresolved');
        return;
      }
      report({ key: entry.key, state: result.state });
      if (result.state === 'accepted') finish(entry);
      else {
        update(entry);
        tools.refresh();
        tools.error(Error(result.reason || 'DENIED'));
      }
    } catch (e) {
      update(entry, 'unresolved');
      tools.error(e);
    }
  }
  function control(run: Run, command: Control['command']) {
    return submit(run.session, { action: 'control', run: run.id, revision: run.revision, command });
  }
  function change(current: Conversation, state: 'archive' | 'resume') {
    return submit(current.id, { action: 'change', session: current.id, revision: current.revision, state });
  }
  function clearSession({ session, revision, watermark, digest }: ClearPreview) {
    return submit(session, { action: 'clearSession', session, revision, watermark, digest });
  }
  return {
    decisions,
    busy,
    hasControl,
    clearing,
    observe,
    entries,
    inspect,
    control,
    change,
    pin: (row: Conversation) =>
      submit(row.id, { action: 'pinSession', session: row.id, revision: row.revision, pinned: !row.pinned }),
    rename: (row: Conversation, title: string) =>
      submit(row.id, { action: 'renameSession', session: row.id, revision: row.revision, title }),
    clearSession,
    receipt,
    dismiss: () => report(undefined),
  };
}

type Decision = Extract<WebCommand, { action: 'decide' }>;
type ApprovalEntry = Pick<Decision, 'approval' | 'key' | 'decision'> & {
  binding: WriteBinding;
  run: string;
  state: 'sending' | 'unknown' | 'checking';
};

// A card may disappear before its reply, or be mounted again while a
// decision is in flight. Keep both choices behind the same per-approval lock.
export function useApprovalDecisions(tools: Tools, controlling: (run: string) => boolean) {
  const current = useRef(new Map<string, ApprovalEntry>());
  const [entries, set] = useState(() => new Map<string, ApprovalEntry>());
  const [revision, invalidate] = useState(0);
  const [receipt, report] = useState<{ key: string; state: 'accepted' | 'declined' }>();
  function update(approval: string, entry?: ApprovalEntry) {
    if (entry) current.current.set(approval, entry);
    else current.current.delete(approval);
    set(new Map(current.current));
  }
  function finish(approval: string) {
    update(approval);
    // Never enable either choice on the old projection between the
    // acknowledgement and the next verified disclosure.
    invalidate((v) => v + 1);
    tools.refresh();
  }
  function pendingRun(run: string) {
    for (const item of current.current.values()) if (item.run === run) return true;
    return false;
  }
  async function decide(run: string, command: Omit<Decision, 'key' | 'action'>) {
    const { approval, decision } = command;
    if (!run || controlling(run) || current.current.has(approval) || !tools.allow('approval')) return false;
    const body = { action: 'decide', ...command, key: key() } satisfies Decision;
    const original = { approval, decision, run, key: body.key, binding: bindWrite(tools.project, body) };
    update(approval, { ...original, state: 'sending' });
    report(undefined);
    try {
      const result = await tools.request<{ id: string }>(body);
      if (result.id !== approval) throw Error('REVIEW');
      finish(approval);
      return true;
    } catch (e) {
      if (e instanceof NotSent) {
        update(approval);
        tools.error(e);
      } else {
        const receipt =
          tools.projectResults &&
          (await recoverIntent(
            tools.request,
            { action: 'decide', approval, key: original.key },
            original.binding,
          ).catch(() => undefined));
        if (receipt) {
          finish(approval);
          if (receipt.state === 'declined') tools.error(Error(receipt.reason || 'DENIED'));
          return receipt.state === 'accepted';
        }
        update(approval, { ...original, state: 'unknown' });
        tools.refresh();
      }
      return false;
    }
  }
  async function inspect(approval: string) {
    const original = current.current.get(approval);
    if (original?.state !== 'unknown') return;
    update(approval, { ...original, state: 'checking' });
    try {
      const { intent } = await tools.request<{ intent: RecentIntent | null }>({
        action: 'lookup',
        intent: original.key,
      });
      const result = await verifiedIntent(
        { action: 'decide', approval, key: original.key },
        original.binding,
        intent,
      );
      if (!result || result.state === 'checking') throw Error('REVIEW');
      report({ key: original.key, state: result.state });
      finish(approval);
      if (result.state === 'declined') tools.error(Error(result.reason || 'DENIED'));
    } catch (e) {
      update(approval, original);
      tools.error(e);
    }
  }
  return { entries, revision, receipt, decide, inspect, controlling, pendingRun };
}

// Owned by the current project binding. Each independent operation group
// keeps its own pending key across tab changes and index refreshes.
export function useOperationReceipt(tools: Tools) {
  const { request, error } = tools;
  // Preserve only the operation reference in this authorized view. An
  // interrupted response must never lead to another signed edit.
  const [unconfirmed, setPending] = useState<Pending & { binding: WriteBinding }>();
  function track(command: Extract<WebCommand, { key: string }>) {
    setPending({
      action: command.action,
      key: command.key,
      binding: bindWrite(tools.project, command),
      ...('ticket' in command ? { ticket: command.ticket } : {}),
    });
  }
  const [checking, check] = useState(false);
  const [receipt, report] = useState<Pick<Intent, 'state' | 'reason' | 'reference'>>();
  const writing = useRef(false);
  const [sending, send] = useState(false);
  const looking = useRef(false);
  function begin() {
    if (writing.current || unconfirmed) return false;
    writing.current = true;
    send(true);
    report(undefined);
    return true;
  }
  function finish() {
    writing.current = false;
    send(false);
  }
  async function inspectOriginal() {
    if (!unconfirmed || looking.current) return;
    looking.current = true;
    check(true);
    try {
      const { intent } = await request<{ intent: RecentIntent | null }>({
        action: 'lookup',
        intent: unconfirmed.key,
      });
      const result = await verifiedIntent(unconfirmed, unconfirmed.binding, intent);
      if (!result) {
        report({ state: 'checking' });
        return;
      }
      setPending(undefined);
      report(
        result.state === 'declined'
          ? { state: result.state, ...(result.reason && { reason: result.reason }) }
          : { state: result.state, ...(result.reference && { reference: result.reference }) },
      );
      tools.refresh();
    } catch (e) {
      error(e);
    } finally {
      looking.current = false;
      check(false);
    }
  }
  return {
    sending,
    unconfirmed,
    checking,
    receipt: receipt?.state,
    reason: receipt?.state === 'declined' ? receipt.reason : undefined,
    reference: receipt?.state === 'accepted' ? receipt.reference : undefined,
    inspectOriginal,
    begin,
    finish,
    track,
    busy: sending || !!unconfirmed,
  };
}

// Both the inspector and Recovery can act on the same ticket. After a
// decision, even an acknowledged one, disallow clicks on the old projection
// until the host has supplied a fresh review or ticket list.
export function useDelivery(tools: Tools) {
  const [revision, invalidate] = useState(0);
  function refresh() {
    invalidate((n) => n + 1);
    tools.refresh();
  }
  const receipt = useOperationReceipt({ ...tools, refresh });
  async function submit(command: DeliveryCommand | Extract<WebCommand, { action: 'verify' }>) {
    if (!receipt.begin()) return undefined;
    try {
      const result = await tools.request<Record<string, unknown>>(command);
      if (command.action === 'verify') {
        if (typeof result['id'] !== 'string' || !result['id'] || result['id'] === command.run)
          throw Error('REVIEW');
      } else if (!matchesTicket(command, result)) throw Error('REVIEW');
      refresh();
      return result;
    } catch (error) {
      if (error instanceof NotSent) tools.error(error);
      else receipt.track(command);
    } finally {
      receipt.finish();
    }
    return undefined;
  }
  return { ...receipt, revision, submit };
}
