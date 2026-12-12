import * as P from '@omnioperator/protocols';
import type { Pending } from '@omnioperator/contracts';
import { type Context, type Unit, checked, owner, reference, requireThat, take } from './context.js';

export const invoke = (r: P.Request): P.Target => ({
  action: 'invoke',
  targetId: r.targetId,
  capability: r.capability,
});
export class Gateway implements P.Identity {
  readonly c: Context;
  #bindings = new WeakMap<P.Handle, { binding: P.Binding; end: number }>();
  onRevoked: (t: Unit, g: P.Grant) => void = () => {};
  onDecision: (t: Unit, p: Pending, allow: boolean) => void = () => {};
  active: (t: Unit, ref: P.CapabilityRef) => boolean = () => false;
  restrict: (t: Unit, grant: P.Grant) => void = () => {};
  constructor(c: Context) {
    this.c = c;
  }
  epoch(t: Unit, subject: P.Subject) {
    return t.get<number>('epochs', owner(subject)) ?? 1;
  }
  create(t: Unit, actor: P.Subject, subject: P.Subject, expiresAt: number) {
    const user = checked('Subject', subject);
    requireThat(user.spaceId === actor.spaceId, 'DENIED');
    requireThat(checked('Time', expiresAt) > t.now && expiresAt - t.now <= 86400000);
    const handle = reference<P.Handle>();
    const binding = checked('Binding', {
      subject: user,
      bootId: this.c.boot,
      epoch: this.epoch(t, user),
      expiresAt,
    });
    this.c.hooks.audit(t, user.spaceId, {
      actor,
      action: 'bind',
      decision: 'allow',
      objectId: user.principalId,
    });
    t.after.push(() => this.#bindings.set(handle, { binding, end: t.mono + expiresAt - t.now }));
    return handle;
  }
  async bind(admin: P.Admin<'identity'>, subject: P.Subject, expiresAt: number) {
    return this.c.access(true, (t) => this.create(t, this.c.admin('identity', admin), subject, expiresAt));
  }
  actor(h: P.Handle) {
    return this.#bindings.get(h)?.binding.subject;
  }
  withUser<T>(handle: P.Handle, write: boolean, fn: (t: Unit, b: P.Binding) => T) {
    return this.c.access(write, (t) => fn(t, this.identity(t, handle)), this.actor(handle));
  }
  identity(t: Unit, handle: P.Handle) {
    const ref = this.#bindings.get(handle);
    requireThat(
      ref &&
        ref.end > t.mono &&
        ref.binding.expiresAt > t.now &&
        ref.binding.epoch === this.epoch(t, ref.binding.subject),
      'DENIED',
    );
    return checked('Binding', ref.binding);
  }
  expiry(t: Unit, handle: P.Handle, grant: P.Grant) {
    const ref = this.#bindings.get(handle);
    requireThat(ref && P.sameSubject(ref.binding.subject, grant.subject), 'DENIED');
    const wall = Math.min(ref.binding.expiresAt, grant.until);
    const mono = Math.min(ref.end, this.c.limit(t, grant.id, grant.until), t.mono + (wall - t.now));
    return { wall, mono };
  }
  resolve(h: P.Handle) {
    return this.withUser(h, false, (_, b) => b);
  }
  invalidateIn(t: Unit, actor: P.Subject, subject: P.Subject, expected: number) {
    const user = checked('Subject', subject);
    requireThat(user.spaceId === actor.spaceId, 'DENIED');
    requireThat(checked('Pos', expected) === this.epoch(t, user), 'STALE');
    requireThat(Number.isSafeInteger(expected + 1), 'LIMIT');
    t.set('epochs', owner(user), expected + 1);
    for (const grant of t.list<P.Grant>('grant'))
      if (P.sameSubject(user, grant.subject)) this.revokeIn(t, actor, grant);
    this.c.hooks.audit(t, user.spaceId, {
      actor,
      action: 'revoke',
      decision: 'record',
      objectId: user.principalId,
    });
    return expected + 1;
  }
  async invalidate(admin: P.Admin<'identity'>, subject: P.Subject, expected: number) {
    return this.c.access(true, (t) =>
      this.invalidateIn(t, this.c.admin('identity', admin), subject, expected),
    );
  }
  async grant(admin: P.Admin<'grants'>, spec: P.GrantSpec) {
    return this.c.access(true, (t) => {
      const actor = this.c.admin('grants', admin);
      const input = checked('JsonObject', spec);
      for (const field of ['id', 'status', 'epoch']) requireThat(!Object.hasOwn(input, field));
      const subject = checked('Subject', input['subject']);
      requireThat(actor.spaceId === subject.spaceId, 'DENIED');
      const g = checked('Grant', {
        ...input,
        id: this.c.unique(t),
        epoch: this.epoch(t, subject),
        status: 'active',
      });
      requireThat(g.until > t.now, 'DENIED');
      if (g.capability) requireThat(this.active(t, g.capability), 'STALE');
      this.restrict(t, g);
      t.insert('grant', g.id, g);
      this.c.limit(t, g.id, g.until);
      this.c.hooks.audit(t, actor.spaceId, {
        actor,
        action: 'grant',
        decision: 'allow',
        grantId: g.id,
        objectId: g.subject.principalId,
        ...(g.capability ? { capability: g.capability } : {}),
      });
      return g;
    });
  }
  revokeIn(t: Unit, actor: P.Subject, g: P.Grant) {
    requireThat(actor.spaceId === g.subject.spaceId, 'DENIED');
    if (g.status === 'revoked') return g;
    g.status = 'revoked';
    t.set('grant', g.id, g);
    this.c.hooks.audit(t, actor.spaceId, { actor, action: 'revoke', decision: 'allow', grantId: g.id });
    this.onRevoked(t, g);
    t.after.push(() => this.c.forget(g.id));
    return g;
  }
  async revoke(admin: P.Admin<'grants'>, id: string) {
    const result = this.c.run(true, (t) => {
      const actor = this.c.admin('grants', admin);
      return this.revokeIn(t, actor, t.need<P.Grant>('grant', checked('Id', id), 'DENIED'));
    });
    if (!result.ok && ['UNAVAILABLE', 'INTERNAL', 'UNKNOWN', 'AUDIT'].includes(result.error.code))
      this.c.block();
    return result;
  }
  allows(t: Unit, b: P.Binding, g: P.Grant, target: P.Target) {
    return (
      b.bootId === this.c.boot &&
      b.epoch === this.epoch(t, b.subject) &&
      P.matchesGrant(b, g, target, t.now) &&
      !this.c.expired(t, g.id, g.until) &&
      (!g.capability || this.active(t, g.capability))
    );
  }
  check(t: Unit, b: P.Binding, id: string, target: P.Target) {
    const g = t.need<P.Grant>('grant', checked('Id', id), 'DENIED');
    requireThat(this.allows(t, b, g, target), 'DENIED');
    return g;
  }
  recheck(t: Unit, op: P.Operation) {
    const b = { subject: op.subject, bootId: this.c.boot, epoch: op.epoch, expiresAt: op.deadline };
    return this.check(t, b, op.grantId, invoke(op.request));
  }
  requestApproval(t: Unit, op: P.Operation, prior?: number) {
    const a = checked('Approval', {
      id: this.c.unique(t),
      operationId: op.id,
      grantId: op.grantId,
      epoch: op.epoch,
      fingerprint: op.fingerprint,
      state: 'pending',
      until: Math.min(prior ?? Infinity, op.deadline, op.acceptedAt + this.c.settings.approvalMs),
    });
    t.insert('approval', a.id, a);
    op.approvalId = a.id;
    this.c.limit(t, a.id, a.until);
  }
  change(t: Unit, a: P.Approval, next: P.ApprovalState) {
    take(P.transition('p04', a.state, next));
    a.state = next;
    t.set('approval', a.id, a);
    if (!['approved', 'pending'].includes(next)) t.after.push(() => this.c.forget(a.id));
  }
  voidApproval(t: Unit, op: P.Operation) {
    if (!op.approvalId) return;
    const a = t.need<P.Approval>('approval', op.approvalId);
    if (a.state === 'pending' || a.state === 'approved') this.change(t, a, 'invalid');
  }
  consume(t: Unit, op: P.Operation, required: boolean) {
    requireThat(!required || op.approvalId, 'DENIED');
    if (!op.approvalId) return;
    const a = t.need<P.Approval>('approval', op.approvalId);
    requireThat(
      a.operationId === op.id &&
        a.fingerprint === op.fingerprint &&
        a.grantId === op.grantId &&
        a.epoch === op.epoch &&
        a.state === 'approved' &&
        !this.c.expired(t, a.id, a.until),
      'DENIED',
    );
    this.change(t, a, 'consumed');
  }
  async decide(admin: P.Admin<'approval'>, id: string, fingerprint: string, allow: boolean) {
    return this.c.access(true, (t) => {
      const actor = this.c.admin('approval', admin);
      const a = t.need<P.Approval>('approval', checked('Id', id), 'DENIED');
      const p = t.need<Pending>('operation', a.operationId);
      requireThat(actor.spaceId === p.op.subject.spaceId && !P.sameSubject(actor, p.op.subject), 'DENIED');
      requireThat(typeof allow === 'boolean');
      requireThat(a.fingerprint === fingerprint, 'CONFLICT');
      requireThat(a.state !== 'invalid', 'STALE');
      if (a.state !== 'pending') {
        requireThat(allow === (a.state !== 'denied'), 'CONFLICT');
        return a;
      }
      requireThat(!this.c.expired(t, a.id, a.until), 'STALE');
      this.recheck(t, p.op);
      this.change(t, a, allow ? 'approved' : 'denied');
      this.c.hooks.audit(t, actor.spaceId, {
        actor,
        action: 'approve',
        decision: allow ? 'allow' : 'deny',
        objectId: a.id,
        grantId: a.grantId,
        proof: fingerprint,
      });
      this.onDecision(t, p, allow);
      return a;
    });
  }
}
