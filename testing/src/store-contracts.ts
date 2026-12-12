import { deepStrictEqual as equal } from 'node:assert/strict';
import {
  type Store,
  type State,
  type RecordKey,
  type Result,
  type Tx,
  fail,
  ok,
} from '@omnioperator/protocols';
import type { ContractCase } from './contracts.js';
import { fixtures, unwrap } from './fixtures.js';

export function status(result: Result<unknown>) {
  return result.ok ? 'ok' : result.error.code;
}
export type StoreTarget = { store: Store; state: State; key: RecordKey };
export function storeContracts(): ContractCase<StoreTarget>[] {
  return [
    {
      name: 'P11 creates by version, isolates stale snapshots and retains tombstones',
      async run({ store, state, key }) {
        const first = unwrap(await store.write((tx) => state.put(tx, key, 0, { n: 1 })));
        equal(first.revision, 1);
        const second = unwrap(await store.write((tx) => state.put(tx, key, 1, { n: 2 })));
        equal(second.revision, 2);
        equal(first.value, { n: 1 });
        equal(status(await store.write((tx) => state.put(tx, { ...key, owner: 'k01' }, 0, {}))), 'DENIED');
        const pair = await Promise.all([1, 2].map((n) => store.write((tx) => state.put(tx, key, 2, { n }))));
        equal(pair.map(status).sort(), ['STALE', 'ok']);
        const tombstone = unwrap(await store.write((tx) => state.remove(tx, key, 3)));
        equal(tombstone.deleted, true);
        equal(Object.hasOwn(tombstone, 'value'), false);
        equal(status(await store.write((tx) => state.put(tx, key, 0, {}))), 'CONFLICT');
      },
    },
    {
      name: 'P12 rolls back the whole work unit on a late failure and exposes only committed revisions',
      async run({ store, state, key }) {
        const sequence = store.info.sequence;
        const failed = await store.write((tx) => {
          const first = state.put(tx, key, 0, { pending: true });
          if (!first.ok) return first;
          return fail('AUDIT');
        });
        equal(status(failed), 'AUDIT');
        equal(store.info.sequence, sequence);
        equal(unwrap(await store.read((tx) => state.read(tx, key))), undefined);
        const result = await store.write((tx) => {
          for (const id of ['r2', 'r1', 'r3']) {
            const saved = state.put(tx, { ...key, id }, 0, { id });
            if (!saved.ok) return saved;
          }
          return state.read(tx, key);
        });
        equal(unwrap(result)?.revision, 1);
        equal(store.info.sequence, sequence + 1);
        const first = unwrap(await store.read((tx) => store.scan(tx, key, 2)));
        equal(
          first.items.map((item) => item.key.id),
          ['r1', 'r2'],
        );
        equal(first.next, 'r2');
        equal(
          unwrap(await store.read((tx) => store.scan(tx, key, 2, first.next))).items.map(
            (item) => item.key.id,
          ),
          ['r3'],
        );
        equal(status(await store.read((tx) => store.scan(tx, key, 101))), 'INVALID');
      },
    },
    {
      name: 'P12 blocks read-only writes, leaked Tx and writes after close',
      async run({ store, state, key }) {
        let expired: Tx | undefined;
        const read = await store.read((tx) => {
          expired = tx;
          return state.put(tx, key, 0, {});
        });
        equal(status(read), 'DENIED');
        if (!expired) throw new Error('work never ran');
        equal(status(state.read(expired, key)), 'STALE');
        unwrap(await store.close());
        equal(status(await store.write(() => ok(1))), 'CLOSED');
      },
    },
  ];
}

export const testRecordKey = () => fixtures().RecordKey;
