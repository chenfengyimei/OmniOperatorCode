import type {
  ModelCatalogue,
  ModelConnections,
  ModelDiscovery,
  WebCommand,
} from '@omnioperator/wb-contracts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { key, NotSent, type Project, type Request, type Timeline, uuid } from './channel.js';
import { bindWrite, type RecentIntent, verifiedIntent, type WriteBinding } from './intent.js';
import { windowChoice, windowPresets } from '@omnioperator/workbench-client';

type PermissionChange = Extract<WebCommand, { action: 'setSessionPermission' }>;
type PermissionReceipt = Pick<PermissionChange, 'action' | 'key'> & {
  base: number;
  target: string;
  binding: WriteBinding;
};
type Directory = { session: string; data: ModelConnections };
function readConnections(request: Request, session: string, remember: boolean) {
  return request<ModelConnections>({
    action: 'modelConnections',
    ...(session && { session, ...(remember && { includePermission: true }) }),
  });
}
// A read started before a permission change can finish after its receipt.
function latestDirectory(previous: Directory | undefined, next: Directory) {
  if (
    previous?.session === next.session &&
    previous.data.revision === next.data.revision &&
    (previous.data.permission?.revision ?? 0) > (next.data.permission?.revision ?? 0)
  )
    return previous;
  return next;
}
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
  remember: boolean,
  events: Timeline['events'],
) {
  const [view, setView] = useState<Directory>();
  const [unconfirmed, setUnconfirmed] = useState(() => new Map<string, PermissionReceipt>());
  const [savingPermission, setSavingPermission] = useState(false);
  const permissionEvent =
    remember && session
      ? events.findLast((e) => e.session === session && e.kind === 'conversation.permission')?.sequence
      : undefined;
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
      readConnections(request, session, remember),
    ])
      .then(([directory, result]) => {
        if (!live) return;
        setCatalogue(directory);
        if (result.revision !== revision) {
          setView(undefined);
          if (result.revision > revision) refresh();
          return;
        }
        setView((old) => latestDirectory(old, { session, data: result }));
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
  }, [enabled, session, revision, request, refresh, tick, remember, permissionEvent]);
  async function savePermission(change?: Pick<PermissionChange, 'mode' | 'binding'>) {
    if (!remember || !enabled || !session || running.current || savingPermission) return;
    let receipt = unconfirmed.get(session);
    const saved = data?.permission;
    if (change && (receipt || !saved || saved.session !== session || pending)) return;
    if (!change && !receipt) return;
    running.current = true;
    setSavingPermission(true);
    try {
      if (change && saved) {
        const body: PermissionChange = {
          action: 'setSessionPermission',
          session,
          key: key(),
          revision: saved.revision,
          ...change,
        };
        receipt = {
          action: body.action,
          key: body.key,
          base: body.revision,
          target: session,
          binding: bindWrite(project, body),
        };
        try {
          const reply = await request<{ id: string; revision: number }>(body);
          if (reply.id === session && reply.revision === saved.revision + 1) receipt = undefined;
        } catch (e) {
          if (e instanceof NotSent) {
            receipt = undefined;
            throw e;
          }
        }
      }
      if (receipt) {
        const { intent } = await request<{ intent: RecentIntent | null }>({
          action: 'lookup',
          intent: receipt.key,
        });
        const result = await verifiedIntent(receipt, receipt.binding, intent);
        if (!result) throw Error('REVIEW');
        receipt = undefined;
        if (result.state !== 'accepted') throw Error(result.reason ?? 'CONFLICT');
      }
      const next = await readConnections(request, session, remember);
      setView((old) => (old?.session === session ? latestDirectory(old, { session, data: next }) : old));
      if (
        change &&
        (next.permission?.revision !== (saved?.revision ?? 0) + 1 ||
          next.permission.mode !== change.mode ||
          next.revision !== change.binding.revision)
      )
        throw Error('CONFLICT');
    } catch (error) {
      // Never use a previous, potentially higher mode after a failed read.
      setView((old) => (old?.session === session ? undefined : old));
      reload();
      throw error;
    } finally {
      const unresolved = receipt;
      setUnconfirmed((old) => {
        const next = new Map(old);
        if (unresolved) next.set(session, unresolved);
        else next.delete(session);
        return next;
      });
      running.current = false;
      setSavingPermission(false);
    }
  }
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
    const latest = await readConnections(request, session, remember);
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
    remember,
    savePermission,
    savingPermission,
    permissionPending: unconfirmed.has(session),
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

