import { prepareHandoff } from './handoff.js';
import { proofFor } from './control-store.js';
import { validate } from '@omnioperator/ow-contracts/record-v1';
import { transition, type Intervention, type Allocation, type Handoff } from '@omnioperator/ow-contracts';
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
      if (kind === 'takeover' && t.assignment) db.put('takeover-source', r.id, t.assignment);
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
        if (r.kind === 'takeover') {
          const source = db.get<string>('takeover-source', id);
          ensure(t.assignment && (!source || source === t.assignment), 'STALE');
          if (!source) db.put('takeover-source', id, t.assignment);
        }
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
  const pending = new Map<string, { next: string; result: Promise<Handoff> }>();
  async function takeover(id: string, next: string, transfer: Transfer) {
    const active = pending.get(id);
    if (active) {
      ensure(active.next === next, 'DENIED');
      return active.result;
    }
    const result = perform(id, next, transfer);
    pending.set(id, { next, result });
    try {
      return await result;
    } finally {
      pending.delete(id);
    }
  }
  async function perform(id: string, next: string, transfer: Transfer) {
    const i = get(id);
    ensure(i.kind === 'takeover' && i.target === next, 'DENIED');
    const previous = db.get<Handoff>('handoff', id);
    if (previous) {
      const { digest, ...body } = validate('ow19', previous);
      const proof = db.need<TransferProof>('transfer-proof', id);
      ensure(
        body.taskId === i.taskId &&
          body.previous === proof.assignmentId &&
          body.generation === proof.generation &&
          fingerprint(body) === digest,
        'REVIEW',
      );
      return previous;
    }
    const t = s.reg.getTask(i.taskId);
    ensure(t.assignment && t.assignment === db.get('takeover-source', id), 'STALE');
    const a = db.need<Allocation>('allocation', t.assignment),
      h = workers.get(a.id);
    const eligible = () => {
      const current = s.reg.getTask(t.id);
      ensure(
        current.assignment === a.id &&
          current.generation === a.generation &&
          ['running', 'pausing', 'paused', 'waiting-approval'].includes(current.state) &&
          !s.reg.reasons(current).length &&
          get(id).state === 'running' &&
          now() < i.deadline,
        'STALE',
      );
      ensure(canTransfer(current.profile, next) && s.canReplace(current, next), 'DENIED');
      return current;
    };
    ensure(a.state === 'running' && h && !db.get('frozen', a.id), 'HOLD');
    eligible();
    const observed = h.observe();
    ensure(
      observed &&
        !['cancelled', 'failed', 'completed', 'cancelling', 'waiting-review'].includes(observed.state) &&
        observed.operations.every((o) => o.state === 'settled' && o.result?.effect === 'none'),
      'REVIEW',
    );
    db.command(owner, fingerprint(['freeze', id]), ['freeze', a.id, next], (emit) => {
      db.put('frozen', a.id, id);
      emit('TransferFrozen', a.id);
      return true;
    });
    try {
      if (observed.state === 'paused') h.activate();
      h.pause();
      const cp = h.checkpoint();
      h.cancel();
      const result = await h.idle();
      ensure(
        result &&
          ['cancelled', 'failed', 'completed'].includes(result.state) &&
          result.operations.every((o) => o.state === 'settled' && o.result?.effect === 'none'),
        'EFFECT_UNKNOWN',
      );
      eligible();
      const packet = prepareHandoff(
        db,
        t,
        a.id,
        cp.id,
        result.operations.map((o) => o.key),
      );
      const proof = structuredClone(await transfer(structuredClone(a), next));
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
      // A frozen allocation still owns its slot in OWA. Wait for the
      // original runtime handle to release before publishing a ready task.
      await h.release();
      workers.delete(a.id);
      return db.command(owner, fingerprint(['handoff', id]), ['handoff', a.id, next, proof], (emit) => {
        const current = eligible();
        ensure(
          db.get('frozen', a.id) === id && db.need<Allocation>('allocation', a.id).state === 'running',
          'STALE',
        );
        db.put('handoff', id, packet);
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
        return packet;
      });
    } catch (error) {
      s.suspend(a, 'transfer');
      throw error;
    }
  }
  return { get, request, change, takeover };
}
