import { join } from 'node:path';
import { cleanText, requireThat } from '@omnioperator/product-core';
import { exclusive, type Journal } from '@omnioperator/product-store';
import { providerDefinition, validModel } from '@omnioperator/rt-providers/catalogue-v1';
import { type ModelBinding, type ModelConnections, modelConnections } from '@omnioperator/wb-contracts';
import { restricted } from './link.js';
import { privateWrite } from './profile.js';
import { checkedSettings } from './settings.js';

export type Connection = Omit<ModelConnections['items'][number], 'ready'> & {
  slot: string;
  endpoint: string;
  legacyProject?: string;
};
type Destination = Pick<ModelBinding, 'provider' | 'model' | 'endpoint'>;
type State = {
  revision: number;
  current: string | null;
  model?: Destination;
  connections: Connection[];
};

const limit = 256 * 1024;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const destination = ({ provider, model, endpoint }: Destination) => ({ provider, model, endpoint });
export const limits = (local?: ModelBinding) => ({
  // A zero project cap still records all charges, including unconfirmed usage.
  tokens: local?.tokens ?? 0,
  cost: local?.cost ?? 0,
  rate: local?.rate ?? 1000000,
});
export function publicConnection(row: Connection, ready: boolean) {
  const { slot: _, endpoint: __, legacyProject: ___, ...fields } = row;
  return { ...fields, ready };
}

// Project budgets, credentials, session selections and approval records never
// enter the shared directory. Check both the WB projection and private routing.
function checked(state: State): State {
  const { revision, current, connections, model } = state;
  requireThat(Array.isArray(connections), 'REVIEW');
  modelConnections({
    revision,
    current,
    ready: false,
    selected: null,
    selectedModel: null,
    items: connections.map((row) => publicConnection(row, false)),
  });
  requireThat(
    new Set(connections.map((row) => row.id)).size === connections.length &&
      new Set(connections.map((row) => row.slot)).size === connections.length,
    'REVIEW',
  );
  for (const row of connections) {
    const provider = providerDefinition(row.provider);
    if (row.reportedEfforts) {
      const ids = row.reportedEfforts.map((entry) => entry.model);
      requireThat(
        new Set(ids).size === ids.length && ids.every((id) => id === row.model || row.models?.includes(id)),
        'REVIEW',
      );
    }
    requireThat(
      provider &&
        uuid.test(row.slot) &&
        (row.legacyProject === undefined || uuid.test(row.legacyProject)) &&
        !/[\n\t/\\]/.test(cleanText(row.name)) &&
        validModel(row.model, provider.protocol) &&
        (!row.models ||
          (row.models.includes(row.model) && row.models.every((m) => validModel(m, provider.protocol)))),
      'REVIEW',
    );
    requireThat(
      provider.local
        ? row.storage === 'local' && row.port && row.endpoint === 'http://127.0.0.1:' + row.port + '/v1'
        : row.storage !== 'local' && !row.port && row.endpoint === provider.base,
      'REVIEW',
    );
  }
  if (model) {
    checkedSettings({ project: 'profile', revision, ...destination(model), ...limits() });
    requireThat(
      current === null
        ? model.provider === 'local' || model.provider === 'go'
        : connections.some(
            (row) =>
              row.id === current &&
              row.endpoint === model.endpoint &&
              row.provider === model.provider &&
              row.model === model.model,
          ),
      'REVIEW',
    );
  } else requireThat(!current && revision === 0 && !connections.length, 'REVIEW');
  return { revision, current, connections, ...(model && { model: destination(model) }) };
}

function readState(file: string): State {
  try {
    const raw = restricted(file, limit);
    requireThat(raw.length <= limit, 'REVIEW');
    return checked(JSON.parse(raw.toString('utf8')));
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAVAILABLE')
      return { revision: 0, current: null, connections: [] };
    throw Error('REVIEW');
  }
}

export function globalModels(root: string) {
  const file = join(root, 'model-connections.json');
  return {
    read: () => readState(file),
    update(mutator: (state: State) => State) {
      const unlock = exclusive(file + '.lock');
      try {
        const old = readState(file);
        const next = mutator(old);
        if (next === old) return old;
        requireThat(next.revision > old.revision, 'CONFLICT');
        const state = checked(next);
        const raw = JSON.stringify(state);
        requireThat(Buffer.byteLength(raw) <= limit, 'BUDGET');
        privateWrite(file, raw);
        return state;
      } finally {
        unlock();
      }
    },
  };
}
export type GlobalModels = ReturnType<typeof globalModels>;

// Import only the active trust revision. A dormant project can contribute
// non-secret routing metadata without starting a host or opening its vault.
export function importLegacyModels(
  shared: GlobalModels,
  project: string,
  trust: number,
  db: Pick<Journal, 'get' | 'list'>,
) {
  if (db.get('settings', 'profile')) return;
  const local = db.get<ModelBinding>('settings', 'model');
  if (!local) return;
  requireThat(checkedSettings(local).project === project, 'DENIED');
  const selected = db.get<string>('settings', 'connection');
  const legacy = db
    .list<Connection & { trust: number }>('model-connection')
    .filter((row) => row.trust === trust);
  const usable = selected
    ? legacy.some(
        (row) =>
          row.id === selected &&
          row.endpoint === local.endpoint &&
          row.provider === local.provider &&
          row.model === local.model,
      )
    : ['local', 'go'].includes(local.provider);
  if (!usable && !legacy.length) return;
  return shared.update((old) => {
    const connections = old.connections.slice();
    const sorted = legacy.sort((a, b) => Number(b.id === selected) - Number(a.id === selected));
    for (const { trust: _, ...row } of sorted) {
      if (connections.length >= 16 || connections.some((c) => c.id === row.id)) continue;
      const names = new Set(connections.map((c) => c.name));
      const base = row.name;
      for (let i = 2; names.has(row.name); i++) row.name = base.slice(0, 42) + ' (' + i + ')';
      connections.push({ ...row, legacyProject: project });
    }
    if (!old.model && !usable) return old;
    if (old.model && connections.length === old.connections.length && old.revision >= local.revision)
      return old;
    return {
      connections,
      revision: Math.max(old.revision + 1, local.revision + Number(!!old.model)),
      model: old.model ?? destination(local),
      current: old.model ? old.current : (selected ?? null),
    };
  });
}
