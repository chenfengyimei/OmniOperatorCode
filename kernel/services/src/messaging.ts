import * as P from '@omnioperator/protocols';
import type { MessageStatus } from '@omnioperator/contracts';
import {
  type Engine,
  type Unit,
  checked,
  hash,
  immutable,
  owner,
  requireThat,
  take,
} from '@omnioperator/core';

type Envelope = {
  message: P.Message;
  grantId: string;
  epoch: number;
  digest: string;
  ackMs: number;
  limit: number;
  order: number;
  number: number;
  state: MessageStatus['state'];
  failure?: P.Code;
  delivery?: P.Delivery;
  receiverGrant?: string;
};
type Consumption = { message: P.Message; consumedAt: number; ackRound?: number };
// A failed transaction must not clear the current deadline, nor can a
// redelivery inherit the old round's expired timer.
const ackDeadline = (id: string, number: number) => 'ack:' + id + ':' + number;
const messageDeadline = (id: string) => 'msg:' + id;
export class Messages implements P.Messaging {
  readonly e: Engine;
  constructor(e: Engine) {
    this.e = e;
  }
  #move(t: Unit, item: Envelope, state: Envelope['state']) {
    take(P.transition('p09', item.state, state));
    item.state = state;
    t.set('message', item.message.id, item);
    if (state === 'acked' || state === 'failed') {
      t.rows.remove('outbox', item.message.id);
      t.after.push(() => {
        this.e.c.forget(ackDeadline(item.message.id, item.number));
        this.e.c.forget(messageDeadline(item.message.id));
      });
    }
  }
  sweep(t: Unit) {
    const items: Envelope[] = [];
    for (const id of t.list<string>('outbox')) {
      const item = t.need<Envelope>('message', id),
        m = item.message;
      const grant = t.get<P.Grant>('grant', item.grantId);
      const sender = { subject: m.sender, bootId: this.e.c.boot, epoch: item.epoch, expiresAt: m.until };
      const expired = this.e.c.expired(t, messageDeadline(id), m.until);
      const denied =
        !grant ||
        !this.e.auth.allows(t, sender, grant, { action: 'send', targetId: m.channel, peer: m.recipient });
      // Persist stricter restart settings for future deliveries. A packet
      // already issued keeps the exact ackUntil its receiver was given.
      const { maxDeliveries, ackMs } = this.e.c.settings;
      const tightened = item.limit > maxDeliveries || item.ackMs > ackMs;
      item.limit = Math.min(item.limit, maxDeliveries);
      item.ackMs = Math.min(item.ackMs, ackMs);
      const alarm = ackDeadline(id, item.number);
      const timed =
        item.state === 'inflight' && item.delivery && this.e.c.expired(t, alarm, item.delivery.ackUntil);
      if (expired || denied || ((timed || item.state === 'pending') && item.number >= item.limit)) {
        item.failure = expired ? 'TIMEOUT' : denied ? 'DENIED' : 'LIMIT';
        this.#move(t, item, 'failed');
        continue;
      }
      if (timed) {
        delete item.delivery;
        delete item.receiverGrant;
        this.#move(t, item, 'pending');
        t.after.push(() => this.e.c.forget(alarm));
      } else if (tightened) t.set('message', id, item);
      items.push(item);
    }
    return items.sort((a, b) => a.order - b.order);
  }
  async send(
    h: P.Handle,
    grantId: string,
    key: string,
    recipient: P.Subject,
    channel: string,
    body: P.Json,
    ttlMs: number,
  ) {
    return this.e.auth.withUser(h, true, (t, b) => {
      const peer = checked('Subject', recipient);
      const g = this.e.auth.check(t, b, grantId, { action: 'send', targetId: checked('Id', channel), peer });
      requireThat(checked('Pos', ttlMs) <= 86400000);
      const k = owner(b.subject, channel, checked('Id', key));
      const digest = hash('message.v1', [peer, body, ttlMs]);
      const prior = t.get<string>('message-key', k);
      if (prior) {
        requireThat(t.need<Envelope>('message', prior).digest === digest, 'CONFLICT');
        return prior;
      }
      const { maxMessages, maxDeliveries, ackMs } = this.e.c.settings;
      const active = this.sweep(t);
      requireThat(
        active.filter((x) => P.sameSubject(x.message.sender, b.subject)).length < maxMessages &&
          active.filter((x) => P.sameSubject(x.message.recipient, peer)).length < maxMessages,
        'BUSY',
      );
      const message = checked('Message', {
        id: this.e.c.unique(t),
        key,
        sender: b.subject,
        recipient: peer,
        channel,
        body,
        createdAt: t.now,
        until: Math.min(g.until, t.now + ttlMs),
      });
      const record: Envelope = {
        message,
        grantId,
        epoch: b.epoch,
        digest,
        ackMs,
        limit: maxDeliveries,
        order: t.rows.sequence,
        number: 0,
        state: 'pending',
      };
      t.insert('message-key', k, message.id);
      t.insert('message', message.id, record);
      t.insert('outbox', message.id, message.id);
      t.after.push(() => this.e.c.limit(t, messageDeadline(message.id), message.until));
      return message.id;
    });
  }
  async receive(h: P.Handle, grantId: string, channel: string) {
    return this.e.auth.withUser(h, true, (t, b) => {
      const g = t.need<P.Grant>('grant', checked('Id', grantId), 'DENIED');
      requireThat(g.peer, 'DENIED');
      this.e.auth.check(t, b, grantId, { action: 'receive', targetId: checked('Id', channel), peer: g.peer });
      const item = this.sweep(t).find(
        (x) =>
          x.state === 'pending' &&
          x.message.channel === channel &&
          P.sameSubject(x.message.recipient, b.subject) &&
          g.peer &&
          P.sameSubject(g.peer, x.message.sender),
      );
      if (!item) return;
      const delivery = checked('Delivery', {
        message: item.message,
        number: ++item.number,
        ackUntil: Math.min(item.message.until, t.now + item.ackMs),
      });
      item.delivery = delivery;
      item.receiverGrant = grantId;
      this.#move(t, item, 'inflight');
      t.after.push(() => this.e.c.limit(t, ackDeadline(item.message.id, delivery.number), delivery.ackUntil));
      return delivery;
    });
  }
  #current(t: Unit, b: P.Binding, id: string, number: number) {
    const item = this.sweep(t).find((x) => x.message.id === id);
    requireThat(item?.delivery && item.receiverGrant && item.number === number, 'STALE');
    const m = item.message;
    requireThat(P.sameSubject(m.recipient, b.subject), 'DENIED');
    this.e.auth.check(t, b, item.receiverGrant, { action: 'receive', targetId: m.channel, peer: m.sender });
    return item;
  }
  async consume(
    h: P.Handle,
    delivery: P.Delivery,
    apply: (message: Readonly<P.Message>) => P.Result<void> = () => P.ok(undefined),
  ) {
    return this.e.auth.withUser(h, true, (t, b) => {
      const d = checked('Delivery', delivery);
      const item = this.#current(t, b, d.message.id, d.number);
      requireThat(hash('delivery', item.delivery) === hash('delivery', d), 'CONFLICT');
      const k = owner(b.subject, d.message.id);
      const prior = t.get<Consumption>('inbox', k);
      if (!prior) {
        const result = apply(immutable(item.message));
        requireThat(result?.ok === true || result?.ok === false);
        take(result);
        t.insert('inbox', k, { message: item.message, consumedAt: t.now, ackRound: d.number });
      } else {
        // Old inbox rows prove the effect, never the current round. Only
        // consume can issue a fresh ack, without repeating that effect.
        requireThat(hash('message', prior.message) === hash('message', item.message), 'CONFLICT');
        if (prior.ackRound !== d.number) t.set('inbox', k, { ...prior, ackRound: d.number });
      }
      return checked('Ack', { messageId: d.message.id, recipient: b.subject, number: d.number });
    });
  }
  async ack(h: P.Handle, ack: P.Ack) {
    return this.e.auth.withUser(h, true, (t, b) => {
      const a = checked('Ack', ack);
      requireThat(P.sameSubject(a.recipient, b.subject), 'DENIED');
      const consumed = t.get<Consumption>('inbox', owner(b.subject, a.messageId));
      requireThat(consumed, 'DENIED');
      const existing = t.need<Envelope>('message', a.messageId);
      if (existing.state === 'acked' && existing.number === a.number) return;
      requireThat(consumed.ackRound === a.number, 'STALE');
      this.#move(t, this.#current(t, b, a.messageId, a.number), 'acked');
    });
  }
  async status(h: P.Handle, id: string) {
    return this.e.auth.withUser(h, true, (t, b) => {
      this.sweep(t);
      const item = t.need<Envelope>('message', checked('Id', id));
      requireThat(P.sameSubject(b.subject, item.message.sender), 'NOT_FOUND');
      return { state: item.state, number: item.number, ...(item.failure ? { code: item.failure } : {}) };
    });
  }
}
