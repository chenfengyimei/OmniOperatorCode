import { useRef, useState } from 'react';
import type { Tools } from './channel.js';

// Owned by the current project binding. Each independent operation group
// keeps its own pending key across tab changes and index refreshes.
export function useOperationReceipt(tools: Tools) {
  const { request, error } = tools;
  // Preserve only the operation reference in this authorized view. An
  // interrupted response must never lead to another signed edit.
  const [unconfirmed, track] = useState<{ action: string; key: string }>();
  const [checking, check] = useState(false);
  const [receipt, report] = useState<'accepted' | 'declined' | 'checking'>();
  const [reason, explain] = useState<string>();
  const writing = useRef(false);
  const [sending, send] = useState(false);
  const looking = useRef(false);
  function begin() {
    if (writing.current || unconfirmed) return false;
    writing.current = true;
    send(true);
    report(undefined);
    explain(undefined);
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
      const { intent } = await request<{
        intent: {
          key: string;
          action: string;
          state: 'accepted' | 'declined' | 'checking';
          reason?: string;
        } | null;
      }>({ action: 'lookup', intent: unconfirmed.key });
      if (
        !intent ||
        intent.key !== unconfirmed.key ||
        intent.action !== unconfirmed.action ||
        (intent.state !== 'accepted' && intent.state !== 'declined')
      ) {
        report('checking');
        return;
      }
      track(undefined);
      report(intent.state);
      if (intent.state === 'declined') explain(intent.reason);
      tools.refresh();
    } catch (e) {
      error(e);
    } finally {
      looking.current = false;
      check(false);
    }
  }
  return {
    unconfirmed,
    checking,
    receipt,
    reason,
    inspectOriginal,
    begin,
    finish,
    track,
    busy: sending || !!unconfirmed,
  };
}
