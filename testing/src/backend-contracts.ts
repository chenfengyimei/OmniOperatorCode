import { deepStrictEqual as equal } from 'node:assert/strict';
import {
  type Backend,
  type Permit,
  type Dispatch,
  matchesAttempt,
  stopped,
  validate,
} from '@omnioperator/protocols';
import type { ContractCase } from './contracts.js';
import { ManualSignal } from './controls.js';
import { fixtures, unwrap } from './fixtures.js';
import { status } from './store-contracts.js';

export type BackendTarget = { backend: Backend; issue: (dispatch: Dispatch) => Permit; dispatch: Dispatch };
export function backendContracts(): ContractCase<BackendTarget>[] {
  return [
    {
      name: 'P15 single use, bound outcome and independent stop evidence',
      async run({ backend, dispatch, issue }) {
        const probe = unwrap(await backend.probe());
        equal(probe.kind, 'mock');
        const permit = issue(dispatch);
        const env = unwrap(await backend.create(dispatch, permit));
        equal(status(await backend.create(dispatch, permit)), 'DENIED');
        const outcome = unwrap(await backend.execute(env, new ManualSignal()));
        equal(validate('Outcome', outcome).ok, true);
        equal(matchesAttempt(dispatch, outcome), true);
        equal(outcome.result, { count: 1 });
        equal(status(await backend.execute(env, new ManualSignal())), 'CONFLICT');
        const proof = unwrap(await backend.destroy(env));
        equal(stopped(dispatch.lease, probe.backendId, proof), true);
        equal(unwrap(await backend.inspect(dispatch.operationId)), proof);
      },
    },
    {
      name: 'P15 no use of a different dispatch or a serialized copy as an environment',
      async run({ backend, dispatch, issue }) {
        const permit = issue(dispatch);
        const changed = { ...fixtures().Dispatch, args: { label: 'ok', delta: 2 } };
        equal(status(await backend.create(changed, permit)), 'DENIED');
        const env = unwrap(await backend.create(dispatch, issue(dispatch)));
        equal(status(await backend.execute(structuredClone(env), new ManualSignal())), 'DENIED');
        unwrap(await backend.destroy(env));
      },
    },
  ];
}
