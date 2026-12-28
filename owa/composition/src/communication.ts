import type { Store } from '@omnioperator/project-store';
import { ensure, fingerprint } from '@omnioperator/owa-core';
import { validate } from '@omnioperator/ow-contracts/record-v1';
import type { Task, Notice } from '@omnioperator/ow-contracts';
import { messageRoute } from '@omnioperator/owa-adapters/channel-binding';
import type { channel } from '@omnioperator/owa-adapters';
import { validate as packetValue } from '@omnioperator/protocols';
import { delivery } from './delivery.js';
import { invalidNotice, pendingNotice, type Outbox } from './notice-state.js';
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
    const problem = invalidNotice(db, n, rev);
    if (problem) throw Error(problem);
    for (const ref of n.references) {
      proof.artifact(ref, n.from);
      proof.artifact(ref, n.to);
    }
  }
  function send(actor: string, key: string, input: Omit<Notice, 'from' | 'id' | 'state'>) {
    return db.command(actor, key, ['notice', input], (emit) => {
      const n = validate('ow26', { ...input, from: actor, id: db.id(), state: 'queued' });
      const rev = db.need<{ revision: number }>('ar.relation', n.relationship).revision;
      permitted(n, rev);
      ensure(
        Buffer.byteLength(n.body) <= (capacity?.messageBytes ?? 32768) &&
          db.list<Notice>('notice').filter((m) => m.taskId === n.taskId && pendingNotice(db, m)).length <
            (capacity?.messages ?? 256),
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
  const deliver: (id: string, port: Transport) => Promise<string> = delivery(db, check);
  function consume(actor: string, id: string, kernelId: string) {
    const n = db.need<Notice>('notice', id);
    const box = db.need<Outbox>('outbox', id);
    ensure(
      n.to === actor && box.state === 'sent' && packetValue('Id', kernelId).ok && box.message === kernelId,
      'DENIED',
    );
    if (db.get('inbox', id)) return;
    ensure(n.state === 'delivered', 'DENIED');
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
    const parsed = packetValue('Delivery', packet.delivery);
    ensure(parsed.ok, 'DENIED');
    const { message } = parsed.value;
    const n = db.need<Notice>('notice', message.key);
    ensure(
      typeof message.body === 'object' &&
        message.body !== null &&
        !Array.isArray(message.body) &&
        Object.keys(message.body).length === 1 &&
        Reflect.get(message.body, 'reference') === n.id,
      'DENIED',
    );
    ensure(n.to === actor, 'DENIED');
    const old = db.need<Outbox>('outbox', n.id);
    ensure(
      old.state === 'sent' &&
        old.message === message.id &&
        (!old.scope || old.scope === messageRoute(port.receive)),
      'DENIED',
    );
    if (n.state !== 'consumed' && !pendingNotice(db, n)) {
      if (n.state !== 'revoked') revoke(db.owner, fingerprint(['discard', n.id]), n.id);
      await packet.ack();
      throw Error('REVOKED');
    }
    const value = consume(actor, n.id, message.id);
    try {
      await packet.ack();
    } catch (error) {
      // Consumption is durable. Losing this return value would leave the
      // caller with no body even on the kernel's next delivery round.
      if (!value) throw error;
      const intent = ['ack-unconfirmed', n.id, message.id, parsed.value.number];
      db.command(actor, fingerprint(intent), intent, (emit) => {
        emit('MessageAckUnconfirmed', n.id);
        return true;
      });
    }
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
