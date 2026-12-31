import type { SessionDirectory, WebCommand } from '@omnioperator/wb-contracts';
import { useEffect, useState } from 'react';
import { key, NotSent, type Tools } from './channel.js';
import { bindWrite, recoverIntent } from './intent.js';
import { useOperationReceipt } from './receipt.js';

type Write = Extract<WebCommand, { action: 'organizeSessions' | 'mergeSessions' }>;
export type Update = Extract<Write, { action: 'organizeSessions' }>['update'];
export type WorkerRow = SessionDirectory['workers'][number];
export type SessionRow = SessionDirectory['sessions'][number];

// Publish an entire generation together, including Workers that have never
// had an editor tab. No regrouping or ordering information lives in the URL.
async function read(tools: Tools, signal: AbortSignal, activity: boolean) {
  const { request, project, generation } = tools;
  let after = 0;
  let result: SessionDirectory | undefined;
  while (!signal.aborted) {
    const page: SessionDirectory = await request<SessionDirectory>(
      {
        action: 'sessionDirectory',
        after,
        watermark: result?.cursor ?? 0,
        ...(activity && { includeActivity: true }),
      },
      signal,
    );
    const end = after + page.sessions.length + page.workers.length;
    if (
      page.project !== project.id ||
      page.trust !== project.trust ||
      page.generation !== generation ||
      (activity && [...page.sessions, ...page.workers].some((row) => typeof row.running !== 'boolean')) ||
      (result &&
        (result.cursor !== page.cursor ||
          result.total !== page.total ||
          page.revision !== result.revision)) ||
      end > page.total ||
      page.next !== (end === page.total ? null : end) ||
      (page.next !== null && end <= after)
    )
      throw Error('CONFLICT');
    if (!result) result = { ...page, next: null, sessions: [], workers: [] };
    result.sessions.push(...page.sessions);
    result.workers.push(...page.workers);
    if (page.next === null) return result;
    after = end;
  }
  throw Error('INTERRUPTED');
}
export function useSessionDirectory(
  tools: Tools,
  enabled: boolean,
  cursor: number | undefined,
  activity: boolean,
) {
  const { request, project, generation, refresh, error } = tools;
  const [data, set] = useState<SessionDirectory>();
  const [failed, fail] = useState(false);
  const receipt = useOperationReceipt(tools);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the bound request and scope are used by the read.
  useEffect(() => {
    if (!enabled || cursor === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    void read(tools, signal, activity)
      .then((result) => {
        if (signal.aborted || result.cursor < cursor) return;
        set(result);
        fail(false);
      })
      .catch((e) => {
        if (signal.aborted || (e instanceof Error && e.message === 'CONFLICT')) return;
        set(undefined);
        fail(true);
      });
    return () => controller.abort();
  }, [enabled, request, project.id, project.trust, generation, cursor, activity]);
  const rows =
    enabled && data?.project === project.id && data.trust === project.trust && data.generation === generation
      ? data
      : undefined;
  async function submit(command: Write) {
    if (!rows || !tools.allow('chat') || !receipt.begin()) return;
    try {
      const saved = await request<{ id: string; revision: number }>(command);
      if (!saved.id || saved.revision !== (command.action === 'mergeSessions' ? 1 : command.revision + 1))
        throw Error('REVIEW');
      return saved.id;
    } catch (e) {
      if (e instanceof NotSent) {
        error(e);
        return;
      }
      const result = await recoverIntent(request, command, bindWrite(project, command)).catch(
        () => undefined,
      );
      if (result?.state === 'accepted') return result.reference;
      if (result?.state === 'declined') error(Error(result.reason ?? 'DENIED'));
      else receipt.track(command);
    } finally {
      receipt.finish();
      refresh();
    }
    return undefined;
  }
  return {
    rows,
    async eventRecipient(id: string | null, session: string, signal: AbortSignal) {
      // A subscription can create the continuation after the last sidebar
      // snapshot. Revalidate both identifiers on a single directory cursor.
      const current = await read(tools, signal, activity);
      // A source assignment carries the receiving session. For subscriptions
      // also require the exact directory ID that was recorded at delivery.
      if (id === null && current.sessions.some((row) => row.id === session && row.family === 'direct'))
        return session;
      return current.workers.find(
        (row) => (id === null || row.id === id) && row.linked === session && !row.recycled,
      );
    },
    failed,
    receipt,
    edit: (update: Update) => {
      if (rows) void submit({ action: 'organizeSessions', key: key(), revision: rows.revision, update });
    },
    merge: (first: SessionRow, other: SessionRow, title: string) =>
      submit({
        action: 'mergeSessions',
        key: key(),
        session: first.id,
        revision: first.revision,
        other: other.id,
        otherRevision: other.revision,
        title,
      }),
  };
}
