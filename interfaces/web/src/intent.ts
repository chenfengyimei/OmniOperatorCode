import type { WebCommand } from '@omnioperator/wb-contracts';

export type DeliveryCommand = Extract<WebCommand, { action: 'prepare' | 'confirm' }>;
export type Pending = {
  action: string;
  key: string;
  ticket?: string;
  approval?: string;
  base?: number;
  target?: string;
};
export type Intent = {
  key: string;
  action: string;
  state: 'accepted' | 'declined' | 'checking';
  reason?: string;
  reference?: string;
  revision?: number;
};

export type RecentIntent = Intent & { at: number; trust: number; hash: string };
export type RecentPage = { items: RecentIntent[]; total: number; next: number | null };

// WB05 recent uses offsets, without WB08's event watermark. An insertion
// shifts all older offsets. Never splice a changed page into the old list.
export function validRecent(page: RecentPage, after: number, trust: number, total = page.total) {
  if (!Number.isSafeInteger(total) || page.total !== total || !Array.isArray(page.items)) return false;
  const end = after + page.items.length;
  const keys = new Set<string>();
  for (const row of page.items) {
    if (
      !row ||
      !hasId(row.key) ||
      keys.has(row.key) ||
      !hasId(row.action) ||
      !hasId(row.hash) ||
      row.trust !== trust ||
      !Number.isSafeInteger(row.at) ||
      !['checking', 'accepted', 'declined'].includes(row.state)
    )
      return false;
    keys.add(row.key);
  }
  return (
    Number.isSafeInteger(after) &&
    after >= 0 &&
    end <= total &&
    (page.items.length > 0 || total === 0) &&
    page.next === (end === total ? null : end)
  );
}

// A checking entry may acquire its final reference on settlement.
// A terminal receipt cannot change identity, outcome or evidence.
export function matchesRecent(row: RecentIntent, result: RecentIntent | null): result is RecentIntent {
  return (
    !!result &&
    (result.reference === undefined || hasId(result.reference)) &&
    (result.reason === undefined || hasId(result.reason)) &&
    (result.revision === undefined || Number.isSafeInteger(result.revision)) &&
    row.key === result.key &&
    row.action === result.action &&
    row.hash === result.hash &&
    row.at === result.at &&
    row.trust === result.trust &&
    (row.action !== 'confirm' || (hasId(row.reference) && row.reference === result.reference)) &&
    (row.state === 'checking'
      ? ['checking', 'accepted', 'declined'].includes(result.state)
      : row.state === result.state &&
        row.reference === result.reference &&
        row.revision === result.revision &&
        row.reason === result.reason)
  );
}

