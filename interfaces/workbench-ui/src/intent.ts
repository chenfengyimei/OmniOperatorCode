import type { WebCommand } from '@omnioperator/wb-contracts';

import type { Request } from './channel.js';

export type DeliveryCommand = Extract<WebCommand, { action: 'prepare' | 'confirm' }>;
type Write = Extract<WebCommand, { key: string }>;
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
  if (
    ['change', 'control', 'clearSession', 'pinSession', 'renameSession', 'setSessionPermission'].includes(
      original.action,
    )
  ) {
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
    ['prepare', 'create', 'submit', 'feedback', 'verify', 'externalTask'].includes(original.action) &&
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

export type DeliveryHint = { kinds: Ticket['kind'][]; pendingUntil: number };

// A truncated receipt list cannot reconstruct the host's last settled effect.
// Treat an old, invalid or contradictory projection as read-only.
export function deliveryHint(value: DeliveryHint | undefined) {
  if (!value || !Number.isSafeInteger(value.pendingUntil) || value.pendingUntil < 0) return;
  const { kinds } = value;
  if (
    !Array.isArray(kinds) ||
    new Set(kinds).size !== kinds.length ||
    !kinds.every((k) => k === 'apply' || k === 'undo' || k === 'commit') ||
    (kinds.includes('apply') && kinds.length > 1)
  )
    return;
  return value;
}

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
  return (await sha256(proposal)) === digest;
}

async function sha256(value: unknown) {
  // Match product-store.digest for nested references and edits. Arrays (in
  // particular the operator's file order) must never be sorted.
  const json = JSON.stringify(value, (_, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

// Capture the actual WB05 command before any later edits or navigation.
// Keep only its fingerprint in the pending entry. A hashing failure must
// never release a command whose acceptance remains unknown.
export function bindWrite(project: { id: string; trust: number }, command: Write) {
  return {
    trust: project.trust,
    digest: sha256([
      project.id,
      project.trust,
      command.action === 'modelConfigure' || command.action === 'externalSourceSave'
        ? { action: command.action, key: command.key, revision: command.revision }
        : command,
    ]).catch(() => undefined),
  };
}
export type WriteBinding = ReturnType<typeof bindWrite>;

// A first automatic build may scan a large project on a cold Windows host.
// The workbench transport allows 65 seconds for that command. Recovery has a
// separate, explicit 65-second wall-clock window and polls at offsets within
// it. Each lookup receives the remaining deadline, so a slow read cannot
// silently add another full transport timeout. These are read-only lookups of
// the original key.
const setupRecoveryOffsets = [0, 250, 500, 750, 1500, 3000, 6000, 12000, 24000, 40000, 60000];
const setupRecoveryWindow = 65000;
const setupRecoveryReadWindow = 10000;

function waitForRecovery(delay: number, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    timer = setTimeout(done, delay);
    signal?.addEventListener('abort', done, { once: true });
    if (signal?.aborted) done();
  });
}

async function boundIntent(original: Pending, binding: WriteBinding, reply: RecentIntent) {
  return (
    reply.action === original.action &&
    reply.key === original.key &&
    reply.trust === binding.trust &&
    Number.isSafeInteger(reply.at) &&
    hasId(reply.hash) &&
    reply.hash === (await binding.digest)
  );
}

export async function verifiedIntent(original: Pending, binding: WriteBinding, reply: RecentIntent | null) {
  if (
    !reply ||
    !resolvedIntent(original, reply) ||
    (reply.reference !== undefined && !hasId(reply.reference)) ||
    (reply.revision !== undefined && !Number.isSafeInteger(reply.revision))
  )
    return;
  if (reply.state === 'declined') {
    if (!hasId(reply.reason) || reply.revision !== undefined) return;
    if (['submit', 'create', 'externalTask'].includes(original.action) && reply.reference !== undefined)
      return;
  } else {
    if (reply.reason !== undefined) return;
    // An external task can also join an existing run after its initial revision.
    if (original.action === 'externalTask' && (reply.revision === undefined || reply.revision < 1)) return;
    // The journal captures creation, not the current revision of the run.
    if (['create', 'submit', 'feedback'].includes(original.action) && reply.revision !== 1) return;
  }
  return (await boundIntent(original, binding, reply)) ? reply : undefined;
}

// The page may lose a response after the host has already accepted it.
// Never repeat the command, guess by message text, or accept another key.
export async function recoverIntent(
  request: Request,
  original: Pending,
  binding: WriteBinding,
  setup?: AbortSignal,
  recoveryDeadline?: number,
) {
  // The initial scan can commit before its reply makes it back to a new
  // window. Keep observing that exact key during startup, never the write.
  const preparing = original.action === 'prepareBuild' && !!setup;
  const started = Date.now();
  const deadline = preparing
    ? recoveryDeadline !== undefined && Number.isSafeInteger(recoveryDeadline)
      ? recoveryDeadline
      : started + setupRecoveryWindow
    : 0;
  const offsets = preparing ? setupRecoveryOffsets : [0, 250, 750];
  for (const offset of offsets) {
    if (preparing) {
      const untilAttempt = started + offset - Date.now();
      if (untilAttempt > 0) await waitForRecovery(untilAttempt, setup);
    } else if (offset > 0) {
      await waitForRecovery(offset, setup);
    }
    if (setup?.aborted) return;
    const remaining = preparing ? deadline - Date.now() : undefined;
    if (remaining !== undefined && remaining <= 0) break;
    const lookupSignal =
      preparing && remaining !== undefined
        ? AbortSignal.any([setup, AbortSignal.timeout(Math.min(remaining, setupRecoveryReadWindow))])
        : setup;
    const { intent } = await request<{ intent: RecentIntent | null }>(
      { action: 'lookup', intent: original.key },
      lookupSignal,
    ).catch((error: unknown) => {
      // Only retry a transient failed read. A refusal or a changed binding
      // must stop recovery immediately.
      if (error instanceof Error && error.message === 'UNAVAILABLE') return { intent: null };
      if (
        preparing &&
        (lookupSignal?.aborted ||
          error instanceof TypeError ||
          (error instanceof Error && ['TimeoutError', 'NetworkError'].includes(error.name)))
      )
        return { intent: null };
      throw error;
    });
    if (setup?.aborted) return;
    if (preparing && lookupSignal?.aborted) {
      if (Date.now() >= deadline) break;
      continue;
    }
    if (preparing && Date.now() > deadline) break;
    if (!intent) continue;
    if (intent.state === 'checking') {
      if (preparing && !(await boundIntent(original, binding, intent))) return;
      continue;
    }
    return verifiedIntent(original, binding, intent);
  }
  return;
}

// WB05 stores no session reference for save. Verify the original WB08
// fields even on refusal. Another writer can have saved the same text.
export async function matchesSave(
  project: { id: string; trust: number },
  session: string,
  original: { action: 'save'; key: string; base: number; text: string },
  intent: RecentIntent | null,
) {
  if (
    !intent ||
    intent.reference !== undefined ||
    !Number.isSafeInteger(original.base) ||
    original.base < 0 ||
    !Number.isSafeInteger(original.base + 1)
  )
    return false;
  const { action, key, base: revision, text } = original;
  const body = { action, key, revision, session, text } satisfies WebCommand;
  return !!(await verifiedIntent(original, bindWrite(project, body), intent));
}
