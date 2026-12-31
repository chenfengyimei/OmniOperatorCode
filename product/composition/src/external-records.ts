import type { ExternalHistory, ExternalRegistry, WebCommand } from '@omnioperator/wb-contracts';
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
export type Subscription = ExternalRegistry['subscriptions'][number];
export type Job = { id: string; revision: number; slot: string; run?: string; issue?: string; done?: true };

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
    sources: directory.map(
      ({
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
      }) => ({
        id,
        name,
        kind,
        provider: source,
        category: sourceCategory({ adapter, kind }),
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
        subscriptions: (links.get(id) ?? []).map(({ revision, session, worker }) => ({
          revision,
          session,
          ...(worker && { worker }),
        })),
      }),
    ),
    events: recent.items
      .filter(
        (row) =>
          !workerOnly || (links.has(row.source) && row.targets.some((t) => t.session === session && t.run)),
      )
      .map((row) => ({
        ...row,
        targets: row.targets.filter((t) => !workerOnly || t.session === session),
        content: Array.from(row.content).slice(0, 1600).join(''),
        truncated: row.truncated || Array.from(row.content).length > 1600,
      })),
    older: !!recent.next,
  };
}
// An old approval contains neither this descriptor nor access to the archive.
export type ExternalRecords = ReturnType<typeof externalSnapshot> & {
  archive?: { project: string; trust: number; workerOnly: boolean; head: number };
};
export type EventSearch = {
  offset: number;
  query?: string;
  source?: string;
  sequence?: number;
  start?: number;
};
export type ExternalAccess = ExternalRecords & { readPage?: (input: EventSearch) => unknown };
