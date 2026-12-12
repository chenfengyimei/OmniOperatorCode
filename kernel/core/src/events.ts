import * as P from '@omnioperator/protocols';
import { type Context, checked, key, immutable, safe, requireThat } from './context.js';
import type { Gateway } from './security.js';
type Listener = Parameters<P.Events['subscribe']>[3];
type Sub = {
  state: P.Subscription['state'];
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
  #refs = new WeakMap<P.Subscription, Sub>();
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
      this.auth.check(t, b, grantId, { action: 'observe', targetId: checked('Id', topic) });
      requireThat(
        [...this.#active].filter((s) => P.sameSubject(s.subject, b.subject)).length <
          this.c.settings.maxSubscriptions,
        'LIMIT',
      );
      const sub: Sub = {
        state: 'active',
        subject: b.subject,
        handle,
        grantId,
        topic,
        listener,
        queue: [],
        running: false,
      };
      const ref = Object.freeze({
        get state() {
          return sub.state;
        },
        toJSON() {
          throw new Error('private subscription');
        },
      }) as unknown as P.Subscription;
      this.#refs.set(ref, sub);
      this.#active.add(sub);
      return ref;
    });
  }
  #end(s: Sub, state: 'closed' | 'gap' = 'closed') {
    if (this.#active.delete(s)) {
      s.state = state;
      s.queue.length = 0;
    }
  }
  unsubscribe(subscription: P.Subscription) {
    const s = this.#refs.get(subscription);
    if (!s) return P.fail('DENIED');
    this.#end(s);
    return P.ok(undefined);
  }
  drop(grantId?: string) {
    for (const sub of this.#active) if (!grantId || sub.grantId === grantId) this.#end(sub);
  }
  publishAfterCommit(source: string, spaceId: string, topic: string, data: P.JsonObject) {
    return safe(() => {
      const id = key(spaceId, source, topic);
      const seq = (this.#seq.get(id) ?? 0) + 1;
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
    while (s.state === 'active' && s.queue.length) {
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
