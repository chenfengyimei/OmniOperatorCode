import type { WebCommand } from '@omnioperator/wb-contracts';

export type DeliveryCommand = Extract<WebCommand, { action: 'prepare' | 'confirm' }>;
export type Pending = { action: string; key: string; ticket?: string; approval?: string; base?: number };
export type Intent = {
  key: string;
  action: string;
  state: 'accepted' | 'declined' | 'checking';
  reason?: string;
  reference?: string;
  revision?: number;
};

// Receipt correlation only. The result of a write always comes from the host's
// current ticket, even when the original intent was accepted.
export function resolvedIntent(original: Pending, reply: Intent | null) {
  if (!reply || reply.key !== original.key || reply.action !== original.action) return;
  if (reply.state !== 'accepted' && reply.state !== 'declined') return;
  if (original.action === 'confirm' && (!original.ticket || original.ticket !== reply.reference)) return;
  if (original.action === 'decide' && (!original.approval || original.approval !== reply.reference)) return;
  if (
    original.action === 'save' &&
    original.base !== undefined &&
    reply.state === 'accepted' &&
    reply.revision !== original.base + 1
  )
    return;
  if (
    reply.state === 'accepted' &&
    ['prepare', 'create', 'submit', 'feedback'].includes(original.action) &&
    !hasId(reply.reference)
  )
    return;
  return reply;
}

function hasId(value: unknown) {
  return typeof value === 'string' && value.length > 0;
}

export function matchesRun(session: string, reply: Record<string, unknown>) {
  return hasId(session) && reply['session'] === session && hasId(reply['id']);
}

export function matchesTicket(command: DeliveryCommand, reply: Record<string, unknown>) {
  if (!hasId(reply['id']) || !hasId(reply['digest'])) return false;
  return command.action === 'confirm'
    ? reply['id'] === command.ticket && reply['digest'] === command.digest
    : reply['kind'] === command.kind &&
        reply['run'] === command.run &&
        reply['candidate'] === command.candidate;
}
