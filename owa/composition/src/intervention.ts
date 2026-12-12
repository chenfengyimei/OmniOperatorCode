import { proofFor } from './control-store.js';
import {
  validate,
  transition,
  type Intervention,
  type Allocation,
  type Artifact,
  type Handoff,
} from '@omnioperator/ow-contracts';
import { ensure, fingerprint, move, type scheduler } from '@omnioperator/owa-core';
import type { Store } from '@omnioperator/project-store';
import type { Handle } from '@omnioperator/owa-adapters';

export interface TransferProof {
  assignmentId: string;
  generation: number;
  revoked: boolean;
  stopped: boolean;
  effectsSettled: boolean;
  workspaceFree: boolean;
  replacementGranted: boolean;
}
export type Transfer = (old: Allocation, next: string) => Promise<TransferProof>;
export function interventions(
  db: Store,
  s: ReturnType<typeof scheduler>,
  workers: Map<string, Handle>,
  canTransfer: (from: string, to: string) => boolean,
) {
  const { owner, now } = db;
  const get = (id: string) => db.need<Intervention>('intervention', id);
  function request(
    key: string,
    taskId: string,
    expected: number,
    kind: Intervention['kind'],
    reason: string,
    parent?: string,
  ) {
    return db.command(owner, key, ['intervene', taskId, expected, kind, reason, parent ?? null], (emit) => {
      const t = s.reg.getTask(taskId),
        g = s.reg.getGoal(t.goalId);
      ensure(t.revision === expected && t.goalRevision === g.revision && g.deadline > now(), 'STALE');
      const previous = parent ? get(parent) : undefined;
      const depth = (previous?.depth ?? 0) + 1;
      ensure(depth <= 2 && (!previous || previous.taskId === taskId), 'DEPTH');
      const current = db.list<Intervention>('intervention').filter((i) => i.taskId === taskId);
      ensure(
        current.length < 8 &&
          !current.some(
            (i) =>
              i.kind === kind &&
              i.reason === reason &&
              !['rejected', 'cancelled', 'resolved'].includes(i.state),
          ),
        'LIMIT',
      );
      const r = validate('ow18', {
        id: db.id(),
        taskId,
        kind,
        reason,
        initiator: owner,
        state: 'requested',
        depth,
        deadline: g.deadline,
      });
      db.put('intervention', r.id, r);
      emit('InterventionRequested', r.id);
      return r;
    });
  }
  function change(key: string, id: string, state: Intervention['state'], target?: string, proof?: string) {
    return db.command(owner, key, ['intervention', id, state, target ?? null, proof ?? null], (emit) => {
      const r = get(id),
        t = s.reg.getTask(r.taskId);
      ensure(now() < r.deadline || state === 'cancelled', 'EXPIRED');
      if (state === 'assigned') {
        ensure(target && target !== t.assignment, 'TARGET');
        if (r.kind === 'human') ensure(target === owner, 'HUMAN');
        if (r.kind === 'domain')
          ensure(db.need<{ state: string }>('domain', target).state === 'enabled', 'DOMAIN');
        if (r.kind === 'review') ensure(target !== t.profile, 'SELF_REVIEW');
        r.target = target;
      }
      if (state === 'resolved') {
        ensure(proof, 'PROOF');
        if (r.kind === 'takeover') ensure(db.need<Handoff>('handoff', id).digest === proof, 'PROOF');
        else {
          const verifier = proofFor(db);
          const entry = verifier.getEvidence(proof),
            file = verifier.artifact(entry.artifact);
          ensure(
            file.taskId === t.id &&
              file.assignment === t.assignment &&
              verifier.valid(t) &&
              (r.kind !== 'review' || (entry.author === r.target && entry.author !== t.profile)),
            'PROOF',
          );
        }
        db.put('intervention-proof', id, proof);
      }
      r.state = transition('InterventionState', r.state, state);
      db.put('intervention', id, validate('ow18', r));
      emit('InterventionChanged', id);
      return r;
    });
  }
  async function takeover(id: string, next: string, transfer: Transfer) {
    const i = get(id),
      t = s.reg.getTask(i.taskId);
    ensure(
      i.kind === 'takeover' &&
        i.state === 'running' &&
        i.target === next &&
        t.assignment &&
        canTransfer(t.profile, next),
      'DENIED',
    );
    const a = db.need<Allocation>('allocation', t.assignment),
      h = workers.get(a.id);
    ensure(a.state === 'running' && h && t.generation === a.generation, 'STATE');
    db.command(owner, fingerprint(['freeze', id]), ['freeze', a.id, next], (emit) => {
      db.put('frozen', a.id, id);
      emit('TransferFrozen', a.id);
      return true;
    });
    h.pause();
    const cp = h.checkpoint();
    h.cancel();
    const result = await h.idle();
    ensure(
      result &&
        ['cancelled', 'failed', 'completed'].includes(result.state) &&
        result.operations.every((o) => o.state === 'settled' && o.result && o.result.effect !== 'unknown'),
      'EFFECT_UNKNOWN',
    );
    const proof = await transfer(structuredClone(a), next);
    ensure(
      proof.assignmentId === a.id &&
        proof.generation === a.generation &&
        proof.revoked === true &&
        proof.stopped === true &&
        proof.effectsSettled === true &&
        proof.workspaceFree === true &&
        proof.replacementGranted === true,
      'HOLD',
    );
    const packet = db.command(owner, fingerprint(['handoff', id]), ['handoff', a.id, next, proof], (emit) => {
      const current = s.reg.getTask(t.id);
      ensure(
        current.assignment === a.id &&
          get(id).state === 'running' &&
          ['running', 'pausing', 'paused', 'waiting-approval'].includes(current.state) &&
          !s.reg.reasons(current).length,
        'STALE',
      );
      ensure(a.generation < 3 && result.operations.every((o) => o.result?.effect !== 'applied'), 'REVIEW');
      const body = {
        taskId: t.id,
        generation: t.generation,
        previous: a.id,
        checkpoint: cp.id,
        artifacts: db
          .list<Artifact>('artifact')
          .filter((x) => x.taskId === t.id && x.state === 'published')
          .map((x) => x.id),
        operations: result.operations.map((o) => o.key),
        completed: [],
        remaining: [t.objective],
        risks: ['prior-attempt'],
        next: t.criteria,
      };
      const handoff = validate('ow19', { ...body, digest: fingerprint(body) });
      db.put('handoff', id, handoff);
      db.put('transfer-proof', id, proof);
      db.put('allocation', a.id, { ...a, state: 'cancelled' });
      s.accounts.settle(
        a.id,
        {
          tokens: result.usage.tokens,
          costMicros: result.usage.costMicros,
          steps: result.step,
          tools: result.operations.length,
        },
        result.usage.unknown,
      );
      let ready = current;
      if (ready.state !== 'paused') {
        if (ready.state !== 'pausing') ready = move(ready, 'pausing', now());
        ready = move(ready, 'paused', now());
      }
      ready = move(ready, 'ready', now());
      delete ready.assignment;
      s.reg.save({ ...ready, profile: next }, emit);
      emit('HandoffCompleted', id);
      return handoff;
    });
    await h.release();
    workers.delete(a.id);
    return packet;
  }
  return { get, request, change, takeover };
}
