import type {
  ModelCatalogue,
  ModelConnections,
  ModelDiscovery,
  WebCommand,
} from '@omnioperator/wb-contracts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NotSent, type Project, type Request, uuid } from './channel.js';
import { bindWrite, type RecentIntent, verifiedIntent, type WriteBinding } from './intent.js';

type Change = Extract<WebCommand, { action: 'modelConfigure' | 'modelDefault' }>;
export type ModelOption = ModelConnections['items'][number];
export type ProviderId = ModelCatalogue['providers'][number]['id'];
type Receipt = { action: Change['action']; key: string; base: number; binding: WriteBinding };
export type SessionModel = { connection: string; model: string };
export function providerName(provider: string, en: boolean, catalogue: ModelCatalogue) {
  const entry = catalogue.providers.find((item) => item.id === provider);
  return entry
    ? en
      ? entry.name
      : entry.nameZh
    : provider === 'go'
      ? 'OpenCode Go'
      : provider === 'local'
        ? en
          ? 'Local service'
          : '本机服务'
        : provider;
}
// Only the host knows which keys survived restart. A stale list or a missing
// selection may never silently route a message to a different account.
export function useModels(
  project: Project,
  request: Request,
  enabled: boolean,
  session: string,
  revision: number,
  refresh: () => void,
) {
  const [view, setView] = useState<{ session: string; data: ModelConnections }>();
  const [catalogue, setCatalogue] = useState<ModelCatalogue>({ providers: [] });
  const [discovery, setDiscovery] = useState<
    Record<
      string,
      { revision: number; models?: string[]; truncated?: boolean; busy: boolean; error?: string }
    >
  >({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Receipt>();
  const [success, setSuccess] = useState('');
  const [tick, advance] = useState(0);
  const running = useRef(false);
  const data =
    enabled && view?.session === session && view.data.revision === revision ? view.data : undefined;
  // Keep the last same-revision directory available for rendering while the
  // session-scoped read is crossing to a new conversation. It is display-only
  // and is never used to authorize or dispatch a message.
  const display = enabled && view?.data.revision === revision ? view.data : undefined;
  const reload = () => {
    advance((x) => x + 1);
    refresh();
  };
  // A confirmed save may start discovery in the editor's passive effect.
  // Drop stale reads before that effect, never during a same-revision refresh.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scope changes invalidate outstanding discovery requests.
  useLayoutEffect(() => {
    setDiscovery((old) => (Object.keys(old).length ? {} : old));
  }, [enabled, session, revision]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: an explicit refresh also rechecks a vault at the same model revision.
  useEffect(() => {
    if (!enabled) {
      setView(undefined);
      return;
    }
    let live = true;
    Promise.all([
      request<ModelCatalogue>({ action: 'modelCatalogue' }),
      request<ModelConnections>({ action: 'modelConnections', ...(session && { session }) }),
    ])
      .then(([directory, result]) => {
        if (!live) return;
        setCatalogue(directory);
        if (result.revision !== revision) {
          setView(undefined);
          if (result.revision > revision) refresh();
          return;
        }
        setView({ session, data: result });
        setError((old) => (old === 'READ' ? '' : old));
      })
      .catch(() => {
        if (!live) return;
        setView(undefined);
        setError('READ');
      });
    return () => {
      live = false;
    };
  }, [enabled, session, revision, request, refresh, tick]);
  async function discover(connection: string) {
    if (!enabled || !data) return;
    const base = { revision: data.revision, busy: true } as const;
    setDiscovery((old) => ({ ...old, [connection]: base }));
    try {
      const result = await request<ModelDiscovery>({ action: 'modelDiscover', connection });
      if (
        result.connection !== connection ||
        result.revision !== data.revision ||
        !data.items.some((item) => item.id === connection && item.provider === result.provider)
      )
        throw Error('CHANGED');
      setDiscovery((old) =>
        old[connection] !== base
          ? old
          : {
              ...old,
              [connection]: {
                revision: result.revision,
                models: result.models,
                truncated: result.truncated,
                busy: false,
              },
            },
      );
      return result.models;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'UNAVAILABLE';
      setDiscovery((old) =>
        old[connection] !== base
          ? old
          : {
              ...old,
              [connection]: { revision: data.revision, busy: false, error: message },
            },
      );
      return undefined;
    }
  }
  async function check(receipt: Receipt) {
    const { intent } = await request<{ intent: RecentIntent | null }>({
      action: 'lookup',
      intent: receipt.key,
    });
    const result = await verifiedIntent(receipt, receipt.binding, intent);
    if (!result) throw Error('REVIEW');
    if (result.state === 'declined') {
      setPending(undefined);
      setError(result.reason ?? 'INVALID');
      reload();
      return false;
    }
    if (result.revision !== receipt.base + 1 || !result.reference || !uuid.test(result.reference))
      throw Error('REVIEW');
    const latest = await request<ModelConnections>({
      action: 'modelConnections',
      ...(session && { session }),
    });
    if (latest.revision < result.revision) throw Error('REVIEW');
    setPending(undefined);
    setView({ session, data: latest });
    reload();
    if (latest.revision !== result.revision || latest.current !== result.reference || !latest.ready) {
      setError('CHANGED');
      return false;
    }
    setError('');
    setSuccess(result.reference);
    return latest;
  }
  async function apply(command?: Change) {
    if (!enabled || running.current || (command && (pending || !data || data.revision !== command.revision)))
      return false;
    running.current = true;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      let receipt = pending;
      if (command) {
        receipt = {
          key: command.key,
          action: command.action,
          base: command.revision,
          binding: bindWrite(project, command),
        };
        setPending(receipt);
        try {
          await request(command);
        } catch (e) {
          if (e instanceof NotSent) {
            setPending(undefined);
            setError(e.message);
            reload();
            return false;
          }
          // A lost or ambiguous response only permits a lookup of this key.
        }
      }
      return receipt ? await check(receipt) : false;
    } catch {
      setError('REVIEW');
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  const selected = data?.items.find((row) => row.id === data.selected);
  return {
    selected: selected
      ? { connection: selected.id, model: data?.selectedModel ?? selected.model }
      : undefined,
    enabled,
    data,
    display,
    error,
    busy,
    pending,
    success,
    catalogue,
    discovery,
    discover,
    apply,
    reload,
    reset: () => {
      setError('');
      setSuccess('');
    },
  };
}
export type Models = ReturnType<typeof useModels>;
