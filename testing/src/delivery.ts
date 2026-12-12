import {
  type Ack,
  type Delivery,
  type Event,
  type Settings,
  type Subject,
  fail,
  ok,
  sameSubject,
  transition,
  validate,
  defaultSettings,
  canonicalize,
} from '@omnioperator/protocols';
import { fixtures, unwrap } from './fixtures.js';

// One stream, one manually driven subscriber. Nothing relies on scheduler timing.
export class EventProbe {
  readonly #depth: number;
  readonly #waiting: Event[] = [];
  #current: Event | undefined;
  #sequence = 0;
  state: 'active' | 'closed' | 'gap' = 'active';
  readonly seen: number[] = [];
  constructor(depth = defaultSettings.eventDepth) {
    this.#depth = depth;
  }
  publish(committed: boolean) {
    if (!committed || this.state !== 'active') return;
    const event = fixtures().Event;
    event.seq = ++this.#sequence;
    if (this.#current && this.#waiting.length === this.#depth) {
      this.#stop('gap');
      return;
    }
    this.#waiting.push(event);
    this.#pump(true);
  }
  complete(stillAuthorized: boolean) {
    this.#current = undefined;
    this.#pump(stillAuthorized);
  }
  #stop(state: 'closed' | 'gap') {
    unwrap(transition('p08', this.state, state));
    this.state = state;
    this.#waiting.length = 0;
  }
  #pump(authorized: boolean) {
    if (this.state !== 'active' || this.#current) return;
    if (!authorized) {
      this.#stop('closed');
      return;
    }
    this.#current = this.#waiting.shift();
    if (this.#current) this.seen.push(this.#current.seq);
  }
}

// One durable-message trace, with the delivery budget captured at admission.
export class MessageProbe {
  readonly #message = fixtures().Message;
  readonly #budget: number;
  readonly #ackMs: number;
  #round = 0;
  #until = 0;
  #consumed = false;
  #ackRound = 0;
  #senderActive = true;
  state: 'pending' | 'inflight' | 'failed' | 'acked' = 'pending';
  effects = 0;
  constructor(settings: Settings = defaultSettings) {
    this.#budget = settings.maxDeliveries;
    this.#ackMs = settings.ackMs;
  }
  #advance(next: typeof this.state) {
    unwrap(transition('p09', this.state, next));
    this.state = next;
  }
  revokeSender() {
    this.#senderActive = false;
  }
  #tick(now: number) {
    if (this.state === 'failed' || this.state === 'acked') return;
    if (!this.#senderActive || now >= this.#message.until) this.#advance('failed');
    else if (this.state === 'inflight' && now >= this.#until)
      this.#advance(this.#round >= this.#budget ? 'failed' : 'pending');
  }
  receive(now: number, authorized = true) {
    if (!authorized) return fail('DENIED');
    this.#tick(now);
    if (this.state !== 'pending') return ok(undefined);
    this.#until = Math.min(now + this.#ackMs, this.#message.until);
    this.#advance('inflight');
    return validate('Delivery', { message: this.#message, number: ++this.#round, ackUntil: this.#until });
  }
  consume(now: number, delivery: Delivery, recipient: Subject) {
    if (!sameSubject(recipient, this.#message.recipient)) return fail('DENIED');
    this.#tick(now);
    if (this.state !== 'inflight' || delivery.number !== this.#round || delivery.ackUntil !== this.#until)
      return fail('STALE');
    const copy = canonicalize(delivery.message);
    if (!copy.ok || !Buffer.from(copy.value).equals(unwrap(canonicalize(this.#message))))
      return fail('CONFLICT');
    if (!this.#consumed) {
      this.effects++;
      this.#consumed = true;
    }
    this.#ackRound = this.#round;
    return validate('Ack', { messageId: this.#message.id, number: this.#round, recipient });
  }
  ack(now: number, ack: Ack) {
    if (!sameSubject(ack.recipient, this.#message.recipient)) return fail('DENIED');
    this.#tick(now);
    if (
      this.#ackRound !== this.#round ||
      !this.#consumed ||
      ack.messageId !== this.#message.id ||
      ack.number !== this.#round
    )
      return fail('STALE');
    if (this.state === 'acked') return ok(undefined);
    if (this.state !== 'inflight') return fail('STALE');
    this.#advance('acked');
    return ok(undefined);
  }
}

export class DiagnosticProbe {
  readonly pending: unknown[] = [];
  dropped = 0;
  emit(value: unknown) {
    const result = validate('Diagnostic', value);
    if (!result.ok || result.value.event !== 'opened' || this.pending.length >= 1024) {
      this.dropped++;
      return;
    }
    this.pending.push(result.value);
  }
  flush(write: (value: unknown) => void) {
    while (this.pending.length) {
      const entry = this.pending.shift();
      try {
        write(entry);
      } catch {
        this.dropped++;
      }
    }
  }
}
