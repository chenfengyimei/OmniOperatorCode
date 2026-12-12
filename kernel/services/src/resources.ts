import * as P from '@omnioperator/protocols';
import type { Pending } from '@omnioperator/contracts';
import { type Context, type Unit, checked, key, requireThat, take } from '@omnioperator/core';
export type Occupancy = {
  lease: P.Lease;
  subject: P.Subject;
  backendId: string;
  revision: number;
  proof?: P.StopProof;
};
const target = (space: string, id: string) => key(space, id);
export class Resources {
  readonly c: Context;
  constructor(c: Context) {
    this.c = c;
  }
  stats(t: Unit) {
    const occupied = t.list<Occupancy>('occupied');
    const blocked = new Set(t.rows.all('suspended').map(([id]) => id));
    for (const { lease } of occupied)
      if (lease.state === 'fenced') blocked.add(target(lease.spaceId, lease.targetId));
    return {
      active: occupied.filter((v) => !v.proof).length,
      blocked: blocked.size,
    };
  }
  blocked(t: Unit, space: string, id: string) {
    const k = target(space, id);
    return !!t.get('suspended', k) || t.get<Occupancy>('occupied', k)?.lease.state === 'fenced';
  }
  held(t: Unit, id: string) {
    return !!t.get('holder', id);
  }
  inspect(t: Unit, id: string) {
    const k = t.get<string>('holder', id);
    if (!k) return;
    const item = t.need<Occupancy>('occupied', k, 'BLOCKED');
    requireThat(item.lease.operationId === id, 'STALE');
    return item;
  }
  claim(t: Unit, p: Pending) {
    const { op } = p,
      { subject } = op;
    const k = target(subject.spaceId, op.request.targetId);
    if (t.get('occupied', k) || t.get('suspended', k)) return;
    const running = t.list<Occupancy>('occupied').filter((v) => !v.proof);
    if (
      running.length >= this.c.settings.maxActive ||
      running.filter((v) => P.sameSubject(v.subject, subject)).length >= this.c.settings.maxPerSubject
    )
      return;
    const fence = (t.get<number>('fence', k) ?? 0) + 1;
    requireThat(Number.isSafeInteger(fence), 'LIMIT');
    const until = Math.min(op.deadline, t.now + this.c.settings.leaseMs);
    const lease = checked('Lease', {
      spaceId: subject.spaceId,
      targetId: op.request.targetId,
      operationId: op.id,
      bootId: this.c.boot,
      fence,
      until,
      state: 'held',
    });
    t.set('fence', k, fence);
    t.insert('holder', op.id, k);
    t.insert('occupied', k, { lease, subject, backendId: p.backendId, revision: p.backendRevision });
    this.c.limit(t, 'lease.' + op.id, until);
    return lease;
  }
  validLease(t: Unit, lease: P.Lease) {
    const current = this.inspect(t, lease.operationId)?.lease;
    return (
      !!current &&
      current.state === 'held' &&
      current.bootId === this.c.boot &&
      current.bootId === lease.bootId &&
      current.fence === lease.fence &&
      current.targetId === lease.targetId &&
      current.spaceId === lease.spaceId &&
      !this.c.expired(t, 'lease.' + lease.operationId, current.until)
    );
  }
  renew(t: Unit, p: Pending) {
    const item = this.inspect(t, p.op.id);
    requireThat(item, 'STALE');
    const l = item.lease,
      id = 'lease.' + l.operationId;
    requireThat(
      !p.op.stop && l.bootId === this.c.boot && l.state === 'held' && !this.c.expired(t, id, l.until),
      'STALE',
    );
    const until = Math.min(p.op.deadline, t.now + this.c.settings.leaseMs);
    if (until <= l.until) return l;
    l.until = until;
    t.set('occupied', target(l.spaceId, l.targetId), item);
    t.after.push(() => {
      this.c.forget(id);
      this.c.limit(t, id, until);
    });
    return l;
  }
  fence(t: Unit, p: Pending) {
    const item = this.inspect(t, p.op.id);
    if (!item || item.lease.state === 'fenced') return;
    const l = item.lease;
    take(P.transition('p13', l.state, 'fenced'));
    l.state = 'fenced';
    t.set('occupied', target(l.spaceId, l.targetId), item);
    this.c.hooks.audit(t, l.spaceId, {
      actor: p.op.subject,
      action: 'fence',
      decision: 'record',
      objectId: l.operationId,
    });
  }
  clear(t: Unit, p: Pending, proof?: P.StopProof) {
    const item = this.inspect(t, p.op.id);
    if (!item) return;
    const l = item.lease,
      k = target(l.spaceId, l.targetId);
    if (proof) {
      const checkedProof = checked('StopProof', proof);
      requireThat(P.stopped(l, item.backendId, checkedProof), 'STALE');
      item.proof = checkedProof;
      t.set('occupied', k, item);
    }
    if (!item.proof || !p.op.receipt || (!p.resolution && p.op.receipt.effect === 'unknown')) {
      this.fence(t, p);
      return;
    }
    take(P.transition('p13', l.state, 'released'));
    l.state = 'released';
    t.insert('released', l.operationId, item);
    t.rows.remove('occupied', k);
    t.rows.remove('holder', l.operationId);
    t.after.push(() => this.c.forget('lease.' + l.operationId));
    this.c.hooks.audit(t, l.spaceId, {
      actor: p.op.subject,
      action: 'release',
      decision: 'record',
      objectId: l.operationId,
    });
  }
}
