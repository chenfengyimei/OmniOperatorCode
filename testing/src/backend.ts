import { Ajv2020 } from 'ajv/dist/2020.js';
import {
  type Backend,
  type Dispatch,
  type Environment,
  type Outcome,
  type Permit,
  type PluginFactory,
  type Result,
  type Signal,
  type StopProof,
  digest,
  fail,
  ok,
  validate,
} from '@omnioperator/protocols';
import { fixtures, unwrap } from './fixtures.js';
import { localRef } from './controls.js';

const ajv = new Ajv2020({ strict: true, ownProperties: true });
const input = {
  type: 'object',
  required: ['label', 'delta'],
  additionalProperties: false,
  properties: { label: { const: 'ok' }, delta: { enum: [1, 2] } },
};
const output = {
  type: 'object',
  required: ['count'],
  additionalProperties: false,
  properties: { count: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } },
};
const validInput = ajv.compile<{ label: 'ok'; delta: 1 | 2 }>(input);
const validOutput = ajv.compile(output);

export class CounterCapability {
  get validator() {
    return {
      input: this.declaration.input,
      output: this.declaration.output,
      accepts: (value: unknown) => validInput(value),
      returns: (value: unknown) => validOutput(value),
    };
  }
  readonly declaration = {
    ...fixtures().Declaration,
    input: unwrap(digest('test.schema', input)),
    output: unwrap(digest('test.schema', output)),
  };
  count = 0;
  apply(args: unknown): Result<{ count: number }> {
    if (!validate('JsonObject', args).ok || !validInput(args)) return fail('INVALID');
    const result = { count: this.count + args.delta };
    if (!validOutput(result)) return fail('LIMIT');
    this.count = result.count;
    return ok(result);
  }
}

type Run = { dispatch: Dispatch; entered: boolean; cancelled: boolean; destroyed: boolean; running: boolean };
export class TestBackend implements Backend {
  readonly counter = new CounterCapability();
  readonly calls = { create: 0, execute: 0, cancel: 0, destroy: 0, inspect: 0 };
  readonly observation = fixtures().Probe;
  readonly #permits = new WeakMap<Permit, string>();
  readonly #runs = new WeakMap<Environment, Run>();
  readonly #known = new Map<string, Run>();
  gate: Promise<void> | undefined;
  fault: 'none' | 'before-effect' | 'after-effect' | 'contradiction' = 'none';
  holdStop = false;
  // The testing driver simulates a committed B. Only this exact dispatch may use the reference.
  issue(dispatch: Dispatch): Permit {
    const token = localRef<Permit>();
    this.#permits.set(token, unwrap(digest('test.dispatch', dispatch)));
    return token;
  }
  async probe() {
    return ok({ ...this.observation });
  }
  async create(dispatch: Dispatch, permit: Permit) {
    const ticket = this.#permits.get(permit);
    this.#permits.delete(permit);
    const copy = validate('Dispatch', dispatch);
    if (!copy.ok) return copy;
    if (!ticket || ticket !== unwrap(digest('test.dispatch', copy.value))) return fail('DENIED');
    if (this.observation.kind !== 'mock') return fail('ISOLATION');
    if (!this.observation.available) return fail('UNAVAILABLE');
    if (this.#known.has(copy.value.operationId)) return fail('CONFLICT');
    const env = localRef<Environment>();
    const run = { dispatch: copy.value, entered: false, cancelled: false, destroyed: false, running: false };
    this.#runs.set(env, run);
    this.#known.set(copy.value.operationId, run);
    this.calls.create++;
    return ok(env);
  }
  async execute(env: Environment, signal: Signal): Promise<Result<Outcome>> {
    const run = this.#runs.get(env);
    if (!run) return fail('DENIED');
    if (run.entered || run.destroyed) return fail('CONFLICT');
    run.entered = true;
    run.running = true;
    this.calls.execute++;
    const {
      operationId,
      lease: { bootId, fence },
      args,
    } = run.dispatch;
    const identity = { operationId, bootId, fence };
    const detach = signal.onCancel(() => {
      void this.cancel(env);
    });
    try {
      if (this.gate) await this.gate;
      if (run.cancelled || this.fault === 'before-effect')
        return ok({
          ...identity,
          status: 'error',
          effect: 'none',
          code: run.cancelled ? 'CANCELLED' : 'UNAVAILABLE',
        });
      const result = this.counter.apply(args);
      if (!result.ok) return ok({ ...identity, status: 'error', effect: 'none', code: result.error.code });
      if (this.fault === 'after-effect') return fail('UNKNOWN');
      return ok({
        ...identity,
        status: 'ok',
        effect: 'applied',
        result: result.value,
        fence: this.fault === 'contradiction' ? fence + 1 : fence,
      });
    } finally {
      detach();
      run.running = false;
    }
  }
  async cancel(env: Environment) {
    const run = this.#runs.get(env);
    if (!run) return fail('DENIED');
    if (!run.cancelled && !run.destroyed) {
      run.cancelled = true;
      this.calls.cancel++;
    }
    return ok(undefined);
  }
  #proof(run: Run): StopProof {
    const {
      operationId,
      lease: { bootId, fence },
    } = run.dispatch;
    return {
      backendId: this.observation.backendId,
      operationId,
      bootId,
      fence,
      stopped: run.destroyed && !run.running && !this.holdStop,
    };
  }
  async destroy(env: Environment) {
    const run = this.#runs.get(env);
    if (!run) return fail('DENIED');
    if (!run.destroyed) {
      if (run.running) await this.cancel(env);
      this.calls.destroy++;
      run.destroyed = true;
    }
    return ok(this.#proof(run));
  }
  async inspect(operationId: string) {
    this.calls.inspect++;
    const run = this.#known.get(operationId);
    return ok(run ? this.#proof(run) : undefined);
  }
}

// Explicitly injected trusted test code. No filesystem or module loader.
export function counterPlugin(counter: CounterCapability) {
  const manifest = { ...fixtures().Manifest, capabilities: [counter.declaration] };
  const calls = { factory: 0, cleanup: 0 };
  const factory: PluginFactory = async (scope) => {
    calls.factory++;
    const owned = scope.own('test.counter', async () => {
      calls.cleanup++;
      return ok(undefined);
    });
    return owned.ok ? scope.declare(counter.declaration) : owned;
  };
  return { manifest, calls, factory };
}
