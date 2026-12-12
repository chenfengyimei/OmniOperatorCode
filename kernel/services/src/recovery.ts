import * as P from '@omnioperator/protocols';
import type { Pending } from '@omnioperator/contracts';
import {
  type Engine,
  Signal,
  type Unit,
  checked,
  hash,
  key,
  owner,
  requireThat,
  take,
  safe,
} from '@omnioperator/core';
import type { Resources, Occupancy } from './resources.js';
import { system } from './persistence.js';

export type Finding = Pick<P.Evidence, 'source' | 'proof' | 'finding' | 'reviewId'> &
  Pick<P.Lease, 'operationId' | 'bootId' | 'targetId' | 'fence' | 'spaceId'>;
export type Verification = (handle: P.ProofHandle) => P.Result<Finding>;
function checkpoint(p: Pending, sequence: number) {
  const { op } = p;
  return checked('Checkpoint', {
    operationId: op.id,
    revision: op.revision,
    phase: op.phase,
    fingerprint: op.fingerprint,
    config: p.config,
    epoch: op.epoch,
    grantId: op.grantId,
    capability: op.request.capability,
    deadline: op.deadline,
    sequence,
  });
}
export class Recovery implements P.Recovery {
  readonly e: Engine;
  readonly r: Resources;
  readonly verify: Verification | undefined;
  constructor(e: Engine, r: Resources, verify?: Verification) {
    this.e = e;
    this.r = r;
    this.verify = verify;
  }
  checkpoint(t: Unit, p: Pending) {
    t.set('checkpoint', p.op.id, checkpoint(p, t.rows.sequence));
  }
  openReview(t: Unit, p: Pending) {
    const id = this.e.c.unique(t);
    const review = checked('Review', {
      id,
      operationId: p.op.id,
      reason: 'UNKNOWN',
      state: 'open',
      revision: 1,
      openedAt: t.now,
    });
    t.insert('review', id, review);
    this.e.c.hooks.audit(t, p.op.subject.spaceId, {
      actor: p.op.subject,
      action: 'review',
      decision: 'record',
      objectId: id,
      code: 'UNKNOWN',
    });
    return id;
  }
  #check(t: Unit) {
    const records = t.list<Pending>('operation');
    const permits = new Set<string>(),
      admissions = new Set<string>(),
      receipts = new Set<string>();
    let sequence = 0,
      ordinal = -1;
    for (const row of t.list<{ audit: P.Audit }>('audit')) {
      const a = checked('Audit', row.audit);
      requireThat(
        a.sequence <= t.rows.sequence &&
          (a.sequence === sequence ? a.ordinal === ordinal + 1 : a.sequence > sequence && a.ordinal === 0),
        'BLOCKED',
      );
      sequence = a.sequence;
      ordinal = a.ordinal;
      if (!a.objectId) continue;
      if (a.action === 'admit') admissions.add(a.objectId);
      if (a.action === 'permit') {
        requireThat(!permits.has(a.objectId), 'BLOCKED');
        permits.add(a.objectId);
      }
      if (a.action === 'settle') {
        requireThat(!receipts.has(a.objectId), 'BLOCKED');
        receipts.add(a.objectId);
      }
    }
    const queue = new Set(this.e.journal.pending(t).map((p) => p.op.id));
    for (const p of records) {
      const op = checked('Operation', p.op);
      const cp = checked('Checkpoint', t.need('checkpoint', op.id, 'BLOCKED'));
      requireThat(
        cp.sequence <= t.rows.sequence &&
          hash('checkpoint', cp) === hash('checkpoint', checkpoint(p, cp.sequence)),
        'BLOCKED',
      );
      requireThat(
        t.get('request', owner(op.subject, op.request.key)) === op.id && admissions.delete(op.id),
        'BLOCKED',
      );
      requireThat(!!op.receipt === receipts.delete(op.id) && queue.delete(op.id) === !op.receipt, 'BLOCKED');
      const active = this.r.inspect(t, op.id);
      const archived = t.get<Occupancy>('released', op.id);
      const item = active ?? archived;
      requireThat(permits.delete(op.id) === !!item && !(active && archived), 'BLOCKED');
      if (item) {
        const l = checked('Lease', item.lease);
        requireThat(
          l.operationId === op.id &&
            l.spaceId === op.subject.spaceId &&
            l.targetId === op.request.targetId &&
            l.fence <= (t.get<number>('fence', key(l.spaceId, l.targetId)) ?? 0),
          'BLOCKED',
        );
        if (item.proof) requireThat(P.stopped(l, p.backendId, checked('StopProof', item.proof)), 'BLOCKED');
        if (archived)
          requireThat(archived.proof && l.state === 'released' && op.phase === 'settled', 'BLOCKED');
      }
      if (op.phase === 'intent' || op.phase === 'review') requireThat(active, 'BLOCKED');
      if (op.phase === 'waiting' || op.phase === 'ready') requireThat(!item, 'BLOCKED');
      if (p.reviewId) {
        const review = t.need<P.Review>('review', p.reviewId, 'BLOCKED');
        requireThat(
          review.operationId === op.id && (review.state === 'resolved') === !!p.resolution,
          'BLOCKED',
        );
      }
    }
    requireThat(!admissions.size && !receipts.size && !permits.size && !queue.size, 'BLOCKED');
    const held = t.list<Occupancy>('occupied');
    requireThat(held.length === t.rows.all('holder').length, 'BLOCKED');
    for (const item of held)
      requireThat(
        this.r.inspect(t, item.lease.operationId) && t.get('operation', item.lease.operationId),
        'BLOCKED',
      );
    return records.sort((a, b) => a.order - b.order);
  }
  #resume(t: Unit, p: Pending, report: P.RecoveryReport) {
    const { op } = p;
    const { c, journal, auth, registry } = this.e;
    if (op.receipt) {
      if (this.r.held(t, op.id)) report.blocked++;
      else report.settled++;
      return;
    }
    if (op.phase === 'intent') {
      this.r.fence(t, p);
      journal.finish(t, p);
      report.blocked++;
      return;
    }
    if (journal.timeout(t, op)) {
      journal.stop(t, p, 'timeout');
      report.settled++;
      return;
    }
    const current = registry.current(t, op.request.capability);
    const grant = t.get<P.Grant>('grant', op.grantId);
    if (grant?.status !== 'active' || auth.epoch(t, op.subject) !== op.epoch) {
      journal.finish(t, p, 'DENIED');
      report.settled++;
      return;
    }
    if (
      !current ||
      c.ports.config.digest !== p.config ||
      c.ports.backend?.backendId !== p.backendId ||
      c.ports.backend.revision !== p.backendRevision
    ) {
      journal.finish(t, p, 'STALE');
      report.settled++;
      return;
    }
    if (!safe(() => auth.recheck(t, op)).ok) {
      journal.finish(t, p, 'DENIED');
      report.settled++;
      return;
    }
    if (op.approvalId) {
      const old = t.need<P.Approval>('approval', op.approvalId);
      requireThat(old.state === 'pending' || old.state === 'approved', 'BLOCKED');
      auth.voidApproval(t, op);
      auth.requestApproval(t, op, old.until);
      journal.save(t, p, 'waiting');
      c.hooks.audit(t, op.subject.spaceId, {
        actor: op.subject,
        action: 'admit',
        decision: 'record',
        objectId: op.id,
        proof: op.fingerprint,
      });
      report.awaitingApproval++;
    } else report.resumed++;
  }
  preflight() {
    return this.e.c.run(false, (t) => {
      this.#check(t);
      for (const g of t.list<P.Grant>('grant')) checked('Grant', g);
      for (const a of t.list<P.Approval>('approval')) checked('Approval', a);
      for (const task of t.list<P.Task>('task')) checked('Task', task);
      for (const item of t.list<{ message: P.Message }>('message')) checked('Message', item.message);
    });
  }
  async recover(store: P.Store): P.Reply<P.RecoveryReport> {
    const { c } = this.e;
    if (store !== c.db || c.admitting) return P.fail('DENIED');
    const restored = c.run(true, (t) => {
      const records = this.#check(t);
      const report = { resumed: 0, settled: 0, blocked: 0, awaitingApproval: 0 };
      for (const p of records) this.#resume(t, p, report);
      c.hooks.audit(t, system.spaceId, {
        actor: system,
        action: 'recover',
        decision: 'record',
        objectId: store.info.storeId,
      });
      return { report, ids: t.list<Occupancy>('occupied').map((x) => x.lease.operationId) };
    });
    if (!restored.ok) return restored;
    for (const id of restored.value.ids) {
      const result = await this.inspect(id);
      if (!result.ok) return result;
    }
    return P.ok(restored.value.report);
  }
  async inspect(id: string): P.Reply<void> {
    const { c } = this.e,
      backend = c.ports.backend;
    const recorded = c.run(false, (t) => this.r.inspect(t, id));
    if (!recorded.ok) return recorded;
    const item = recorded.value;
    if (!item || !backend || item.backendId !== backend.backendId || item.revision !== backend.revision)
      return P.ok(undefined);
    let proof: P.StopProof | undefined;
    const timer = new Signal();
    try {
      const raw = await Promise.race([
        backend.adapter.inspect(id),
        c.clock.waitUntil(c.sample().monoMs + c.settings.closeMs, timer).then(() => P.fail('TIMEOUT')),
      ]);
      if (raw.ok && raw.value && P.stopped(item.lease, backend.backendId, checked('StopProof', raw.value)))
        proof = raw.value;
    } catch {
      c.hooks.diagnostic('k13', 'cleanup', 'UNAVAILABLE');
    } finally {
      timer.abort();
    }
    if (!proof) return P.ok(undefined);
    const cleared = c.run(true, (t) => this.r.clear(t, t.need<Pending>('operation', id), proof));
    if (cleared.ok) this.e.wake();
    return cleared;
  }
  #load(t: Unit, admin: P.Admin<'review'>, id: string) {
    const actor = this.e.c.admin('review', admin);
    const review = t.need<P.Review>('review', checked('Id', id), 'DENIED');
    const p = t.need<Pending>('operation', review.operationId);
    requireThat(actor.spaceId === p.op.subject.spaceId, 'DENIED');
    const evidence = t.list<P.Evidence>('evidence').filter((e) => e.reviewId === id);
    return { actor, review, p, evidence };
  }
  read(admin: P.Admin<'review'>, id: string) {
    return this.e.c.run(true, (t) => {
      const { actor, review, p, evidence } = this.#load(t, admin, id);
      this.e.c.hooks.audit(t, actor.spaceId, { actor, action: 'access', decision: 'allow', objectId: id });
      return {
        review,
        evidence,
        lease: (this.r.inspect(t, p.op.id) ?? t.get<Occupancy>('released', p.op.id))?.lease,
        decision: t.get<P.Decision>('decision', id),
      };
    });
  }
  async appendEvidence(admin: P.Admin<'review'>, proof: P.ProofHandle) {
    return this.e.c.access(true, (t) => {
      this.e.c.admin('review', admin);
      requireThat(this.verify, 'DENIED');
      const input = take(this.verify(proof));
      const { actor, review, p, evidence } = this.#load(t, admin, input.reviewId);
      return this.#append(t, input, actor, review, p, evidence);
    });
  }
  late(t: Unit, p: Pending, outcome: P.Outcome) {
    const id = p.reviewId;
    requireThat(id, 'CONFLICT');
    const review = t.need<P.Review>('review', id);
    const evidence = t.list<P.Evidence>('evidence').filter((x) => x.reviewId === id);
    this.#append(
      t,
      {
        reviewId: id,
        source: 'backend',
        proof: hash('outcome.v1', outcome),
        finding: outcome.effect,
        operationId: outcome.operationId,
        bootId: outcome.bootId,
        fence: outcome.fence,
        targetId: p.op.request.targetId,
        spaceId: p.op.subject.spaceId,
      },
      p.op.subject,
      review,
      p,
      evidence,
    );
  }
  #append(t: Unit, input: Finding, actor: P.Subject, review: P.Review, p: Pending, evidence: P.Evidence[]) {
    const item = this.r.inspect(t, p.op.id) ?? t.need<Occupancy>('released', p.op.id);
    const l = item.lease;
    requireThat(
      input.operationId === l.operationId &&
        input.spaceId === l.spaceId &&
        input.targetId === l.targetId &&
        input.bootId === l.bootId &&
        input.fence === l.fence,
      'DENIED',
    );
    const existing = evidence.find((x) => x.proof === input.proof);
    if (existing) {
      requireThat(existing.finding === input.finding && existing.source === input.source, 'CONFLICT');
      return existing;
    }
    const e = checked('Evidence', {
      id: this.e.c.unique(t),
      reviewId: review.id,
      source: input.source,
      proof: input.proof,
      finding: input.finding,
      at: t.now,
    });
    t.insert('evidence', e.id, e);
    if (review.state === 'resolved' && e.finding !== 'unknown' && e.finding !== p.resolution) {
      t.set('suspended', key(l.spaceId, l.targetId), review.id);
      for (const active of this.e.journal.pending(t))
        if (active.op.subject.spaceId === l.spaceId && active.op.request.targetId === l.targetId)
          this.e.journal.stop(t, active, 'revoked');
    }
    review.revision++;
    t.set('review', review.id, checked('Review', review));
    this.e.c.hooks.audit(t, actor.spaceId, {
      actor,
      action: 'review',
      objectId: review.id,
      proof: e.proof,
      decision: 'record',
      effect: e.finding,
    });
    return e;
  }
  async resolveReview(
    admin: P.Admin<'review'>,
    id: string,
    expected: number,
    key: string,
    evidenceIds: readonly string[],
    finding: P.Decision['finding'],
  ) {
    return this.e.c.access(true, (t) => {
      const { actor, review, p, evidence } = this.#load(t, admin, id);
      const prior = t.get<P.Decision>('decision', id);
      const decision = checked('Decision', {
        reviewId: id,
        key,
        reviewer: actor,
        evidenceIds,
        finding,
        at: prior?.at ?? t.now,
      });
      if (prior) {
        requireThat(hash('decision', decision) === hash('decision', prior), 'CONFLICT');
        return prior;
      }
      requireThat(checked('Pos', expected) === review.revision, 'STALE');
      take(P.verifiedFinding(id, evidence, decision.evidenceIds, finding));
      take(P.transition('p14', review.state, 'resolved'));
      review.state = 'resolved';
      review.revision++;
      t.set('review', id, checked('Review', review));
      t.insert('decision', id, decision);
      p.resolution = finding;
      this.e.c.hooks.settle(t, p.op, finding);
      this.e.journal.save(t, p, 'settled');
      this.r.clear(t, p);
      this.e.c.hooks.audit(t, actor.spaceId, {
        actor,
        action: 'review',
        objectId: id,
        decision: 'allow',
        effect: finding,
        proof: hash('decision', decision),
      });
      return decision;
    });
  }
}
