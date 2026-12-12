import {
  type Admin,
  type Binding,
  type Clock,
  type ClockSample,
  type ConfigSnapshot,
  type Configuration,
  type Handle,
  type Identity,
  type Result,
  type Signal,
  type Subject,
  defaultSettings,
  digest,
  fail,
  ok,
  validate,
} from '@omnioperator/protocols';
import { unwrap } from './fixtures.js';

class LocalRef {
  toJSON(): never {
    throw new Error('An in-process reference cannot be serialized');
  }
}
// Only test adapters can create these. The issuing double also checks object identity.
export const localRef = <T extends object>() => Object.freeze(new LocalRef()) as unknown as T;
export const subjectKey = (subject: Subject) => JSON.stringify([subject.spaceId, subject.principalId]);

export class ManualSignal implements Signal {
  #listeners = new Set<() => void>();
  #aborted = false;
  get aborted() {
    return this.#aborted;
  }
  onCancel(listener: () => void) {
    if (this.aborted) listener();
    else this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  abort() {
    if (this.aborted) return;
    this.#aborted = true;
    for (const listener of this.#listeners) listener();
    this.#listeners.clear();
  }
}

export class ManualClock implements Clock {
  #reading: ClockSample = { wallMs: 1000, monoMs: 200, trusted: true };
  #wake = new Set<() => void>();
  sample() {
    return { ...this.#reading };
  }
  advance(wallDelta: number, monoDelta = wallDelta) {
    const { wallMs, monoMs, trusted } = this.#reading;
    const nextWall = wallMs + wallDelta,
      nextMono = monoMs + monoDelta;
    if (
      !Number.isSafeInteger(nextWall) ||
      !Number.isSafeInteger(nextMono) ||
      Math.min(nextWall, nextMono) < 0
    )
      throw new Error('clock overflow');
    this.#reading = {
      wallMs: nextWall,
      monoMs: nextMono,
      trusted: trusted && wallDelta >= 0 && monoDelta >= 0,
    };
    for (const wake of this.#wake) wake();
  }
  async waitUntil(monoMs: number, signal: Signal): Promise<Result<void>> {
    return new Promise((resolve) => {
      let detach: () => void = () => {};
      const wake = () => {
        const reading = this.sample();
        if (!signal.aborted && reading.trusted && reading.monoMs < monoMs) return;
        this.#wake.delete(wake);
        detach();
        resolve(signal.aborted ? fail('CANCELLED') : reading.trusted ? ok(undefined) : fail('BLOCKED'));
      };
      this.#wake.add(wake);
      detach = signal.onCancel(wake);
      wake();
    });
  }
}

export class TestIdentity implements Identity {
  readonly admin = localRef<Admin<'identity'>>();
  readonly clock: Clock;
  #handles = new WeakMap<Handle, Binding>();
  #epochs = new Map<string, number>();
  #bootId = 'boot';
  constructor(clock: Clock) {
    this.clock = clock;
  }
  restart(bootId: string) {
    this.#bootId = bootId;
    this.#handles = new WeakMap();
  }
  async bind(admin: Admin<'identity'>, subject: Subject, expiresAt: number) {
    if (admin !== this.admin) return fail('DENIED');
    const sample = this.clock.sample();
    if (!sample.trusted) return fail('BLOCKED');
    const key = subjectKey(subject);
    const epoch = this.#epochs.get(key) ?? 1;
    const binding = validate('Binding', { subject, bootId: this.#bootId, epoch, expiresAt });
    if (!binding.ok || expiresAt <= sample.wallMs || expiresAt - sample.wallMs > 86400000)
      return fail('INVALID');
    this.#epochs.set(key, epoch);
    const handle = localRef<Handle>();
    this.#handles.set(handle, binding.value);
    return ok(handle);
  }
  async invalidate(admin: Admin<'identity'>, subject: Subject, expectedEpoch: number) {
    if (admin !== this.admin) return fail('DENIED');
    const key = subjectKey(subject);
    if (this.#epochs.get(key) !== expectedEpoch) return fail('STALE');
    if (expectedEpoch === Number.MAX_SAFE_INTEGER) return fail('LIMIT');
    this.#epochs.set(key, expectedEpoch + 1);
    return ok(expectedEpoch + 1);
  }
  resolve(handle: Handle) {
    const row = this.#handles.get(handle);
    const sample = this.clock.sample();
    if (
      !row ||
      row.bootId !== this.#bootId ||
      row.expiresAt <= sample.wallMs ||
      this.#epochs.get(subjectKey(row.subject)) !== row.epoch
    )
      return fail('DENIED');
    if (!sample.trusted) return fail('BLOCKED');
    return ok(structuredClone(row));
  }
}

export const testConfiguration: Configuration = {
  resolveConfig(host = {}, instance = {}, previous?: ConfigSnapshot) {
    const origins = Object.fromEntries(Object.keys(defaultSettings).map((key) => [key, 'default']));
    const values = { ...defaultSettings };
    for (const [source, layer] of [
      ['host', host],
      ['instance', instance],
    ] as const) {
      const checked = validate('JsonObject', layer);
      if (!checked.ok) return fail('INVALID');
      for (const [key, value] of Object.entries(checked.value)) {
        if (!Object.hasOwn(values, key)) return fail('INVALID');
        const field = key as keyof typeof values;
        if (typeof value !== 'number') return fail('INVALID');
        values[field] = value;
        origins[key] = source;
      }
      if (!validate('Settings', values).ok) return fail('INVALID');
    }
    const hash = unwrap(digest('config.v1', values));
    const revision = previous ? previous.revision + Number(previous.digest !== hash) : 1;
    if (!Number.isSafeInteger(revision)) return fail('LIMIT');
    return validate('ConfigSnapshot', { origins, values, revision, digest: hash });
  },
};
