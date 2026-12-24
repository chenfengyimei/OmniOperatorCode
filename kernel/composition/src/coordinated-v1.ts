import * as P from '@omnioperator/protocols';
import {
  createResourceCoordinator,
  type ResourceCoordinator,
  type ResourceLease,
} from '@omnioperator/storage';
import { createKernel, type Kernel, type Options } from './index.js';
import { select, selectCoordination, type CoordinationInput, type CoordinationPort } from './profile.js';
import { capture, type ExecutionPlan } from '@omnioperator/execution';
import type { IsolatedOptions } from './isolated.js';

export type { ResourceCoordinator, ResourceLease } from '@omnioperator/storage';

/** A trusted binding between one logical target and one physical target identity. */
export type PhysicalTarget = {
  readonly spaceId: P.Id;
  readonly targetId: P.Id;
  readonly identity: P.Digest;
  readonly revision: P.Pos;
};

export interface CoordinatedHost {
  readonly kernel: Kernel;
  readonly target: PhysicalTarget;
  readonly coordinator: ResourceCoordinator;
}

function checkedTarget(target: PhysicalTarget): P.Result<PhysicalTarget> {
  const checked = P.validate('JsonObject', target);
  if (!checked.ok) return checked;
  if (
    !P.validate('Id', target.spaceId).ok ||
    !P.validate('Id', target.targetId).ok ||
    !P.validate('Digest', target.identity).ok ||
    !P.validate('Pos', target.revision).ok
  )
    return P.fail('INVALID');
  return P.ok(Object.freeze({ ...target }));
}

function withoutUntil(input: CoordinationInput) {
  return {
    key: input.key,
    operationId: input.operationId,
    bootId: input.bootId,
    fence: input.fence,
  };
}

function port(target: PhysicalTarget, coordinator: ResourceCoordinator): P.Result<CoordinationPort> {
  const key = P.digest('k12.physical-target.v1', {
    identity: target.identity,
    revision: target.revision,
  });
  if (!key.ok) return key;
  const resourceKey = key.value;
  return P.ok(
    Object.freeze({
      durable: coordinator.durable,
      key(space: string, id: string) {
        return space === target.spaceId && id === target.targetId ? resourceKey : undefined;
      },
      claim(input: CoordinationInput & { readonly until: P.Time }) {
        if (input.key !== resourceKey) return P.fail('DENIED');
        const lease: ResourceLease = {
          key: input.key,
          operationId: input.operationId,
          bootId: input.bootId,
          fence: input.fence,
          until: input.until,
        };
        return coordinator.claim(lease);
      },
      release(input: CoordinationInput) {
        if (input.key !== resourceKey) return P.fail('DENIED');
        return coordinator.release(withoutUntil(input));
      },
      inspect(input: CoordinationInput) {
        if (input.key !== resourceKey) return P.fail('DENIED');
        return coordinator.inspect(withoutUntil(input));
      },
      current() {
        return coordinator.current(resourceKey);
      },
      next() {
        return coordinator.next(resourceKey);
      },
      watch(listener: () => void) {
        return coordinator.watch?.(listener) ?? (() => {});
      },
    }),
  );
}

/**
 * Trusted K16 entry for a physical target. It keeps the V1 createKernel surface
 * unchanged while requiring a durable coordinator before admitting writes.
 */
export function createCoordinatedKernel(
  input: Options,
  target: PhysicalTarget,
  coordinator: ResourceCoordinator,
): P.Result<CoordinatedHost> {
  try {
    const checked = checkedTarget(target);
    if (!checked.ok) return checked;
    if (coordinator?.durable !== true) return P.fail('DENIED');
    const binding = port(checked.value, coordinator);
    if (!binding.ok) return binding;
    selectCoordination(input, binding.value);
    const kernel = createKernel(input);
    return P.ok(
      Object.freeze({
        kernel,
        target: checked.value,
        coordinator,
      }),
    );
  } catch {
    return P.fail('INVALID');
  }
}

/** Open the durable coordinator from the trusted host's private directory. */
export function openResourceCoordinator(directory: string): P.Result<ResourceCoordinator> {
  return createResourceCoordinator(directory);
}

/** Derive the physical identity from the already captured trusted execution plan. */
export function createCoordinatedIsolatedKernel(
  input: IsolatedOptions,
  source: ExecutionPlan,
  coordinator: ResourceCoordinator,
): P.Result<CoordinatedHost> {
  try {
    const plan = capture(source);
    if (!plan.ok) return plan;
    const p = plan.value;
    const target = checkedTarget({
      spaceId: p.source.options.spaceId,
      targetId: p.source.options.targetId,
      identity: p.policy.workspace.identity,
      revision: p.policy.workspace.revision,
    });
    if (!target.ok) return target;
    if (p.policy.workspace.targetId !== target.value.targetId) return P.fail('STALE');
    const binding = port(target.value, coordinator);
    if (!binding.ok) return binding;
    if (coordinator?.durable !== true) return P.fail('DENIED');
    selectCoordination(input, binding.value);
    select(input, { plan: p, ready() {} });
    const kernel = createKernel(input);
    return P.ok(Object.freeze({ kernel, target: target.value, coordinator }));
  } catch {
    return P.fail('INVALID');
  }
}
