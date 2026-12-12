import * as P from '@omnioperator/protocols';
export type Sink = (record: Readonly<P.Diagnostic>) => void | Promise<void>;
const events = new Set([
  'startup',
  'listener',
  'dispatch',
  'settled',
  'backend',
  'cleanup',
  'recovery',
  'plugin',
  'shutdown',
]);
export class Diagnostics implements P.Diagnostics {
  readonly #sink: Sink;
  readonly #clock: P.Clock;
  readonly #authorize: (admin: P.Admin<'diagnostics'>) => boolean;
  #last = new Map<P.Sample['name'], P.Sample>();
  #queue: P.Diagnostic[] = [];
  #flushing: Promise<void> | undefined;
  #dropped = 0;
  constructor(clock: P.Clock, authorize: (admin: P.Admin<'diagnostics'>) => boolean, sink: Sink = () => {}) {
    this.#clock = clock;
    this.#sink = sink;
    this.#authorize = authorize;
  }
  #drop() {
    this.#dropped = Math.min(Number.MAX_SAFE_INTEGER, this.#dropped + 1);
    this.#last.set('dropped_total', {
      name: 'dropped_total',
      at: this.#clock.sample().wallMs,
      value: this.#dropped,
    });
  }
  emit(record: P.Diagnostic) {
    const parsed = P.validate('Diagnostic', record);
    if (!parsed.ok || !events.has(parsed.value.event) || this.#queue.length >= 1024) {
      this.#drop();
      return;
    }
    this.#queue.push(parsed.value);
    if (!this.#flushing)
      this.#flushing = Promise.resolve().then(async () => {
        while (this.#queue.length) {
          const event = this.#queue.shift();
          if (!event) break;
          try {
            await this.#sink(Object.freeze(event));
          } catch {
            this.#drop();
          }
        }
        this.#flushing = undefined;
      });
  }
  observe(sample: P.Sample) {
    const parsed = P.validate('Sample', sample);
    if (!parsed.ok) {
      this.#drop();
      return;
    }
    this.#last.set(parsed.value.name, parsed.value);
  }
  snapshot(admin: P.Admin<'diagnostics'>) {
    if (!this.#authorize(admin)) return P.fail('DENIED');
    return P.ok([...this.#last.values()].map((x) => ({ ...x })));
  }
  async close() {
    await this.#flushing;
    return P.ok(undefined);
  }
}
