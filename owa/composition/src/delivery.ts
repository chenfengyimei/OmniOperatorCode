import type { Store } from '@omnioperator/project-store';
import type { Notice } from '@omnioperator/ow-contracts';
import { ensure, fingerprint } from '@omnioperator/owa-core';
import { validate } from '@omnioperator/protocols';
import { messageRoute } from '@omnioperator/owa-adapters/channel-binding';
import type { channel } from '@omnioperator/owa-adapters';
import { invalidNotice, type Outbox } from './notice-state.js';

type Port = ReturnType<typeof channel>;

export function delivery(db: Store, check: (n: Notice) => void) {
  const pending = new Map<string, Promise<string>>();
  async function send(id: string, port: Port) {
    const n = db.need<Notice>('notice', id);
    const box = db.need<Outbox>('outbox', id);
    if (box.state === 'sent' && n.state === 'consumed') return box.message;
    check(n);
    if (box.state === 'sent') return box.message;
    const sender = messageRoute(port.send);
    const receiver = messageRoute(port.receive);
    const scope = sender ?? receiver;
    if (box.state === 'sending') {
      // Only the original kernel sender deduplicates by channel, key, peer
      // and TTL. Never retry an arbitrary transport with an unknown outcome.
      ensure(box.scope && box.scope === sender && box.scope === receiver, 'REVIEW');
    }
    ensure(!sender || sender === receiver, 'DENIED');
    const ttl = db.command(db.owner, fingerprint(['delivery-intent', id]), ['envelope', id], (emit) => {
      const now = db.now();
      const duration = Math.min(n.until - now, 86400000);
      ensure(duration > 0, 'EXPIRED');
      db.put('outbox', id, {
        id,
        state: 'sending',
        ttl: duration,
        until: now + duration,
        ...(scope ? { scope } : {}),
      } satisfies Outbox);
      emit('DeliveryRequested', id);
      return duration;
    });
    const message = await port.send(id, ttl);
    ensure(validate('Id', message).ok, 'REVIEW');
    const cause = db.command(db.owner, fingerprint(['delivery', id]), ['delivery', id, message], (emit) => {
      const current = db.need<Notice>('notice', id);
      const intent = db.need<Outbox>('outbox', id);
      ensure(intent.state === 'sending' && intent.ttl === ttl, 'REVIEW');
      const problem = invalidNotice(db, current, db.need('notice-rev', id));
      db.put('outbox', id, {
        id,
        state: 'sent',
        message,
        ...(scope ? { scope } : {}),
        ...(intent.until ? { until: intent.until } : {}),
      } satisfies Outbox);
      db.put('notice', id, { ...current, state: problem ? 'revoked' : 'delivered' });
      emit(problem ? 'MessageDiscarded' : 'MessageDelivered', id);
      return problem ?? null;
    });
    if (cause) throw Error(cause);
    return message;
  }
  return async function deliver(id: string, port: Port) {
    const active = pending.get(id);
    if (active) return active;
    // Reserve the shared flight before the transport can call back.
    const result = Promise.resolve().then(() => send(id, port));
    pending.set(id, result);
    try {
      return await result;
    } finally {
      pending.delete(id);
    }
  };
}