// Receipt correlation only. The result of a write always comes from the host's
// current ticket, even when the original intent was accepted.
export function resolvedIntent(original: Pending, reply: Intent | null) {
  if (!reply || reply.key !== original.key || reply.action !== original.action) return;
  if (reply.state !== 'accepted' && reply.state !== 'declined') return;
  if (original.action === 'confirm' && (!original.ticket || original.ticket !== reply.reference)) return;
  if (original.action === 'decide' && (!original.approval || original.approval !== reply.reference)) return;
  if (original.action === 'change' || original.action === 'control') {
    // Rejected conversation changes have no reference in the original WB05
    // journal. Run controls always carry one, even on a rejection.
    if (
      !hasId(original.target) ||
      original.base === undefined ||
      !Number.isSafeInteger(original.base) ||
      original.base < 0 ||
      !Number.isSafeInteger(original.base + 1)
    )
      return;
    if (
      reply.reference !== original.target &&
      !(original.action === 'change' && reply.state === 'declined' && reply.reference === undefined)
    )
      return;
    if (reply.state === 'accepted' && reply.revision !== original.base + 1) return;
  }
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

export type Ticket = {
  id: string;
  kind: 'apply' | 'undo' | 'commit';
  state: string;
  expires: number;
  digest: string;
  run: string;
  branch: string | null;
  parent: string | null;
  commit?: string;
  files: string[];
  candidate: string;
  project: string;
  trust: number;
  scope: string;
  base: string;
  gitVerified?: boolean;
  observed?: { file: string; digest: string | null }[];
};

// Before settlement, prepare refers to a run. Confirm always refers to
// the original ticket, even when the decision is still being checked.
export function linkedTicket(verified: RecentIntent) {
  const refersToTicket =
    verified.action === 'confirm' || (verified.action === 'prepare' && verified.state === 'accepted');
  return refersToTicket && hasId(verified.reference) ? verified.reference : undefined;
}

// WB18 returns the immutable operator proposal plus a current observation.
// Only the proposal is covered by its digest. A matching digest cannot prove
// that a write completed. The host separately inspects the physical state.
export async function matchesInspection(
  ticket: Ticket | null,
  project: { id: string; trust: number },
  id: string,
  original?: Ticket,
) {
  if (!ticket || ticket.id !== id || ticket.project !== project.id || ticket.trust !== project.trust)
    return false;
  const { digest, state, commit, observed, gitVerified, ...proposal } = ticket;
  if (
    !hasId(id) ||
    !hasId(digest) ||
    !hasId(ticket.run) ||
    !hasId(ticket.candidate) ||
    !hasId(ticket.base) ||
    !hasId(ticket.scope) ||
    !Number.isSafeInteger(ticket.expires) ||
    !Array.isArray(ticket.files) ||
    !ticket.files.length ||
    !ticket.files.every(hasId) ||
    !['apply', 'undo', 'commit'].includes(ticket.kind) ||
    !['pending', 'writing', 'review', 'rejected', 'applied', 'restored', 'committed'].includes(state) ||
    (state === 'committed' ? !hasId(commit) : commit !== undefined) ||
    (state === 'applied' && ticket.kind !== 'apply') ||
    (state === 'restored' && ticket.kind !== 'undo') ||
    (state === 'committed' && ticket.kind !== 'commit')
  )
    return false;
  if (
    original &&
    (original.id !== id ||
      original.digest !== digest ||
      original.project !== project.id ||
      original.trust !== project.trust)
  )
    return false;
  if (state === 'review' || observed !== undefined || gitVerified !== undefined) {
    if (
      state !== 'review' ||
      typeof gitVerified !== 'boolean' ||
      !Array.isArray(observed) ||
      observed.length !== ticket.files.length ||
      observed.some((x, i) => x?.file !== ticket.files[i] || (x.digest !== null && !hasId(x.digest)))
    )
      return false;
  }
  // The current operator proposal is flat except for the ordered file list.
  // Keep that order. Compare with the host's canonical digest in the fixture.
  const sorted = Object.fromEntries(
    Object.entries(proposal).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  return (await sha256(sorted)) === digest;
}

async function sha256(value: unknown) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

// WB05 stores no session reference for save. Verify the original WB08
// fields in canonical key order before accepting a lookup, including a
// refusal. Another writer can have saved exactly the same text.
export async function matchesSave(
  project: { id: string; trust: number },
  session: string,
  original: { action: 'save'; key: string; base: number; text: string },
  intent: RecentIntent | null,
) {
  if (
    !intent ||
    !resolvedIntent(original, intent) ||
    intent.trust !== project.trust ||
    intent.reference !== undefined ||
    !Number.isSafeInteger(original.base) ||
    original.base < 0 ||
    !Number.isSafeInteger(original.base + 1) ||
    (intent.state === 'declined'
      ? !hasId(intent.reason) || intent.revision !== undefined
      : intent.reason !== undefined)
  )
    return false;
  const { action, key, base: revision, text } = original;
  const body = { action, key, revision, session, text } satisfies WebCommand;
  return intent.hash === (await sha256([project.id, project.trust, body]));
}
