import { useRef, useState } from 'react';
import { NotSent, type Tools } from './channel.js';
import { type DeliveryCommand, type Intent, matchesTicket, type Pending, resolvedIntent } from './intent.js';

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
