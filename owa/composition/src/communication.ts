import type { Store } from '@omnioperator/project-store';
import { ensure, fingerprint } from '@omnioperator/owa-core';
import { validate } from '@omnioperator/ow-contracts/record-v1';
import type { Task, Notice } from '@omnioperator/ow-contracts';
import type { channel } from '@omnioperator/owa-adapters';
import type { Relationship } from '@omnioperator/ar-contracts';
import type { evidence } from './evidence.js';
import type { OwaCapacity } from '@omnioperator/owa-core';
export type Transport = ReturnType<typeof channel>;
export function communications(
  db: Store,
  proof: ReturnType<typeof evidence>,
  notify: (taskId: string, reference: string) => void,
  capacity?: Pick<OwaCapacity, 'messages' | 'messageBytes'>,
) {
  const { now } = db;
  function permitted(n: Notice, rev: number) {
    const r = db.need<Relationship>('ar.relation', n.relationship);
    ensure(
      r.revision === rev &&
        r.state === 'active' &&
        r.from <= now() &&
        now() < r.until &&
        n.until > now() &&
        n.state !== 'revoked' &&
        n.state !== 'consumed',
      'REVOKED',
    );
    ensure(
      (r.source === n.from && r.target === n.to) ||
        (r.direction === 'both' && r.target === n.from && r.source === n.to),
      'SCOPE',
    );
    const t = db.need<Task>('task', n.taskId);
    ensure(
      t.workstream === n.to && t.goalRevision === db.need<{ revision: number }>('goal', t.goalId).revision,
      'STALE',
    );
    for (const ref of n.references) {
      proof.artifact(ref, n.from);
      proof.artifact(ref, n.to);
    }
  }
  function send(actor: string, key: string, input: Omit<Notice, 'from' | 'id' | 'state'>) {
    return db.command(actor, key, ['notice', input], (emit) => {
      const n = validate('ow26', { ...input, from: actor, id: db.id(), state: 'queued' });
      const rev = db.need<Relationship>('ar.relation', n.relationship).revision;
      permitted(n, rev);
      ensure(
        Buffer.byteLength(n.body) <= (capacity?.messageBytes ?? 32768) &&
          db.list<Notice>('notice').filter((m) => m.taskId === n.taskId).length < (capacity?.messages ?? 256),
        'LIMIT',
      );
      db.put('notice', n.id, n);
      db.put('notice-rev', n.id, rev);
      db.put('outbox', n.id, { id: n.id, state: 'queued' });
      emit('MessageQueued', n.id);
      return n.id;
    });
  }
  const check = (n: Notice) => permitted(n, db.need<number>('notice-rev', n.id));
  async function deliver(id: string, port: Transport) {
    const n = db.need<Notice>('notice', id);
    check(n);
    const intent = db.command(db.owner, fingerprint(['delivery-intent', id]), ['envelope', id], (emit) => {
      const ttl = n.until - now();
      ensure(ttl > 0, 'EXPIRED');
      db.put('outbox', id, { id, state: 'sending', ttl });
      emit('DeliveryRequested', id);
      return ttl;
    });
    const message = await port.send(id, intent);
    return db.command(db.owner, fingerprint(['delivery', id]), ['delivery', id, message], (emit) => {
      const current = db.need<Notice>('notice', id);
      check(current);
      db.put('outbox', id, { id, state: 'sent', message });
      db.put('notice', id, { ...current, state: 'delivered' });
      emit('MessageDelivered', id);
      return message;
    });
  }
  function consume(actor: string, id: string, kernelId: string) {
    const n = db.need<Notice>('notice', id);
    ensure(n.to === actor && db.need<{ message: string }>('outbox', id).message === kernelId, 'DENIED');
    if (db.get('inbox', id)) return;
    check(n);
    const result = db.command(actor, fingerprint(['consume', id]), ['consume', id], (emit) => {
      db.put('inbox', id, { id, at: now() });
      db.put('notice', id, { ...n, state: 'consumed' });
      if (n.mode === 'request-work') db.put('suggestion', id, { taskId: n.taskId, reference: id });
      emit('MessageConsumed', id);
      return { body: n.body, references: n.references };
    });
    if (n.mode === 'wake') notify(n.taskId, id);
    return result;
  }
  async function receive(actor: string, port: Transport) {
    const packet = await port.receive();
    if (!packet) return;
    const { message } = packet.delivery;
    const n = db.need<Notice>('notice', message.key);
    ensure(
      typeof message.body === 'object' &&
        message.body !== null &&
        !Array.isArray(message.body) &&
        Reflect.get(message.body, 'reference') === n.id,
      'DENIED',
    );
    ensure(n.to === actor, 'DENIED');
    const old = db.need<{ message: string }>('outbox', n.id);
    ensure(old.message === message.id, 'DENIED');
    if (n.state === 'revoked' || n.until <= now()) {
      await packet.ack();
      throw Error('REVOKED');
    }
    const value = consume(actor, n.id, message.id);
    await packet.ack();
    return value;
  }
  function revoke(actor: string, key: string, id: string) {
    return db.command(actor, key, ['revoke-message', id], (emit) => {
      const n = db.need<Notice>('notice', id);
      ensure((actor === db.owner || actor === n.from) && n.state !== 'consumed', 'DENIED');
      db.put('notice', id, { ...n, state: 'revoked' });
      emit('MessageRevoked', id);
      return true;
    });
  }
  function context(id: string, reader: string) {
    const t = db.need<Task>('task', id);
    ensure(t.workstream === reader || reader === db.owner, 'DENIED');
    const sources = t.inputs.map((ref) => proof.artifact(ref, reader).id);
    const view = { taskId: id, objective: t.objective, constraints: [t.criteria], sources };
    return validate('ow20', { ...view, digest: fingerprint(view) });
  }
  return { send, deliver, receive, revoke, consume, context };
}
