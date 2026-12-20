import type { ProductRun } from '@omnioperator/pd-contracts';
import { cleanText, pending, privateText, requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import {
  discoverModels,
  providerDefinition,
  providers,
  validModel,
} from '@omnioperator/rt-providers/catalogue-v1';
import type { ModelConnections, ModelBinding as ModelSettings, WebCommand } from '@omnioperator/wb-contracts';

export type Vault = {
  read(slot: string): string | undefined;
  store(slot: string, secret: string): void;
  remove(slot: string): void;
};
type Change = Extract<WebCommand, { action: 'modelConfigure' | 'modelDefault' }>;
export type Selection = Extract<WebCommand, { action: 'submit' }>['binding'];
type Connection = Omit<ModelConnections['items'][number], 'ready'> & {
  trust: number;
  slot: string;
  endpoint: string;
};
// Only provisioning a fresh slot can raise this. No project binding has
// changed at this point, even if the platform left an orphaned item.
export class VaultUnavailable extends Error {}

// A turn keeps its non-secret destination for approval, execution and later
// evidence. Older PD turns still use their original project revision guard.
export function runModel(db: Journal, run: string) {
  return db.get<ModelSettings>('turn-model', run) ?? db.get<ModelSettings>('settings', 'model');
}

export function connections(db: Journal, vault?: Vault) {
  const secrets = new Map<string, string>();
  const discovering = new Set<string>();
  const current = () => db.get<string>('settings', 'connection');
  const settings = () => db.get<ModelSettings>('settings', 'model');
  const rows = (trust: number) =>
    db.list<Connection>('model-connection').filter((row) => row.trust === trust);
  function read(id: string, trust: number) {
    const row = db.get<Connection>('model-connection', id);
    requireThat(row && row.id === id && row.trust === trust, 'DENIED');
    return row;
  }
  function secret(row: Connection) {
    let value = secrets.get(row.slot);
    if (!value && row.storage === 'system') {
      try {
        value = vault?.read(row.slot);
        if (value) secrets.set(row.slot, value);
      } catch {
        return undefined;
      }
    }
    return value;
  }
  const ready = (row: Connection) => providerDefinition(row.provider)?.local === true || !!secret(row);
  function list(trust: number, session?: string): ModelConnections {
    const model = settings(),
      id = current();
    const items = rows(trust).map((row) => {
      const { slot: _, trust: __, endpoint: ___, ...fields } = row;
      return { ...fields, ready: ready(row) };
    });
    const selected = session ? db.get<string>('session-model', session) : undefined;
    const selectedModel = session && selected ? db.get<string>('session-model-id', session) : undefined;
    const active = items.find((row) => row.id === id);
    return {
      revision: model?.revision ?? 0,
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
  function change(b: Change, trust: number, verify: () => unknown, config: typeof import('./settings.js')) {
    const base = settings();
    requireThat(
      (base?.revision ?? 0) === b.revision && !db.list<ProductRun>('run').some(pending),
      'CONFLICT',
    );
    let row: Connection, previous: Connection | undefined;
    if (b.action === 'modelDefault') {
      row = read(b.connection, trust);
      requireThat(ready(row), 'CONFLICT');
    } else {
      const credential = b.credential?.trim();
      const name = cleanText(b.name.trim());
      requireThat(!/[\n\t/\\]/.test(name) && (!credential || !name.includes(credential)), 'DENIED');
      const all = rows(trust);
      previous = b.replace ? read(b.replace, trust) : undefined;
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
      const identity = { id: previous?.id ?? db.id(), name, trust, slot, models };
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
      const nextModel = config.checkedSettings({
        project: db.project,
        revision: b.revision + 1,
        tokens: base?.tokens ?? 1000000,
        cost: base?.cost ?? 1000000,
        rate: base?.rate ?? 1000000,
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
      db.atomic(() => {
        db.put('model-connection', row.id, row);
        config.saveSettings(db, nextModel, row.id);
      });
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
    const model = config.checkedSettings({
      project: db.project,
      revision: b.revision + 1,
      tokens: base?.tokens ?? 1000000,
      cost: base?.cost ?? 1000000,
      rate: base?.rate ?? 1000000,
      model: row.model,
      provider: row.provider,
      endpoint: row.endpoint,
    });
    verify();
    db.atomic(() => config.saveSettings(db, model, row.id));
    return { id: row.id, revision: model.revision };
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
    const row = read(id, trust);
    const definition = providerDefinition(row.provider);
    requireThat(definition?.discoverable, 'INVALID');
    const key = secret(row);
    requireThat(definition.local || key, 'CONFLICT');
    const expectedRevision = settings()?.revision ?? 0;
    const endpoint = definition.local ? 'http://127.0.0.1:' + row.port + '/v1' : definition.base;
    requireThat(
      row.endpoint === endpoint &&
        (!definition.local || (!key && row.port && row.port >= 1024 && row.port <= 65535)),
      'DENIED',
    );
    requireThat(!discovering.has(id) && discovering.size < 4, 'CONFLICT');
    discovering.add(id);
    try {
      const result = await discoverModels(row.provider, key, row.port);
      const latest = read(id, trust);
      requireThat(latest.slot === row.slot && (settings()?.revision ?? 0) === expectedRevision, 'CONFLICT');
      const models = result.models.filter((item) => !privateText(item));
      requireThat(models.length);
      return { connection: id, provider: row.provider, revision: expectedRevision, ...result, models };
    } finally {
      discovering.delete(id);
    }
  }
  function bind(run: string, session: string, trust: number, choice: Selection) {
    const base = settings();
    if (choice) {
      requireThat(base && base.revision === choice.revision, 'CONFLICT');
      requireThat(!choice.model || choice.connection, 'INVALID');
      if (choice.connection) db.put('session-model', session, choice.connection);
      else db.remove('session-model', session);
      if (choice.model) db.put('session-model-id', session, choice.model);
      else db.remove('session-model-id', session);
    }
    const id = choice?.connection ?? current();
    if (id) {
      const row = read(id, trust);
      requireThat(base && ready(row), 'CONFLICT');
      const model = choice?.model ?? row.model;
      requireThat(model === row.model || row.models?.includes(model), 'CONFLICT');
      db.put('turn-model', run, {
        ...base,
        provider: row.provider,
        model,
        endpoint: row.endpoint,
      });
      db.put('turn-connection', run, { id, slot: row.slot });
    } else if (choice && base?.provider === 'go') requireThat(process.env['OPENCODE_GO_API_KEY'], 'CONFLICT');
  }
  function key(run: string, trust: number) {
    const source = db.get<{ id: string; slot: string }>('turn-connection', run);
    if (!source) {
      requireThat(!db.get('turn-model', run) && settings()?.provider === 'go', 'DENIED');
      return process.env['OPENCODE_GO_API_KEY'];
    }
    const row = read(source.id, trust);
    requireThat(row.slot === source.slot && !providerDefinition(row.provider)?.local, 'DENIED');
    return secret(row);
  }
  return { list, change, bind, key, catalogue, discover, clear: () => secrets.clear() };
}
export type Connections = ReturnType<typeof connections>;
