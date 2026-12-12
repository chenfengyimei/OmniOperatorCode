import * as P from '@omnioperator/protocols';
import type { Pending } from '@omnioperator/contracts';
import { type Unit, type Context, checked, hash, owner, requireThat, take } from './context.js';
import { invoke, type Gateway } from './security.js';
import type { Events } from './events.js';
import type { Registry } from './registry.js';

const codes: Record<P.Stop, P.Code> = {
  cancel: 'CANCELLED',
  revoked: 'DENIED',
  timeout: 'TIMEOUT',
  shutdown: 'CLOSED',
};
export class Journal {
  readonly c: Context;
  readonly auth: Gateway;
  readonly events: Events;
  readonly registry: Registry;
  onChange: (id: string) => void = () => {};
  constructor(c: Context, auth: Gateway, events: Events, registry: Registry) {
    this.c = c;
    this.auth = auth;
    this.events = events;
    this.registry = registry;
    auth.onDecision = (t, p, allow) => {
      if (allow) this.save(t, p, 'ready');
      else this.finish(t, p, 'DENIED');
    };
    auth.onRevoked = (t, g) => {
      for (const p of this.pending(t)) if (p.op.grantId === g.id) this.stop(t, p, 'revoked');
      t.after.push(() => events.drop(g.id));
    };
  }
  pending(t: Unit) {
    return t
      .list<{ id: string; order: number }>('queue')
      .sort((a, b) => a.order - b.order)
      .map((x) => t.need<Pending>('operation', x.id));
  }
  save(t: Unit, p: Pending, phase: P.ExecutionPhase) {
    const op = p.op;
    const old = t.get<Pending>('operation', op.id);
    requireThat((old?.op.revision ?? 0) === op.revision, 'STALE');
    if (!old || old.op.phase !== phase) take(P.transition('p07', old?.op.phase ?? '未受理', phase));
    op.phase = phase;
    op.revision++;
    checked('Operation', op);
    t.set('operation', op.id, p);
    if (!old) t.insert('queue', op.id, { id: op.id, order: p.order });
    if (op.receipt) t.rows.remove('queue', op.id);
    this.c.hooks.checkpoint(t, p);
    const revision = op.revision;
    t.after.push(() => {
      this.events.publishAfterCommit('k06', op.subject.spaceId, 'execution', {
        id: op.id,
        phase,
        revision,
      });
      this.onChange(op.id);
    });
  }
  view(t: Unit, p: Pending, b: P.Binding) {
    const { op } = p;
    requireThat(P.sameSubject(op.subject, b.subject), 'NOT_FOUND');
    const grant = t.get<P.Grant>('grant', op.grantId);
    const receipt = op.receipt ? { ...op.receipt } : undefined;
    if (receipt && (!grant || !this.auth.allows(t, b, grant, invoke(op.request)))) delete receipt.result;
    return checked('View', {
      id: op.id,
      phase: op.phase,
      revision: op.revision,
      cleanup: this.c.hooks.held(t, op.id) ? 'held' : 'clear',
      ...(receipt ? { receipt } : {}),
      ...(p.reviewId ? { reviewId: p.reviewId } : {}),
      ...(p.resolution ? { resolution: p.resolution } : {}),
      ...(op.approvalId ? { approvalId: op.approvalId } : {}),
    });
  }
  existing(t: Unit, b: P.Binding, req: P.Request) {
    const id = t.get<string>('request', owner(b.subject, req.key));
    if (!id) return;
    const p = t.need<Pending>('operation', id);
    requireThat(p.op.fingerprint === take(P.fingerprint(b.subject, req)), 'CONFLICT');
    return this.view(t, p, b);
  }
  retry(t: Unit, user: P.Subject, r: P.Request, id: string) {
    if (!r.retryOf) return 1;
    const prev = t.need<Pending>('operation', r.retryOf);
    requireThat(P.sameSubject(user, prev.op.subject), 'NOT_FOUND');
    const old = prev.op.request;
    requireThat(
      prev.op.phase === 'settled' &&
        prev.op.receipt?.reason !== 'succeeded' &&
        (prev.resolution ?? prev.op.receipt?.effect) === 'none' &&
        !this.c.hooks.held(t, prev.op.id),
      'BLOCKED',
    );
    requireThat(prev.depth < 3, 'LIMIT');
    requireThat(
      P.sameCapability(old.capability, r.capability) &&
        old.targetId === r.targetId &&
        old.taskId === r.taskId &&
        old.isolation === r.isolation &&
        hash('args', old.args) === hash('args', r.args),
      'CONFLICT',
    );
    t.insert('successor', r.retryOf, id);
    return prev.depth + 1;
  }
  admit(t: Unit, b: P.Binding, g: P.Grant, r: P.Request, def: P.Declaration) {
    const { subject, epoch } = b;
    requireThat(!this.c.hooks.blocked(t, subject.spaceId, r.targetId), 'BLOCKED');
    const waiting = this.pending(t).filter(
      ({ op }) => op.phase !== 'intent' && P.sameSubject(op.subject, subject),
    );
    requireThat(waiting.length < this.c.settings.maxPending, 'BUSY');
    const id = this.c.unique(t);
    const op: P.Operation = {
      id,
      subject,
      epoch,
      request: r,
      grantId: g.id,
      fingerprint: take(P.fingerprint(subject, r)),
      acceptedAt: t.now,
      deadline: Math.min(t.now + r.timeoutMs, g.until, b.expiresAt),
      revision: 0,
      phase: 'ready',
    };
    const backend = this.c.ports.backend;
    requireThat(backend, 'UNAVAILABLE');
    const p: Pending = {
      op,
      order: t.rows.sequence,
      config: this.c.ports.config.digest,
      backendId: backend.backendId,
      backendRevision: backend.revision,
      depth: this.retry(t, subject, r, id),
      effect: def.effect,
    };
    if (g.approval || def.approval) this.auth.requestApproval(t, op);
    this.c.hooks.attach(t, op);
    t.insert('request', owner(subject, r.key), id);
    this.c.limit(t, id, op.deadline);
    this.save(t, p, op.approvalId ? 'waiting' : 'ready');
    this.c.hooks.audit(t, subject.spaceId, {
      actor: subject,
      action: 'admit',
      decision: 'allow',
      objectId: id,
      grantId: g.id,
      capability: r.capability,
      proof: op.fingerprint,
    });
    return this.view(t, p, b);
  }
  timeout(t: Unit, op: P.Operation) {
    if (this.c.expired(t, op.id, op.deadline)) return true;
    if (op.phase !== 'intent' && op.approvalId) {
      const a = t.need<P.Approval>('approval', op.approvalId);
      return this.c.expired(t, a.id, a.until);
    }
    return false;
  }
  stop(t: Unit, p: Pending, stop: P.Stop) {
    const op = p.op;
    if (op.receipt || op.stop) return;
    op.stop = stop;
    this.c.hooks.audit(t, op.subject.spaceId, {
      actor: op.subject,
      action: 'cancel',
      decision: 'record',
      objectId: op.id,
      code: codes[stop],
    });
    if (op.phase !== 'intent') this.finish(t, p, codes[stop]);
    else {
      this.c.hooks.fence(t, p);
      this.save(t, p, 'intent');
    }
  }
  finish(t: Unit, p: Pending, code?: P.Code, outcome?: P.Outcome, proof?: P.StopProof) {
    const op = p.op;
    requireThat(!op.receipt, 'CONFLICT');
    const dispatched = op.phase === 'intent';
    if (!op.stop && this.timeout(t, op)) op.stop = 'timeout';
    const effect = outcome?.effect ?? (dispatched && p.effect === 'write' ? 'unknown' : 'none');
    const reason =
      op.stop ??
      (outcome?.status === 'ok'
        ? 'succeeded'
        : code === 'DENIED' || code === 'ISOLATION'
          ? 'denied'
          : 'failed');
    const fault =
      effect === 'unknown' ? 'UNKNOWN' : op.stop ? codes[op.stop] : (code ?? outcome?.code ?? 'INTERNAL');
    op.receipt = checked('Receipt', {
      operationId: op.id,
      reason,
      effect,
      at: t.now,
      ...(reason === 'succeeded' ? { result: outcome?.result } : { code: fault }),
    });
    this.auth.voidApproval(t, op);
    if (effect === 'unknown') p.reviewId = this.c.hooks.openReview(t, p);
    if (dispatched) this.c.hooks.clear(t, p, proof);
    this.c.hooks.settle(t, op);
    this.save(t, p, p.reviewId ? 'review' : 'settled');
    this.c.hooks.audit(t, op.subject.spaceId, {
      actor: op.subject,
      action: 'settle',
      decision: 'record',
      effect,
      objectId: op.id,
      ...(op.receipt.code ? { code: op.receipt.code } : {}),
    });
    t.after.push(() => {
      this.c.forget(op.id);
      this.c.hooks.diagnostic('k06', 'settled', op.receipt?.code);
    });
  }
}
