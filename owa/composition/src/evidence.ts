import { assess, type Requirement } from '@omnioperator/acceptance-governance';
import type { Store, vault } from '@omnioperator/project-store';
import { ensure, fingerprint, move, type scheduler } from '@omnioperator/owa-core';
import { validate as validateRecord } from '@omnioperator/ow-contracts/record-v1';
import {
  validate,
  type Acceptance,
  type Allocation,
  type Artifact,
  type Task,
  type Evidence,
  type WorkerOutput,
} from '@omnioperator/ow-contracts';
import type { Observation } from '@omnioperator/owa-adapters';
import { executionReceipts } from './work-receipts.js';
export interface Validator {
  id: string;
  version: string;
  author: string;
  environment: string;
  verify(input: {
    task: Task;
    allocation: Allocation;
    output: WorkerOutput;
    operations: Observation['operations'];
  }): { content: string; valid: boolean; visibility: string[]; ttl: number };
}
export function evidence(
  db: Store,
  s: ReturnType<typeof scheduler>,
  files: ReturnType<typeof vault>,
  verifier: Validator,
  allowed: (a: Allocation) => boolean,
) {
  const { owner, projectId, now } = db;
  function artifact(id: string, reader = owner) {
    const a = db.need<Artifact>('artifact', id);
    ensure(a.projectId === projectId && a.visibility.includes(reader) && a.state === 'published', 'DENIED');
    files.read(a.digest);
    return a;
  }
  function getEvidence(id: string) {
    const e = db.need<Evidence>('evidence', id);
    ensure(
      e.projectId === projectId &&
        e.until > now() &&
        e.state === 'verified' &&
        artifact(e.artifact).digest === e.digest,
      'EXPIRED',
    );
    return e;
  }
  function requirement(a: Allocation): Requirement {
    const c = a.contract;
    return {
      inputs: fingerprint(c.inputs.map((id) => artifact(id).digest)),
      policy: fingerprint(c.policies),
      contract: fingerprint(c.contracts),
      environment: verifier.environment,
      versions: { [verifier.id]: verifier.version },
    };
  }
  function verify(taskId: string) {
    const t = s.reg.getTask(taskId);
    ensure(t.assignment && t.state === 'verifying', 'STATE');
    const a = db.need<Allocation>('allocation', t.assignment),
      output = db.need<WorkerOutput>('output', a.id),
      all = db.need<Observation['operations']>('receipts', a.id);
    ensure(a.state === 'settled' && a.generation === t.generation && allowed(a), 'DENIED');
    ensure(verifier.author !== a.id && verifier.author !== t.profile, 'SELF_REVIEW');
    const operations = executionReceipts.get(verifier)?.(t, a, all) ?? all;
    const result = verifier.verify(structuredClone({ task: t, allocation: a, output, operations }));
    const proof = files.write(result.content);
    const ok =
      result.valid &&
      !output.remaining.length &&
      operations.every(
        (op) => op.state === 'settled' && op.result?.status === 'ok' && op.result.effect !== 'unknown',
      ) &&
      a.contract.capabilities.every(() => operations.length > 0);
    const need = requirement(a);
    return db.command(owner, fingerprint(['evidence', a.id]), ['publish', a.id, proof.digest], (emit) => {
      const ids = db.list<Artifact>('artifact').filter((row) => row.taskId === taskId);
      const file = validateRecord('ow21', {
        projectId,
        taskId,
        id: db.id(),
        version: ids.length + 1,
        assignment: a.id,
        sources: a.contract.inputs,
        ...proof,
        media: 'application/json',
        visibility: [...new Set([owner, ...result.visibility])],
        contracts: a.contract.contracts,
        state: 'published',
      });
      const entry = validate('ow22', {
        id: db.id(),
        projectId,
        artifact: file.id,
        digest: file.digest,
        inputs: need.inputs,
        policy: need.policy,
        contract: need.contract,
        environment: verifier.environment,
        validator: verifier.id,
        version: verifier.version,
        until: now() + result.ttl,
        author: verifier.author,
        state: ok ? 'verified' : 'failed',
      });
      db.put('artifact', file.id, file);
      db.put('evidence', entry.id, entry);
      db.put('verified', a.id, entry);
      emit('ArtifactPublished', file.id, file.version);
      emit('EvidenceRecorded', entry.id);
      return entry;
    });
  }
  function accept(taskId: string) {
    const t = s.reg.getTask(taskId);
    ensure(t.assignment && t.state === 'verifying', 'STATE');
    const a = db.need<Allocation>('allocation', t.assignment),
      candidate = db.need<Evidence>('verified', a.id),
      e = db.need<Evidence>('evidence', candidate.id);
    ensure(
      a.state === 'settled' && a.generation === t.generation && allowed(a) && s.reg.reasons(t).length === 0,
      'STALE',
    );
    const review = assess(artifact(e.artifact), [e], requirement(a), now());
    return db.command(owner, fingerprint(['accept', a.id]), ['accept', a.id, t.revision], (emit) => {
      const decision = validate('ow23', {
        id: db.id(),
        taskId,
        evidence: [e.id],
        checks: [verifier.id],
        verdict: review.accepted ? 'accepted' : 'rejected',
        reviewer: verifier.author,
      });
      db.put('acceptance', t.id, decision);
      db.put('decision-history', decision.id, decision);
      s.reg.save(move(t, review.accepted ? 'completed' : 'replanning', now()), emit);
      emit('AcceptanceCompleted', t.id);
      const group = s.reg.listTasks(t.goalId).filter((row) => row.planId === t.planId);
      if (group.every((row) => row.state === 'completed' && valid(row))) {
        const goal = s.reg.getGoal(t.goalId);
        db.put('goal', t.goalId, { ...goal, state: 'completed' });
        emit('GoalCompleted', t.goalId, goal.revision);
      }
      return decision;
    });
  }
  function valid(t: Task) {
    try {
      const decision = db.need<Acceptance>('acceptance', t.id);
      const a = db.need<Allocation>('allocation', t.assignment ?? '');
      return (
        decision.verdict === 'accepted' &&
        allowed(a) &&
        decision.evidence.every((k) => {
          const e = getEvidence(k);
          return assess(artifact(e.artifact), [e], requirement(a), now()).accepted;
        })
      );
    } catch {
      return false;
    }
  }
  function revoke(key: string, id: string) {
    return db.command(owner, key, ['revoke', id], (emit) => {
      const a = db.need<Artifact>('artifact', id);
      db.put('artifact', id, { ...a, state: 'revoked' });
      for (const e of db.list<Evidence>('evidence'))
        if (e.artifact === id) db.put('evidence', e.id, { ...e, state: 'revoked' });
      emit('EvidenceInvalidated', id);
      return true;
    });
  }
  function recover() {
    files.sweep(new Set(db.list<Artifact>('artifact').map((a) => a.digest)));
  }
  return { artifact, getEvidence, verify, accept, revoke, valid, recover };
}
