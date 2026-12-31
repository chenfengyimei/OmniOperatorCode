import type { ExternalHistory, ExternalRegistry, WebCommand } from '@omnioperator/wb-contracts';
import type { EventPart } from './external-event-page.js';
import type { FitsPage } from './external-page.js';
export type Save = Extract<WebCommand, { action: 'externalSourceSave' }>;
export type ExternalWrite = Extract<
  WebCommand,
  {
    action:
      | 'externalSourceSave'
      | 'externalSourceChange'
      | 'externalSubscribe'
      | 'externalUnsubscribe'
      | 'externalRun';
  }
>;
export type Source = Omit<Save, 'key' | 'action' | 'secret' | 'state'> & {
  id: string;
  revision: number;
  trust: number;
  state: 'active' | 'paused' | 'deleted';
  slot?: string;
  producer?: string;
  nextAt?: number;
};
// The compiler checks inventory completeness against WB. WB still validates
// the actual configuration, including every adapter-specific field.
const sourceTypes = {
  github: true,
  gitee: true,
  hmac: true,
  qq: true,
  feishu: true,
  agent: true,
  custom: true,
  url: true,
} satisfies Record<Source['adapter'], true>;
export const sourceAdapters = Object.freeze(Object.keys(sourceTypes));
export type Subscription = ExternalRegistry['subscriptions'][number];
export type Job = { id: string; revision: number; slot: string; run?: string; issue?: string; done?: true };

// A patch or a partial JSON message may start mid-object. Screen quoted
// credential keys there as well as parsed keys in a complete JSON message.
const credentialField =
  /password|authorization|(?:access[_-]?|refresh[_-]?)?token|secret|app[_-]?secret|api[_-]?key|cookie/i;
const credentialName = new RegExp('^(?:' + credentialField.source + ')$', 'i');
const credentialSyntax = new RegExp(`["'](?:${credentialField.source})["']\\s*:`, 'i');
export function sensitiveFragment(text: string) {
  return credentialSyntax.test(text);
}
export function sensitiveJson(text: string) {
  if (!text.startsWith('{') && !text.startsWith('[')) return false;
  try {
    return sensitiveFields(JSON.parse(text));
  } catch {
    return sensitiveFragment(text);
  }
}
function sensitiveFields(data: unknown): boolean {
  if (!data || typeof data !== 'object') return false;
  return Object.entries(data).some(([k, v]) => credentialName.test(k) || sensitiveFields(v));
}
// Provider is a user-defined routing key. Classify the actual adapter, including
// custom signed relays with an explicit channel kind, never a name or a slug.
export function sourceCategory(
  s: Pick<Source, 'adapter' | 'kind'>,
): ExternalHistory['items'][number]['category'] {
  const type = s.adapter === 'custom' ? s.kind.split('.')[0] : s.adapter;
  switch (type) {
    case 'github':
    case 'gitee':
    case 'community':
    case 'bilibili':
      return 'community';
    case 'feishu':
    case 'qq':
    case 'wechat':
    case 'wecom':
    case 'chat':
      return 'chat';
    default:
      return s.adapter === 'agent' ? 'agent' : 'website';
  }
}

// Only the argument decoder may issue this error, before any journal write.
export class InvalidExternalArguments extends Error {}

export function subscriptionView({ revision, session, worker }: Subscription) {
  return { revision, session, ...(worker && { worker }) };
}

export function sourceView(row: Source, subscriptions: ReturnType<typeof subscriptionView>[]) {
  const {
    id,
    name,
    kind,
    source,
    description,
    adapter,
    path,
    revision,
    state,
    slot,
    worker,
    producer,
    task,
    schedule,
    url,
  } = row;
  return {
    id,
    name,
    kind,
    provider: source,
    category: sourceCategory(row),
    description,
    adapter,
    path,
    revision,
    state,
    secretConfigured: !!slot,
    ...(worker && { worker }),
    ...(producer && { producer }),
    ...(task && { task }),
    ...(schedule && { schedule }),
    ...(url && { url }),
    subscriptions,
  };
}

// Normalize only omitted fields. Keep all supplied fields for validation,
// including unknown keys, nulls, and invalid types.
export function eventArguments(raw: Record<string, unknown>, session: string) {
  const args = { ...raw };
  const operation = args['operation'];
  if (operation === 'create' || operation === 'update') {
    if (args['description'] === undefined) args['description'] = '';
    if (operation === 'create') {
      if (args['adapter'] === undefined && args['kind'] === 'website') args['adapter'] = 'hmac';
      if (args['kind'] === undefined) args['kind'] = args['adapter'] === 'hmac' ? 'website' : args['adapter'];
      if (args['path'] === undefined && typeof args['provider'] === 'string')
        args['path'] = '/hooks/' + args['provider'];
    }
  } else if (operation === 'subscribe' || operation === 'unsubscribe') {
    if (args['session'] === undefined) args['session'] = session;
    if (operation === 'subscribe' && args['revision'] === undefined) args['revision'] = 0;
  }
  return args;
}

// A Worker sees the outcome of its own successful delivery. Even an
// aggregate "partial" would reveal that another recipient was rejected.
export function receivedBy(row: ExternalHistory['items'][number], session: string) {
  const targets = row.targets.filter((t) => t.session === session && t.run);
  if (!targets.length) return;
  const { actions: all, ...event } = row;
  const actions = all?.filter(
    (action) => action.session === session && targets.some((t) => t.worker === action.worker),
  );
  return {
    ...event,
    state: 'delivered' as const,
    targets,
    ...(actions?.length ? { actions } : {}),
  };
}

// The model sees a detached, approval-bound view. No journal, callbacks,
// credential slot or other recipients' messages enter a Worker query.
export function externalSnapshot(
  session: string,
  workerOnly: boolean,
  rows: Source[],
  recipients: Subscription[],
  recent: ExternalHistory,
) {
  const links = new Map<string, Subscription[]>();
  for (const row of recipients) {
    if (workerOnly && row.session !== session) continue;
    const list = links.get(row.source) ?? [];
    list.push(row);
    links.set(row.source, list);
  }
  const directory = rows.filter((s) => !workerOnly || links.has(s.id) || s.producer === session);
  return {
    session,
    sources: directory.map((row) => sourceView(row, (links.get(row.id) ?? []).map(subscriptionView))),
    events: recent.items.flatMap((item) => {
      if (workerOnly && !links.has(item.source)) return [];
      const row = workerOnly ? receivedBy(item, session) : item;
      if (!row) return [];
      const content = Array.from(row.content);
      return [
        {
          ...row,
          content: content.slice(0, 1600).join(''),
          truncated: row.truncated || content.length > 1600,
        },
      ];
    }),
    older: !!recent.next,
  };
}
// An old approval contains neither this descriptor nor access to the archive.
export type ExternalRecords = ReturnType<typeof externalSnapshot> & {
  delegation?: 'create-v1';
  archive?: {
    project: string;
    trust: number;
    workerOnly: boolean;
    head: number;
    tasks?: Record<string, NonNullable<ExternalHistory['items'][number]['actions']>>;
    progress?: Record<string, NonNullable<EventSearch['progress']>>;
  };
};
export type EventSearch = NonNullable<Extract<WebCommand, { action: 'externalEvents' }>['filter']> & {
  offset: number;
  sequence?: number;
  start?: number;
  part?: EventPart;
};
export type ExternalAccess = ExternalRecords & {
  readPage?: (input: EventSearch, fits?: FitsPage) => unknown;
  check?: () => void;
};
