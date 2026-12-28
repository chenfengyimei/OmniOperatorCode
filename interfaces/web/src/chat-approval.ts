import { engineeringMode } from '@omnioperator/workbench-client';
import type { ModelConnections, ModelScope, OverviewPage, WebCommand } from '@omnioperator/wb-contracts';
import type { Page, Project, Request, Run } from './channel.js';
import { type RecentIntent, verifiedIntent, type WriteBinding } from './intent.ts';

export type Approval = {
  id: string;
  run: string;
  project: string;
  state: 'pending';
  digest: string;
  revision: number;
  expires: number;
  action: 'disclose' | 'execute';
  prompt: string;
  model: string;
  provider: string;
  scope: unknown;
};

export async function checkedScope(request: Request, row: Approval) {
  const { id, digest, revision, expires } = row;
  const scope = await request<ModelScope>({ action: 'modelScope', approval: { id, digest, revision } });
  const a = scope.approval;
  if (
    !a ||
    a.id !== id ||
    a.digest !== digest ||
    a.expires !== expires ||
    a.revision !== revision ||
    scope.model?.provider !== row.provider ||
    scope.model?.model !== row.model ||
    a.promptUnits !== row.prompt.length ||
    (engineeringMode(a.mode) ? row.action !== 'execute' : row.action !== 'disclose')
  )
    throw Error('CONFLICT');
  return scope;
}

// WB06 returns the position in the whole project's inbox, even when filtered
// by a run. Never fall back to the first pending request if the queue moved.
export async function readTurnApproval(request: Request, project: Project, run: Run, cursor: number) {
  const state = await request<OverviewPage>({
    action: 'overview',
    run: run.id,
    session: run.session,
    after: 0,
    watermark: cursor,
  });
  const item = state.items[0];
  if (
    state.project !== project.id ||
    state.trust !== project.trust ||
    state.cursor !== cursor ||
    state.items.length !== 1 ||
    item?.run !== run.id ||
    item.session !== run.session ||
    item.mode !== run.mode ||
    item.state !== 'approval' ||
    item.approval === null ||
    !Number.isSafeInteger(item.approval) ||
    item.approval < 0
  )
    throw Error('CONFLICT');
  const page = await request<Page<Approval>>({ action: 'inbox', after: item.approval, watermark: cursor });
  const row = page.items[0];
  if (
    page.cursor !== cursor ||
    page.items.length !== 1 ||
    !row ||
    row.run !== run.id ||
    row.id !== run.id ||
    row.project !== project.id ||
    row.state !== 'pending' ||
    typeof row.prompt !== 'string' ||
    (row.action === 'execute') !== (row.scope !== null)
  )
    throw Error('CONFLICT');
  const scope = await checkedScope(request, row);
  if (
    scope.approval?.mode !== run.mode ||
    !scope.model ||
    !row.prompt.endsWith(run.input) ||
    scope.approval.contextUnits !== row.prompt.length - run.input.length
  )
    throw Error('CONFLICT');
  return { row, scope, attention: item.attention };
}

type Message = Extract<WebCommand, { action: 'submit' | 'feedback' }>;
export type PermissionMode = NonNullable<ModelConnections['permission']>['mode'];
type OwnSubmission = Pick<Message, 'key' | 'action' | 'mode' | 'session'> & { binding: WriteBinding };
export type Grant = {
  mode: Exclude<PermissionMode, 'ask'>;
  provider: string;
  model: string;
  connection: string | null;
  revision: number;
  permissionRevision?: number;
  runs: Map<string, OwnSubmission>;
  // Full permission keeps a separate, one-window binding for build delivery.
  // The one-shot approval map is consumed when the initial model request is
  // approved. Delivery must continue to use the original accepted submission
  // without making that approval reusable.
  automatic?: Map<string, OwnSubmission>;
};

// A mode is scoped to this window's future messages. A matching model alone
// cannot confer approval on an older run, a recheck or another window's work.
export function rememberSubmission(grant: Grant, body: Message, run: string, binding: WriteBinding) {
  const choice = body.binding;
  if (
    !choice ||
    choice.revision !== grant.revision ||
    ((choice.connection !== undefined || choice.model !== undefined) &&
      (choice.connection !== grant.connection || choice.model !== grant.model))
  )
    return;
  if (grant.mode === 'assist' && (engineeringMode(body.mode) || body.action === 'feedback' || body.anchor))
    return;
  const { action, key, mode, session } = body;
  if (grant.runs.size >= 64) grant.runs.delete(grant.runs.keys().next().value ?? '');
  const submission = { action, key, mode, session, binding } satisfies OwnSubmission;
  grant.runs.set(run, submission);
  if (grant.mode === 'full' && engineeringMode(mode)) {
    const automatic = grant.automatic ?? new Map<string, OwnSubmission>();
    if (automatic.size >= 64) automatic.delete(automatic.keys().next().value ?? '');
    automatic.set(run, submission);
    grant.automatic = automatic;
  }
}

/**
 * A delivery chain may only start from a build submitted by this permission
 * grant. The original approval is intentionally consumed separately, so this
 * check verifies its immutable web receipt before allowing the later recheck
 * and write operations.
 */
export async function canAutomaticallyDeliver(request: Request, grant: Grant, run: string, session?: string) {
  if (grant.mode !== 'full') return false;
  const original = grant.automatic?.get(run);
  if (!original || !engineeringMode(original.mode)) return false;
  if (
    !['submit', 'feedback'].includes(original.action) ||
    (session !== undefined && original.session !== session)
  )
    return false;
  const { intent } = await request<{ intent: RecentIntent | null }>({
    action: 'lookup',
    intent: original.key,
  });
  const verified = await verifiedIntent(original, original.binding, intent);
  return (
    !!verified &&
    verified.state === 'accepted' &&
    verified.reference === run &&
    grant.automatic?.get(run) === original
  );
}

export async function canApproveSubmission(
  request: Request,
  grant: Grant,
  run: Run,
  { row, scope, attention }: Awaited<ReturnType<typeof readTurnApproval>>,
) {
  const original = grant.runs.get(run.id);
  if (
    !original ||
    original.session !== run.session ||
    original.mode !== run.mode ||
    run.state !== 'approval' ||
    (typeof row.scope === 'object' &&
      row.scope !== null &&
      'writable' in row.scope &&
      Array.isArray(row.scope.writable) &&
      row.scope.writable.some((file) => typeof file === 'string' && /\.txt$/i.test(file))) ||
    attention !== row.action ||
    row.run !== run.id ||
    scope.approval?.id !== run.id ||
    scope.approval.mode !== original.mode ||
    scope.model?.revision !== grant.revision ||
    row.model !== grant.model ||
    row.provider !== grant.provider ||
    row.expires <= Date.now()
  )
    return false;
  if (
    grant.mode === 'assist' &&
    (row.action !== 'disclose' || engineeringMode(run.mode) || /\[(Source|Diff) reference /i.test(row.prompt))
  )
    return false;
  const { intent } = await request<{ intent: RecentIntent | null }>({
    action: 'lookup',
    intent: original.key,
  });
  const verified = await verifiedIntent(original, original.binding, intent);
  return (
    verified?.state === 'accepted' &&
    verified.reference === run.id &&
    row.expires > Date.now() &&
    grant.runs.get(run.id) === original
  );
}
