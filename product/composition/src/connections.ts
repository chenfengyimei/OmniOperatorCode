import type { Conversation, ProductRun } from '@omnioperator/pd-contracts';
import { cleanText, pendingStates, privateText, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import {
  adaptiveEffort,
  discoverModels,
  type Effort,
  fallbackWindow,
  modelCapabilities,
  resolveEffort,
  providerDefinition,
  providers,
  validModel,
} from '@omnioperator/rt-providers/catalogue-v1';
import type { ModelConnections, ModelBinding as ModelSettings, WebCommand } from '@omnioperator/wb-contracts';
import {
  type Connection,
  destination,
  type GlobalModels,
  importLegacyModels,
  limits,
  publicConnection,
} from './global-models.js';
import { checkedSettings, saveSettings } from './settings.js';

export type Vault = {
  read(slot: string, legacyProject?: string): string | undefined;
  store(slot: string, secret: string): void;
  remove(slot: string): void;
};
type PermissionChange = Extract<WebCommand, { action: 'setSessionPermission' }>;
type Permission = NonNullable<ModelConnections['permission']>;
type StoredPermission = Pick<Permission, 'revision' | 'mode'> & { trust: number; destination?: string };
type Change = Extract<WebCommand, { action: 'modelConfigure' | 'modelDefault' }>;
export type Selection = Extract<WebCommand, { action: 'submit' }>['binding'];
type SavedTuning = {
  trust: number;
  destination: string;
  modelKey?: string;
  ordinal?: true;
  options: NonNullable<ModelConnections['selectedTuning']>;
};
export type TurnTuning = { window: number; reasoning?: Effort; reported?: Effort[] };
export function turnTuning(
  model: Pick<ModelSettings, 'provider' | 'model'>,
  choice?: Selection,
  reported?: Effort[],
): TurnTuning {
  const maximum = modelCapabilities(model.provider, model.model)?.window ?? fallbackWindow;
  const window = choice?.contextWindow ?? maximum;
  const reasoning =
    choice?.reasoning === undefined
      ? undefined
      : resolveEffort(model.provider, model.model, choice.reasoning, reported);
  requireThat(choice?.reasoning === undefined || reasoning !== undefined, 'INVALID');
  requireThat(Number.isSafeInteger(window) && window >= 8192 && window <= maximum, 'INVALID');
  return { window, ...(reasoning && { reasoning, ...(reported && { reported }) }) };
}
// Only provisioning a fresh slot can raise this. No project binding has
// changed at this point, even if the platform left an orphaned item.
export class VaultUnavailable extends Error {}

// A turn keeps its non-secret destination for approval, execution and later
// evidence. Older PD turns still use their original project revision guard.
export function runModel(db: Journal, run: string) {
  return db.get<ModelSettings>('turn-model', run) ?? db.get<ModelSettings>('settings', 'model');
}

export function connections(db: Journal, vault: Vault | undefined, shared: GlobalModels) {
  const secrets = new Map<string, string>();
  const discovering = new Set<string>();
  // A discovery alone never edits a connection. Only a matching save can
  // promote these bounded values to the shared, revisioned directory.
  const discovered = new Map<string, { revision: number; slot: string; models: Map<string, Effort[]> }>();
  const current = () => db.get<string>('settings', 'connection');
  const settings = () => db.get<ModelSettings>('settings', 'model');
  // Earlier workbenches persisted their automatic allowances alongside
  // every first connection, including projections from another project.
  // Never infer consent from matching numbers alone. Cache only a refusal
  // to migrate so a later explicit save cannot be mistaken for a default.
  let keepLegacyBudget = db.get<boolean>('settings', 'preserve-budget') === true;
  function inheritedBudget(model: ModelSettings, projected: boolean) {
    if (
      keepLegacyBudget ||
      model.project !== db.project ||
      model.tokens !== 1_000_000 ||
      model.cost !== 1_000_000 ||
      model.rate !== 1_000_000
    )
      return false;
    const history = db.modelBudgetHistory();
    keepLegacyBudget = !projected || history.revision !== model.revision || history.web || history.direct;
    return !keepLegacyBudget && !db.runsInStates(pendingStates).length;
  }
  // Read before opening a journal transaction. The profile is authoritative.
  // A failed projection can be recovered on the next read without undoing a
  // newer profile write or repeating a credential change.
  function sync(trust: number) {
    let state = shared.read();
    const local = settings(),
      selected = current();
    const projected = db.get<boolean>('settings', 'profile');
    if (local && !projected) {
      state = importLegacyModels(shared, db.project, trust, db) ?? state;
      // A stale, revoked project connection cannot become the user's first
      // global model or continue to supply a local model after re-trust.
      if (!state.model && selected) {
        db.atomic(() => {
          db.remove('settings', 'model');
          db.remove('settings', 'connection');
        });
      }
    }
    requireThat(!projected || !!state.model, 'REVIEW');
    const upgrade = state.model && local && inheritedBudget(local, projected === true);
    if (
      state.model &&
      (upgrade ||
        local?.revision !== state.revision ||
        selected !== (state.current ?? undefined) ||
        local.provider !== state.model.provider ||
        local.model !== state.model.model ||
        local.endpoint !== state.model.endpoint ||
        !db.get('settings', 'profile'))
    ) {
      const next = checkedSettings({
        project: db.project,
        revision: state.revision,
        ...state.model,
        ...limits(upgrade ? undefined : local),
      });
      projectModel(next, state.current ?? undefined);
    }
    return state;
  }
  function projectModel(model: ModelSettings, connection?: string) {
    try {
      db.atomic(() => {
        db.put('settings', 'profile', true);
        // Re-projecting a shared connection creates a new model.configured
        // event. It cannot establish the origin of an earlier unverified cap.
        if (keepLegacyBudget) db.put('settings', 'preserve-budget', true);
        saveSettings(db, model, connection);
      });
    } catch {
      throw Error('REVIEW');
    }
  }
  function publish(model: ModelSettings, row?: Connection) {
    shared.update((old) => {
      requireThat(old.revision + 1 === model.revision, 'CONFLICT');
      const connections = old.connections.slice();
      if (row) {
        const at = connections.findIndex((item) => item.id === row.id);
        if (at < 0) connections.push(row);
        else connections[at] = row;
      }
      return { revision: model.revision, current: row?.id ?? null, model: destination(model), connections };
    });
  }
  function read(id: string, state = shared.read()) {
    const row = state.connections.find((item) => item.id === id);
    requireThat(row, 'DENIED');
    return row;
  }
  function secret(row: Connection) {
    let value = secrets.get(row.slot);
    if (!value && row.storage === 'system') {
      try {
        value = vault?.read(row.slot, row.legacyProject);
        if (value) secrets.set(row.slot, value);
      } catch {
        return undefined;
      }
    }
    return value;
  }
  const ready = (row: Connection) => providerDefinition(row.provider)?.local === true || !!secret(row);
  // Both the picker and a submitted turn must resolve the same destination.
  // Never persist a credential or a window's one-shot approval instructions.
  function resolve(state: ReturnType<typeof shared.read>, choice: Selection, probe = ready) {
    const base = settings();
    requireThat((base?.revision ?? 0) === state.revision, 'CONFLICT');
    if (choice) {
      requireThat(base && base.revision === choice.revision, 'CONFLICT');
      requireThat(!choice.model || choice.connection, 'INVALID');
    }
    if (!base) return;
    const id = choice?.connection ?? state.current;
    const row = id ? read(id, state) : undefined;
    const model = choice?.model ?? row?.model ?? base.model;
    requireThat(!row || model === row.model || row.models?.includes(model), 'CONFLICT');
    const provider = row?.provider ?? base.provider;
    const endpoint = row?.endpoint ?? base.endpoint;
    return {
      row,
      model,
      provider,
      endpoint,
      ready: row
        ? probe(row)
        : providerDefinition(provider)?.local === true ||
          (provider === 'go' && !!process.env['OPENCODE_GO_API_KEY']),
      destination: digest([state.revision, id, row?.slot ?? null, model, provider, endpoint]),
      // Only non-authorizing display preferences can survive refreshing
      // the same account. Permissions still require the exact revision.
      modelKey: digest([id, row?.slot ?? null, model, provider, endpoint]),
      reported: row?.reportedEfforts?.find((entry) => entry.model === model)?.efforts,
    };
  }
  function select(session: string, choice: NonNullable<Selection>) {
    if (choice.connection) db.put('session-model', session, choice.connection);
    else db.remove('session-model', session);
    if (choice.model) db.put('session-model-id', session, choice.model);
    else db.remove('session-model-id', session);
  }
  function permission(session: string, trust: number): StoredPermission {
    const entry = db.get<StoredPermission>('session-permission', session);
    return entry?.trust === trust ? entry : { trust, revision: 0, mode: 'ask' };
  }
  function store(session: string, previous: StoredPermission, mode: Permission['mode'], target: string) {
    const revision = previous.revision + 1;
    db.put('session-permission', session, {
      revision,
      trust: previous.trust,
      mode,
      ...(mode !== 'ask' && { destination: target }),
    });
    db.event({ kind: 'conversation.permission', subject: session, session, revision });
    return { id: session, revision };
  }
  function setPermission(command: PermissionChange, trust: number) {
    const { session, binding, mode } = command;
    const state = sync(trust);
    return db.command(command.key, [db.project, trust, command], () => {
      const c = db.need<Conversation>('conversation', session);
      requireThat(c.project === db.project && c.id === session && c.state === 'open', 'CONFLICT');
      const current = permission(session, trust);
      requireThat(current.revision === command.revision, 'CONFLICT');
      const target = resolve(state, binding);
      requireThat(target && (mode === 'ask' || target.ready), 'CONFLICT');
      select(session, binding);
      return store(session, current, mode, target.destination);
    });
  }
  function readPermission(state: ReturnType<typeof shared.read>, session: string, trust: number): Permission {
    const previous = permission(session, trust);
    const ask = { session, revision: previous.revision, mode: 'ask' } as const;
    if (previous.mode === 'ask') return ask;
    const connection = db.get<string>('session-model', session);
    const model = connection ? db.get<string>('session-model-id', session) : undefined;
    if (connection) {
      const row = state.connections.find((item) => item.id === connection);
      if (!row || (model && model !== row.model && !row.models?.includes(model))) return ask;
    }
    const target = resolve(
      state,
      connection ? { revision: state.revision, connection, ...(model && { model }) } : undefined,
    );
    if (!target?.ready || target.destination !== previous.destination) return ask;
    return {
      session,
      revision: previous.revision,
      mode: previous.mode,
      provider: target.provider,
      model: target.model,
      ...(target.row && { connection: target.row.id }),
    };
  }
  function list(trust: number, session?: string, includePermission = false): ModelConnections {
    const state = sync(trust);
    const model = settings(),
      id = state.current;
    const items = state.connections.map((row) => publicConnection(row, ready(row)));
    const selected = session ? db.get<string>('session-model', session) : undefined;
    const selectedModel = session && selected ? db.get<string>('session-model-id', session) : undefined;
    const active = items.find((row) => row.id === id);
    if (includePermission) requireThat(session, 'INVALID');
    const saved = includePermission && session ? readPermission(state, session, trust) : undefined;
    const capabilities: NonNullable<ModelConnections['capabilities']> = [];
    function include(provider: ModelSettings['provider'], model: string) {
      const profile = modelCapabilities(provider, model);
      if (!profile || capabilities.some((c) => c.provider === provider && c.model === model)) return;
      capabilities.push({ provider, model, window: profile.window, efforts: profile.efforts });
    }
    if (model) include(model.provider, model.model);
    for (const row of items) for (const id of row.models ?? [row.model]) include(row.provider, id);
    const currentOptions = session ? db.get<SavedTuning>('session-tuning', session) : undefined;
    const selectedRow = items.find((row) => row.id === selected);
    const match =
      !selected ||
      (selectedRow &&
        (!selectedModel ||
          selectedRow.model === selectedModel ||
          selectedRow.models?.includes(selectedModel)));
    let selectedTuning: ModelConnections['selectedTuning'];
    if (currentOptions?.trust === trust && match) {
      const target = resolve(
        state,
        {
          revision: state.revision,
          ...(selected && { connection: selected }),
          ...(selectedModel && { model: selectedModel }),
        },
        () => false,
      );
      if (
        target &&
        (currentOptions.destination === target.destination || currentOptions.modelKey === target.modelKey)
      ) {
        const { reasoning, ...options } = currentOptions.options;
        const levels = target.reported ?? modelCapabilities(target.provider, target.model)?.efforts;
        let restored = reasoning;
        if (reasoning && levels?.length) {
          restored = currentOptions.ordinal
            ? adaptiveEffort(reasoning, levels)
            : resolveEffort(target.provider, target.model, reasoning, levels);
        }
        selectedTuning = { ...options, ...(restored && { reasoning: restored }) };
      }
    }
    return {
      revision: state.revision,
      capabilities,
      fallbackWindow,
      ...(selectedTuning && { selectedTuning }),
      ...(saved && { permission: saved }),
      current: active?.id ?? null,
      ready: id
        ? !!active?.ready
        : !!model &&
          (providerDefinition(model.provider)?.local === true ||
            (model.provider === 'go' && !!process.env['OPENCODE_GO_API_KEY'])),
      selectedModel: selected && items.some((row) => row.id === selected) ? (selectedModel ?? null) : null,
      selected: selected && items.some((row) => row.id === selected) ? selected : null,
      items,
    };
  }
  function change(b: Change, trust: number, verify: () => unknown) {
    const state = sync(trust);
    const base = settings();
    const revision = state.revision;
    requireThat(revision === b.revision && !db.runsInStates(pendingStates).length, 'CONFLICT');
    let row: Connection, previous: Connection | undefined;
    if (b.action === 'modelDefault') {
      row = read(b.connection, state);
      requireThat(ready(row), 'CONFLICT');
    } else {
      const credential = b.credential?.trim();
      const name = cleanText(b.name.trim());
      requireThat(!/[\n\t/\\]/.test(name) && (!credential || !name.includes(credential)), 'DENIED');
      const all = state.connections;
      previous = b.replace ? read(b.replace, state) : undefined;
      requireThat(!previous || previous.provider === b.provider, 'CONFLICT');
      requireThat(!!previous || all.length < 16, 'BUDGET');
      requireThat(!all.some((item) => item.id !== previous?.id && item.name === name), 'CONFLICT');
      const definition = providerDefinition(b.provider);
      requireThat(definition, 'INVALID');
      const model = cleanText(b.model || previous?.model || definition.defaultModel);
      const slot = credential ? db.id() : (previous?.slot ?? db.id());
      const storage = b.storage ?? previous?.storage;
      const saved =
        b.models ?? (previous && previous.port === b.port ? (previous.models ?? [previous.model]) : []);
      const models = [...new Set([model, ...saved])];
      requireThat(models.length <= 64, 'BUDGET');
      for (const key of [credential, previous && secret(previous)]) {
        requireThat(!key || ![name, ...models].some((value) => value.includes(key)), 'DENIED');
      }
      for (const item of models) requireThat(validModel(cleanText(item), definition.protocol), 'INVALID');
      const reportedEfforts: NonNullable<Connection['reportedEfforts']> = [];
      if (previous && previous.slot === slot && previous.port === b.port) {
        const pending = discovered.get(previous.id);
        const fresh = pending?.slot === slot && pending.revision === revision ? pending.models : undefined;
        for (const id of models) {
          const efforts =
            fresh?.get(id) ?? previous.reportedEfforts?.find((entry) => entry.model === id)?.efforts;
          if (efforts?.length) reportedEfforts.push({ model: id, efforts });
        }
      }
      const identity = {
        ...(reportedEfforts.length && { reportedEfforts }),
        id: previous?.id ?? db.id(),
        ...(!credential && previous?.legacyProject ? { legacyProject: previous.legacyProject } : {}),
        name,
        slot,
        models,
      };
      if (!definition.local) {
        // Editing a ready connection can change its model without asking the
        // browser to see or re-enter the existing secret. A new credential
        // always provisions a fresh slot before the project binding changes.
        requireThat(credential ? b.storage : previous && ready(previous) && !b.storage, 'INVALID');
        requireThat(!b.port && (storage === 'system' || storage === 'temporary'), 'INVALID');
        requireThat(credential || previous?.endpoint === definition.base, 'CONFLICT');
        row = {
          ...identity,
          provider: b.provider,
          model,
          endpoint: definition.base,
          storage,
        };
      } else {
        requireThat(b.model && b.port && !credential && !b.storage, 'INVALID');
        requireThat(!b.model.startsWith('/') && !b.model.includes('..') && !b.model.includes(':/'), 'DENIED');
        row = {
          ...identity,
          provider: b.provider,
          model: cleanText(b.model),
          storage: 'local',
          port: b.port,
          endpoint: 'http://127.0.0.1:' + b.port + '/v1',
        };
      }
      const nextModel = checkedSettings({
        project: db.project,
        revision: b.revision + 1,
        ...limits(base),
        model: row.model,
        provider: row.provider,
        endpoint: row.endpoint,
      });
      if (credential && row.storage === 'system') {
        try {
          requireThat(vault, 'UNAVAILABLE');
          vault.store(row.slot, credential);
        } catch {
          throw new VaultUnavailable('UNAVAILABLE');
        }
      }
      verify();
      publish(nextModel, row);
      projectModel(nextModel, row.id);
      if (credential) secrets.set(row.slot, credential);
      if (previous && previous.slot !== row.slot) {
        secrets.delete(previous.slot);
        if (previous.storage === 'system') {
          // This slot is no longer reachable. A cleanup failure may not
          // turn an already committed model change into a second write.
          try {
            vault?.remove(previous.slot);
          } catch {
            /* leave the old vault item unreferenced */
          }
        }
      }
      return { id: row.id, revision: nextModel.revision };
    }
    const model = checkedSettings({
      project: db.project,
      revision: b.revision + 1,
      ...limits(base),
      model: row.model,
      provider: row.provider,
      endpoint: row.endpoint,
    });
    verify();
    publish(model, row);
    projectModel(model, row.id);
    return { id: row.id, revision: model.revision };
  }
  function budget(b: Extract<WebCommand, { action: 'setBudget' }>, trust: number) {
    const state = sync(trust),
      model = settings();
    requireThat(
      model &&
        b.revision === state.revision &&
        !db.runsInStates(pendingStates).length &&
        model.tokens === b.previous.tokens &&
        model.rate === b.previous.rate &&
        model.cost === b.previous.cost,
      'CONFLICT',
    );
    const next = checkedSettings({ ...model, tokens: b.tokens, cost: b.cost, rate: b.rate });
    return db.atomic(() => {
      saveSettings(db, next, current());
      return { id: db.project, revision: model.revision };
    });
  }
  function catalogue() {
    return {
      providers: providers.map(
        ({ id, name, nameZh, defaultModel, models, local, discoverable, protocol, category }) => ({
          id,
          name,
          nameZh,
          defaultModel,
          models: [...models],
          discoverable,
          requiresCredential: !local,
          local,
          protocol,
          category,
        }),
      ),
    };
  }
  async function discover(id: string, trust: number) {
    const state = sync(trust);
    const row = read(id, state);
    const definition = providerDefinition(row.provider);
    requireThat(definition?.discoverable, 'INVALID');
    const key = secret(row);
    requireThat(definition.local || key, 'CONFLICT');
    const expectedRevision = state.revision;
    const endpoint = definition.local ? 'http://127.0.0.1:' + row.port + '/v1' : definition.base;
    requireThat(
      row.endpoint === endpoint &&
        (!definition.local || (!key && row.port && row.port >= 1024 && row.port <= 65535)),
      'DENIED',
    );
    requireThat(!discovering.has(id) && discovering.size < 4, 'CONFLICT');
    discovering.add(id);
    discovered.delete(id);
    try {
      const result = await discoverModels(row.provider, key, row.port);
      const latest = read(id);
      requireThat(latest.slot === row.slot && shared.read().revision === expectedRevision, 'CONFLICT');
      const models = result.models.filter((item) => !privateText(item));
      requireThat(models.length);
      const entries = new Map(models.map((model) => [model, [] as Effort[]]));
      for (const { model, efforts } of result.reportedEfforts ?? []) {
        if (entries.has(model)) entries.set(model, efforts);
      }
      discovered.set(id, { slot: row.slot, revision: expectedRevision, models: entries });
      return {
        connection: id,
        provider: row.provider,
        revision: expectedRevision,
        truncated: result.truncated,
        models,
      };
    } finally {
      discovering.delete(id);
    }
  }
  function preview(choice: Selection) {
    const base = settings();
    // A keystroke must not open a credential vault. Use readiness already
    // observed by the model picker. Submission checks the binding again.
    const target = resolve(
      shared.read(),
      choice,
      (row) => providerDefinition(row.provider)?.local === true || secrets.has(row.slot),
    );
    requireThat(base && target?.ready, 'UNAVAILABLE');
    return { ...base, provider: target.provider, model: target.model, endpoint: target.endpoint };
  }
  // A notification follows the recipient's confirmed model. A stale custom
  // selection must not silently switch an external message to another provider.
  function eventSelection(session: string, trust: number): Selection {
    const previous = permission(session, trust);
    const tuning = db.get<SavedTuning>('session-tuning', session);
    if (!previous.revision && tuning?.trust !== trust && !db.sessionRuns(session, trust, 0, 1).total) return;
    const connection = db.get<string>('session-model', session);
    const model = connection ? db.get<string>('session-model-id', session) : undefined;
    const state = shared.read();
    if (!state.model) return;
    const choice = { revision: state.revision, ...(connection && { connection }), ...(model && { model }) };
    const target = resolve(state, choice, () => false);
    if (!target || tuning?.trust !== trust || tuning.modelKey !== target.modelKey) return choice;
    const { contextWindow, contextPreset, reasoning } = tuning.options;
    return {
      ...choice,
      ...(contextWindow && { contextWindow }),
      ...(contextPreset && { contextPreset }),
      ...(reasoning && { reasoning }),
    };
  }
  function bind(run: string, session: string, choice: Selection, trust: number, background = false) {
    const target = resolve(shared.read(), choice);
    if (!target) return;
    const tuning = turnTuning(target, choice, target.reported);
    if (choice && !background) {
      select(session, choice);
      if (choice.contextWindow !== undefined || choice.reasoning !== undefined) {
        const ordinal =
          choice.reasoning &&
          !target.reported &&
          !modelCapabilities(target.provider, target.model)?.efforts.length;
        db.put('session-tuning', session, {
          trust,
          destination: target.destination,
          modelKey: target.modelKey,
          ...(ordinal && { ordinal: true }),
          options: {
            model: target.model,
            provider: target.provider,
            ...(choice.contextWindow && { contextWindow: choice.contextWindow }),
            // Remember the slider only in session preferences, never in the
            // turn snapshot used for model calls and queue matching.
            ...(choice.contextPreset && { contextPreset: choice.contextPreset }),
            ...(tuning.reasoning && {
              reasoning: ordinal ? (choice.reasoning ?? tuning.reasoning) : tuning.reasoning,
            }),
          },
        } satisfies SavedTuning);
      } else db.remove('session-tuning', session);
    }
    db.put('turn-tuning', run, tuning);
    const { row, model, provider, endpoint, destination } = target;
    if (row) {
      requireThat(target.ready, 'CONFLICT');
      db.put('turn-model', run, { ...settings(), provider, model, endpoint });
      db.put('turn-connection', run, { id: row.id, slot: row.slot });
    } else if (choice && provider === 'go') requireThat(target.ready, 'CONFLICT');
    if (!choice || background) return;
    const previous = permission(session, trust);
    if (choice.initialPermission) {
      requireThat(target.ready && !previous.revision && !db.hasSessionRuns(session), 'CONFLICT');
      return store(session, previous, choice.initialPermission, destination).revision;
    }
    if (previous.mode === 'ask') return;
    if (previous.destination === destination) return previous.revision;
    store(session, previous, 'ask', destination);
    return undefined;
  }
  // An automatic decision is valid only for the preference that was in
  // effect when this exact turn was submitted, including its later recheck.
  function automatic(run: ProductRun, trust: number, revision: number) {
    const binding = db.need<{ permission?: number; permissionGeneration?: number; trust: number }>(
      'binding',
      run.id,
    );
    const current = readPermission(sync(trust), run.session, trust);
    requireThat(
      binding.trust === trust &&
        binding.permission === revision &&
        binding.permissionGeneration === db.generation &&
        current.revision === revision &&
        current.mode !== 'ask' &&
        db.need<Conversation>('conversation', run.session).state === 'open',
      'CONFLICT',
    );
    return current.mode;
  }
  function key(run: string) {
    const source = db.get<{ id: string; slot: string }>('turn-connection', run);
    if (!source) {
      requireThat(!db.get('turn-model', run) && settings()?.provider === 'go', 'DENIED');
      return process.env['OPENCODE_GO_API_KEY'];
    }
    const row = read(source.id);
    requireThat(row.slot === source.slot && !providerDefinition(row.provider)?.local, 'DENIED');
    return secret(row);
  }
  // The caller owns the journal transaction. Keeping this method transaction-
  // local avoids nesting SQLite BEGIN statements inside a command receipt.
  function setInTransaction(model: ModelSettings) {
    publish(model);
    db.put('settings', 'profile', true);
    return saveSettings(db, model);
  }
  return {
    list,
    budget,
    preview,
    change,
    bind,
    eventSelection,
    automatic,
    setPermission,
    key,
    catalogue,
    discover,
    sync,
    setInTransaction,
    clear: () => {
      secrets.clear();
      discovered.clear();
    },
  };
}
export type Connections = ReturnType<typeof connections>;
