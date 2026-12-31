import {
  check,
  validate,
  ensure,
  assertSafe,
  hash,
  type AgentInstance,
  type Identity,
} from '@omnioperator/rt-contracts';
import { requiredSteps, type ExecutionConfig } from '@omnioperator/rt-contracts/tool-policy-v1';

export function configure(config: ExecutionConfig) {
  const definition = validate('rt02', config.definition);
  assertSafe(definition.system);
  const limits = validate('rt10', config.limits);
  check('Price', config.price);
  ensure(config.price.cached <= config.price.input);
  const floor = config.outputFloor;
  if (floor !== undefined)
    ensure(Number.isSafeInteger(floor) && floor > 0 && floor <= limits.output, 'INVALID');
  const base = {
    definition,
    limits,
    price: structuredClone(config.price),
    ...(floor !== undefined && { outputFloor: floor }),
    ...(config.continueOnLimit ? { continueOnLimit: true } : {}),
  };
  ensure(!config.requireFinalTool || config.requireToolUse === true, 'DENIED');
  if (!config.requireToolUse) return base;
  // The managed worker is configured again after its assignment narrows
  // capabilities. Keep the policy in the binding and check both scopes.
  const requiredTools = requiredSteps(config, definition.tools);
  return {
    ...base,
    requireToolUse: true,
    requiredTools,
    ...(config.requireFinalTool ? { requireFinalTool: true } : {}),
  };
}
export interface Instance {
  readonly binding: string;
  readonly config: ExecutionConfig;
  readonly owner: Identity;
  view(): AgentInstance;
  active(): void;
  stop(): Promise<void>;
  dispose(): Promise<void>;
}
export interface Hooks {
  start?(): Promise<void>;
  stop?(): Promise<void>;
}
export class Instances {
  readonly #slots = new Map<string, { binding: string; ready: Promise<Instance> }>();
  #closed = false;
  #closing?: Promise<void>;
  create(
    id: string,
    identity: Identity,
    input: ExecutionConfig,
    resources: string,
    hooks: Hooks = {},
  ): Promise<Instance> {
    ensure(!this.#closed, 'CLOSED');
    const registry = this;
    check('Id', id);
    const owner = validate('rt01', identity),
      config = configure(input);
    const binding = hash([id, owner, config, resources]);
    const slot = this.#slots.get(id);
    if (slot) {
      ensure(binding === slot.binding, 'CONFLICT');
      return slot.ready;
    }
    const ready = Promise.resolve().then(async () => {
      const state: AgentInstance = {
        id,
        definitionId: config.definition.id,
        revision: config.definition.revision,
        state: 'starting',
      };
      let stopping: Promise<void> | undefined;
      const stop = () =>
        (stopping ??= Promise.resolve().then(async () => {
          state.state = 'stopping';
          try {
            await hooks.stop?.();
          } finally {
            state.state = 'stopped';
          }
        }));
      const instance: Instance = {
        binding,
        get config() {
          return structuredClone(config);
        },
        get owner() {
          return { ...owner };
        },
        view: () => ({ ...state }),
        active: () => ensure(state.state === 'active' && !stopping && !this.#closed, 'CLOSED'),
        stop,
        async dispose() {
          await stop();
          state.state = 'disposed';
          const slot = registry.#slots.get(id);
          if (slot?.ready === ready) registry.#slots.delete(id);
        },
      };
      try {
        await hooks.start?.();
        ensure(!this.#closed, 'CLOSED');
        state.state = 'active';
        return Object.freeze(instance);
      } catch (error) {
        await stop();
        this.#slots.delete(id);
        throw error;
      }
    });
    this.#slots.set(id, { binding, ready });
    return ready;
  }
  close() {
    this.#closed = true;
    this.#closing ??= Promise.allSettled(
      [...this.#slots.values()].map(async (slot) => {
        const instance = await slot.ready.catch(() => undefined);
        await instance?.dispose();
      }),
    ).then((results) => {
      this.#slots.clear();
      ensure(
        results.every((r) => r.status === 'fulfilled'),
        'UNKNOWN',
      );
    });
    return this.#closing;
  }
}
