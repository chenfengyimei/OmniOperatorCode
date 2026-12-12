import { deepStrictEqual as equal } from 'node:assert/strict';
import {
  type Code,
  type Operation,
  type Receipt,
  type Result,
  type StopProof,
  fail,
  ok,
  validate,
  transition,
  stopped,
  matchesAttempt,
} from '@omnioperator/protocols';
import { TestBackend } from './backend.js';
import { ManualClock, ManualSignal } from './controls.js';
import { MemoryStore } from './memory.js';
import { fixtures, unwrap } from './fixtures.js';
import type { ContractCase } from './contracts.js';

type Cut = 'beforeA' | 'afterA' | 'afterB' | 'afterEffect' | 'afterC' | 'auditB' | 'auditC' | 'approval';
type Stage = 'A' | 'B' | 'C';
export interface Observation {
  phase: Operation['phase'] | 'absent';
  entered: number;
  effects: number;
  code?: Code;
  audit: Stage[];
  staleApprovals: string[];
  held: boolean;
  inspected: number;
}
export type RecoveryDriver = (cut: Cut) => Promise<Observation>;

// A deterministic script for one known operation. Only committed rows survive a simulated restart.
// The counter lives in a separate backend, so losing the C transaction cannot undo the effect.
export const simulateRecovery: RecoveryDriver = async (cut) => {
  const f = fixtures();
  const clock = new ManualClock();
  const store = new MemoryStore(clock);
  const key = { ...f.RecordKey, owner: 'k06', id: f.Operation.id };
  const state = store.stateFor(key);
  const audit = store.stateFor({ ...key, owner: 'k08' });
  const backend = new TestBackend();
  const staleApprovals: string[] = [];
  let denied = false;
  let approvalSequence = 0;
  const read = async () => {
    const snapshot = unwrap(await store.read((tx) => state.read(tx, key)));
    return snapshot ? unwrap(validate('Operation', snapshot.value)) : undefined;
  };

  async function save(stage: Stage, op: Operation, abort = false): Promise<Result<void>> {
    const value = unwrap(validate('JsonObject', unwrap(validate('Operation', op))));
    return store.write((tx) => {
      const change = state.put(tx, key, op.revision - 1, value);
      if (!change.ok) return change;
      if (abort) return fail('AUDIT');
      const entry = audit.put(tx, { ...key, owner: 'k08', id: `a${op.revision}` }, 0, { stage });
      return entry.ok ? ok(undefined) : entry;
    });
  }
  async function settle(op: Operation, receipt: Receipt, abort = false) {
    const phase = receipt.effect === 'unknown' ? 'review' : 'settled';
    unwrap(transition('p07', op.phase, phase));
    const result = await save('C', { ...op, phase, receipt, revision: op.revision + 1 }, abort);
    if (abort) equal(result, fail('AUDIT'));
    else unwrap(result);
  }
  const unknown: Receipt = {
    operationId: 'op1',
    reason: 'failed',
    effect: 'unknown',
    code: 'UNKNOWN',
    at: 1100,
  };
  async function attempt(op: Operation, at?: Cut) {
    unwrap(transition('p07', op.phase, 'intent'));
    const intent: Operation = { ...op, phase: 'intent', revision: op.revision + 1 };
    const saved = await save('B', intent, at === 'auditB');
    if (!saved.ok) {
      equal(saved, fail('AUDIT'));
      denied = true;
      return;
    }
    if (at === 'afterB') return;
    const env = unwrap(await backend.create(f.Dispatch, backend.issue(f.Dispatch)));
    const result = await backend.execute(env, new ManualSignal());
    if (at === 'afterEffect') return;
    const outcome = unwrap(result);
    if (!matchesAttempt(f.Dispatch, outcome) || outcome.status !== 'ok')
      throw new Error('Unexpected outcome');
    unwrap(await backend.destroy(env));
    await settle(intent, { ...f.Receipt, result: outcome.result ?? null }, at === 'auditC');
  }
  if (cut !== 'beforeA') {
    const waiting = cut === 'approval';
    const initial: Operation = waiting ? { ...f.Operation, phase: 'waiting', approvalId: 'a0' } : f.Operation;
    unwrap(await save('A', initial));
    if (!waiting && cut !== 'afterA') await attempt(initial, cut);
  }
  for (let restart = 0; restart < 2; restart++) {
    const op = await read();
    if (!op) continue;
    switch (op.phase) {
      case 'ready':
        if (denied)
          await settle(op, {
            operationId: op.id,
            at: 1100,
            reason: 'denied',
            effect: 'none',
            code: 'DENIED',
          });
        else await attempt(op);
        break;
      case 'intent':
        // Never use backend.inspect() to infer a negative effect.
        unwrap(await backend.inspect(op.id));
        await settle(op, unknown);
        break;
      case 'waiting':
        if (!op.approvalId) throw new Error('Missing approval');
        staleApprovals.push(op.approvalId);
        if (clock.sample().wallMs >= op.deadline) {
          await settle(op, {
            operationId: op.id,
            at: op.deadline,
            reason: 'timeout',
            effect: 'none',
            code: 'TIMEOUT',
          });
        } else {
          approvalSequence++;
          unwrap(await save('A', { ...op, revision: op.revision + 1, approvalId: `a${approvalSequence}` }));
          clock.advance(op.deadline - clock.sample().wallMs);
        }
        break;
      case 'review':
        unwrap(await backend.inspect(op.id));
        break;
      case 'settled':
        break;
    }
  }
  const op = await read();
  const entries = unwrap(await store.read((tx) => store.scan(tx, { ...key, owner: 'k08' }, 100)));
  let proof: StopProof | undefined;
  if (backend.calls.create) proof = unwrap(await backend.inspect('op1'));
  const held = op?.phase === 'review' || (backend.calls.create > 0 && !stopped(f.Lease, 'memory', proof));
  unwrap(await store.close());
  return {
    phase: op?.phase ?? 'absent',
    entered: backend.calls.execute,
    effects: backend.counter.count,
    ...(op?.receipt?.code ? { code: op.receipt.code } : {}),
    audit: entries.items.map((item) => item.value?.['stage'] as Stage),
    staleApprovals,
    held,
    inspected: backend.calls.inspect,
  };
};

const scenarios = [
  ['C01', 'beforeA', 'absent', 0, 0, undefined, ''],
  ['C02', 'afterA', 'settled', 1, 1, undefined, 'ABC'],
  ['C03', 'afterB', 'review', 0, 0, 'UNKNOWN', 'ABC'],
  ['C04', 'afterEffect', 'review', 1, 1, 'UNKNOWN', 'ABC'],
  ['C05', 'afterC', 'settled', 1, 1, undefined, 'ABC'],
  ['C06', 'auditB', 'settled', 0, 0, 'DENIED', 'AC'],
  ['C07', 'auditC', 'review', 1, 1, 'UNKNOWN', 'ABC'],
  ['C08', 'approval', 'settled', 0, 0, 'TIMEOUT', 'AAC'],
] as const;
export function recoveryContracts(): ContractCase<RecoveryDriver>[] {
  return scenarios.map(([id, cut, phase, entered, effects, code, audit]) => ({
    name: `${id} ${cut} and two restarts`,
    async run(driver) {
      const result = await driver(cut);
      equal(result.phase, phase);
      equal(result.code, code);
      equal(result.entered, entered);
      equal(result.effects, effects);
      equal(result.audit.join(''), audit);
      equal(result.held, phase === 'review');
      if (phase === 'review') equal(result.inspected > 0, true);
      if (cut === 'approval') equal(new Set(result.staleApprovals).size, 2);
    },
  }));
}
