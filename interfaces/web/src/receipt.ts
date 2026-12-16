import { useRef, useState } from 'react';
import { type Conversation, key, NotSent, type Tools } from './channel.js';
import { type DeliveryCommand, type Intent, matchesTicket, type Pending, resolvedIntent } from './intent.js';

// Branching never transfers the parent's draft. Keep each outstanding create
// with the project binding so that changing conversations cannot drop its key.
type Branch = { key: string; state: 'sending' | 'unknown' | 'checking' };
export function useBranchCreation(tools: Tools, parent: string) {
  const [entries, set] = useState(() => new Map<string, Branch>());
  const active = useRef(new Set<string>());
  const pending = entries.get(parent);
  function update(entry?: Branch) {
    set((previous) => {
      const next = new Map(previous);
      if (entry) next.set(parent, entry);
      else next.delete(parent);
      return next;
    });
  }
  async function create(title: string) {
    if (!parent || pending || active.current.has(parent) || !tools.allow('chat')) return;
    const original = key();
    active.current.add(parent);
    update({ key: original, state: 'sending' });
    try {
      const child = await tools.request<Conversation>({ action: 'create', key: original, parent, title });
      if (child.parent !== parent || !child.id || child.id === parent) throw Error('REVIEW');
      update();
      return child.id;
    } catch (e) {
      if (e instanceof NotSent) {
        update();
        tools.error(e);
      } else update({ key: original, state: 'unknown' });
    } finally {
      active.current.delete(parent);
      tools.refresh();
    }
    return undefined;
  }
  async function inspect() {
    if (pending?.state !== 'unknown' || active.current.has(parent)) return;
    active.current.add(parent);
    update({ ...pending, state: 'checking' });
    try {
      const { intent } = await tools.request<{ intent: Intent | null }>({
        action: 'lookup',
        intent: pending.key,
      });
      const result = resolvedIntent({ action: 'create', key: pending.key }, intent);
      if (!result || (result.state === 'accepted' && result.reference === parent)) throw Error('REVIEW');
      update();
      tools.refresh();
      if (result.state === 'accepted') return result.reference;
      tools.error(Error(result.reason || 'DENIED'));
    } catch (e) {
      update(pending);
      tools.error(e);
    } finally {
      active.current.delete(parent);
    }
    return undefined;
  }
  return { pending, create, inspect };
}

// Owned by the current project binding. Each independent operation group
// keeps its own pending key across tab changes and index refreshes.
export function useOperationReceipt(tools: Tools) {
  const { request, error } = tools;
  // Preserve only the operation reference in this authorized view. An
  // interrupted response must never lead to another signed edit.
  const [unconfirmed, track] = useState<Pending>();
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
      const { intent } = await request<{ intent: Intent | null }>({
        action: 'lookup',
        intent: unconfirmed.key,
      });
      const result = resolvedIntent(unconfirmed, intent);
      if (!result) {
        report({ state: 'checking' });
        return;
      }
      track(undefined);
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
  async function submit(command: DeliveryCommand) {
    if (!receipt.begin()) return;
    try {
      const result = await tools.request<Record<string, unknown>>(command);
      if (!matchesTicket(command, result)) throw Error('REVIEW');
      refresh();
    } catch (error) {
      if (error instanceof NotSent) tools.error(error);
      else
        receipt.track({
          action: command.action,
          key: command.key,
          ...('ticket' in command ? { ticket: command.ticket } : {}),
        });
    } finally {
      receipt.finish();
    }
  }
  return { ...receipt, revision, submit };
}
