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
        this.e.c.forget('ack.' + item.message.id);
        this.e.c.forget('msg.' + item.message.id);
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
      const expired = this.e.c.expired(t, 'msg.' + id, m.until);
      const denied =
        !grant ||
        !this.e.auth.allows(t, sender, grant, { action: 'send', targetId: m.channel, peer: m.recipient });
      const timed =
        item.state === 'inflight' &&
        item.delivery &&
        this.e.c.expired(t, 'ack.' + id, item.delivery.ackUntil);
      if (
        expired ||
        denied ||
        (timed && item.number >= Math.min(item.limit, this.e.c.settings.maxDeliveries))
      ) {
        item.failure = expired ? 'TIMEOUT' : denied ? 'DENIED' : 'LIMIT';
        this.#move(t, item, 'failed');
        continue;
      }
      if (timed) {
        delete item.delivery;
        delete item.receiverGrant;
        this.#move(t, item, 'pending');
        this.e.c.forget('ack.' + id);
      }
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
      this.e.c.limit(t, 'msg.' + message.id, message.until);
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
        ackUntil: Math.min(item.message.until, t.now + Math.min(item.ackMs, this.e.c.settings.ackMs)),
      });
      item.delivery = delivery;
      item.receiverGrant = grantId;
      this.#move(t, item, 'inflight');
      this.e.c.limit(t, 'ack.' + item.message.id, delivery.ackUntil);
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
      if (!t.get('inbox', k)) {
        const result = apply(immutable(item.message));
        requireThat(result?.ok === true || result?.ok === false);
        take(result);
        t.insert('inbox', k, { message: item.message, consumedAt: t.now });
      }
      return checked('Ack', { messageId: d.message.id, recipient: b.subject, number: d.number });
    });
  }
  async ack(h: P.Handle, ack: P.Ack) {
    return this.e.auth.withUser(h, true, (t, b) => {
      const a = checked('Ack', ack);
      requireThat(P.sameSubject(a.recipient, b.subject), 'DENIED');
      requireThat(t.get('inbox', owner(b.subject, a.messageId)), 'DENIED');
      const existing = t.need<Envelope>('message', a.messageId);
      if (existing.state === 'acked' && existing.number === a.number) return;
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