type SavedTuning = NonNullable<ModelConnections['selectedTuning']>;
type Tuning = Pick<SavedTuning, 'reasoning' | 'contextWindow' | 'contextPreset'>;
export type Reasoning = NonNullable<Tuning['reasoning']>;
// Provider metadata is preferred. When a provider does not publish effort
// levels, keep the control usable with the common ordered vocabulary. The
// omitted value remains the provider's own default.
const genericEfforts: readonly Reasoning[] = ['off', 'low', 'medium', 'high', 'xhigh', 'max'];
const effortLabels = {
  off: ['关闭', 'Off'],
  low: ['低', 'Low'],
  medium: ['中', 'Medium'],
  high: ['高', 'High'],
  xhigh: ['超高', 'Extra high'],
  max: ['最高', 'Max'],
};
export function effortLabel(level: Reasoning | undefined, en: boolean) {
  return level ? effortLabels[level][en ? 1 : 0] : en ? 'Default' : '默认';
}

// Keep drafts separate from model identity: changing intensity must not
// revoke a permission or pin a conversation following the global default.
export function useTuning(
  editor: string,
  models: Models,
  fallback: { provider: string; model: string } | null | undefined,
  selected: SessionModel | undefined,
  supportsPresets: boolean,
) {
  const directory = models.data;
  const visible = directory ?? models.display;
  const row = visible?.items.find((item) => item.id === (selected?.connection ?? visible.current));
  const selectedModel =
    selected && row && (row.model === selected.model || row.models?.includes(selected.model))
      ? { ...row, model: selected.model }
      : undefined;
  const active = selected ? selectedModel : fallback;
  const [draft, setDraft] = useState<{ scope: string; value: Tuning }>();
  const scope = JSON.stringify([
    editor,
    visible?.revision,
    selected?.connection ?? visible?.current,
    active?.provider,
    active?.model,
  ]);
  const profile = visible?.capabilities?.find(
    (p) => p.provider === active?.provider && p.model === active.model,
  );
  const saved = directory?.selectedTuning;
  const matches =
    saved &&
    saved.provider === active?.provider &&
    saved.model === active.model &&
    (directory?.selected ?? directory?.current) === (selected?.connection ?? directory?.current);
  const options = draft?.scope === scope ? draft.value : matches ? saved : undefined;
  const maximum = profile?.window ?? visible?.fallbackWindow ?? 32768;
  const reported = row?.reportedEfforts?.find((entry) => entry.model === active?.model)?.efforts;
  const levels = reported ?? profile?.efforts;
  const enabled = !!(active && directory?.fallbackWindow);
  // The initial send promotes a draft to a named session. Keep the same
  // editor's labels stable while the session's own directory is loading.
  const efforts = levels?.length ? levels : genericEfforts;
  const reasoning =
    options?.reasoning && (efforts.includes(options.reasoning) || options.reasoning === 'off')
      ? options.reasoning
      : undefined;
  const { contextWindow, contextPreset, sliderWindow, customWindow } = windowChoice(
    maximum,
    options?.contextWindow,
    options?.contextPreset,
  );
  const windowOptions = {
    ...(contextWindow && { contextWindow }),
    ...(contextPreset && { contextPreset }),
  };
  const effort = reasoning ? { reasoning } : {};
  const binding = enabled
    ? {
        ...effort,
        ...(contextWindow && { contextWindow }),
        ...(supportsPresets && contextPreset && { contextPreset }),
      }
    : {};
  return {
    scope,
    enabled,
    maximum,
    activeModel: active,
    selectedModel,
    selected,
    efforts,
    reasoning,
    contextWindow,
    sliderWindow,
    customWindow,
    binding,
    setReasoning: (level?: Reasoning) =>
      setDraft({
        scope,
        value: { ...windowOptions, ...(level && { reasoning: level }) },
      }),
    setWindow: (value: number) => setDraft({ scope, value: { ...effort, contextWindow: value } }),
    setCustomWindow: (value: number) =>
      setDraft({
        scope,
        value: {
          ...effort,
          contextWindow: value || sliderWindow,
          ...(value && { contextPreset: windowPresets(maximum).indexOf(sliderWindow) + 1 }),
        },
      }),
  };
}
export type ModelTuning = ReturnType<typeof useTuning>;
