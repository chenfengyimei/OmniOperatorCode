import * as P from '@omnioperator/protocols';
import { type Context, Signal, checked, key, immutable, safe, requireThat } from './context.js';
import type { Gateway } from './security.js';
type Listener = Parameters<P.Events['subscribe']>[3];
type Status = { state: P.Subscription['state'] };
// A caller retaining a finished subscription must not keep its listener or identity alive.
function reference(status: Status) {
  return Object.freeze({
    get state() {
      return status.state;
    },
    toJSON() {
      throw new Error('private subscription');
    },
  }) as unknown as P.Subscription;
}
type Sub = {
  status: Status;
  ref: P.Subscription;
  expiry: { wall: number; mono: number };
  timer: Signal;
  subject: P.Subject;
  handle: P.Handle;
  grantId: string;
  topic: string;
  listener: Listener;
  queue: P.Event[];
  running: boolean;
};
export class Events implements P.Events {
  #active = new Set<Sub>();
  #refs = new WeakMap<P.Subscription, Sub | null>();
  #seq = new Map<string, number>();
  readonly auth: Gateway;
  readonly c: Context;
  constructor(c: Context, auth: Gateway) {
    this.c = c;
    this.auth = auth;
  }
  subscribe(handle: P.Handle, grantId: string, topic: string, listener: Listener) {
    return this.auth.withUser(handle, false, (t, b) => {
      requireThat(typeof listener === 'function');
      const grant = this.auth.check(t, b, grantId, { action: 'observe', targetId: checked('Id', topic) });
      // A new registration may race the timer, or wall time may have advanced first.
      let count = 0;
      for (const s of this.#active) {
        if (t.now >= s.expiry.wall || t.mono >= s.expiry.mono) this.#end(s);
        else if (P.sameSubject(s.subject, b.subject)) count++;
      }
      requireThat(count < this.c.settings.maxSubscriptions, 'LIMIT');
      const status: Status = { state: 'active' };
      const ref = reference(status);
      const sub: Sub = {
        status,
        ref,
        expiry: this.auth.expiry(t, handle, grant),
        timer: new Signal(),
        subject: b.subject,
        handle,
        grantId,
        topic,
        listener,
        queue: [],
        running: false,
      };
      t.after.push(() => {
        this.#refs.set(ref, sub);
        this.#active.add(sub);
        void this.#expire(sub);
      });
      return ref;
    });
  }
  async #expire(s: Sub) {
    try {
      await this.c.clock.waitUntil(s.expiry.mono, s.timer);
    } catch {
      // A faulty clock cannot extend observation rights.
    }
    this.#end(s);
  }
  #end(s: Sub, state: 'closed' | 'gap' = 'closed') {
    if (this.#active.delete(s)) {
      s.status.state = state;
      this.#refs.set(s.ref, null);
      s.timer.abort();
      s.queue.length = 0;
    }
  }
  unsubscribe(subscription: P.Subscription) {
    const s = this.#refs.get(subscription);
    if (s === undefined) return P.fail('DENIED');
    if (s) this.#end(s);
    return P.ok(undefined);
  }
  drop(grantId?: string) {
    for (const sub of this.#active) if (!grantId || sub.grantId === grantId) this.#end(sub);
  }
  publishAfterCommit(source: string, spaceId: string, topic: string, data: P.JsonObject) {
    return safe(() => {
      const id = key(spaceId, source, topic);
      const seq = (this.#seq.get(id) ?? 0) + 1;
      if (!Number.isSafeInteger(seq)) {
        for (const s of this.#active)
          if (s.subject.spaceId === spaceId && s.topic === topic) this.#end(s, 'gap');
        requireThat(false, 'LIMIT');
      }
      const event = immutable(
        checked('Event', {
          source,
          spaceId,
          topic,
          data,
          seq,
          id: this.c.id(),
          bootId: this.c.boot,
          traceId: this.c.id(),
          at: this.c.sample().wallMs,
        }),
      );
      this.#seq.set(id, seq);
      for (const s of this.#active) {
        if (s.subject.spaceId !== spaceId || s.topic !== topic) continue;
        if (s.queue.length >= this.c.settings.eventDepth) {
          this.#end(s, 'gap');
          continue;
        }
        s.queue.push(event);
        if (!s.running) {
          s.running = true;
          void Promise.resolve().then(() => this.#pump(s));
        }
      }
    });
  }
  async #pump(s: Sub) {
    while (s.status.state === 'active' && s.queue.length) {
      const next = s.queue.shift();
      if (!next) break;
      const allowed = this.auth.withUser(s.handle, false, (t, b) =>
        this.auth.check(t, b, s.grantId, { action: 'observe', targetId: s.topic }),
      );
      if (!allowed.ok) {
        this.#end(s);
        break;
      }
      try {
        const deliver = s.listener;
        await deliver(next);
      } catch {
        this.c.hooks.diagnostic('k03', 'listener', 'INTERNAL');
      }
    }
    s.running = false;
  }
}
