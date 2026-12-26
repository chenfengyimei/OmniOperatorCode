import type { Allocation, Goal } from '@omnioperator/ow-contracts';
import { ensure } from '@omnioperator/owa-core';
import { unique, type WorkSnapshot } from './module-progress.js';
import { assessWork as assessFixed, type WorkScope as FixedScope, type WorkCapacity } from './progress.js';

export interface WorkScope extends FixedScope {
  tools: FixedScope['tools'] & { create?: string };
  createRoots?: string[];
}

// Count creation as an approved capability in the fixed-target estimate.
// It is mandatory when enabled. The stored scope and receipts keep the
// original, distinct tool so a creation can never skip evidence matching.
export function assessWork(scope: WorkScope, availability: WorkCapacity) {
  const { createRoots = [], tools, ...base } = scope;
  const { create, ...fixedTools } = tools;
  ensure(
    unique(createRoots) &&
      (create === undefined
        ? !createRoots.length
        : scope.mode === 'change' &&
          createRoots.length &&
          createRoots.every(
            (root) =>
              root === '.' ||
              (!root.includes('\\') &&
                root.split('/').every((part) => part && part !== '.' && part !== '..')),
          )),
    'SCOPE',
  );
  if (create !== undefined) fixedTools.auxiliary = [...tools.auxiliary, create];
  const result = assessFixed({ ...base, tools: fixedTools }, availability);
  if (create && !availability.capabilities.includes(create)) {
    if (!result.issues.includes('capabilities')) result.issues.push('capabilities');
    return { ...result, fits: false, optional: 0 };
  }
  return result;
}

export interface ModuleAuthority {
  scope(goal: Goal): WorkScope;
  available(goal: Goal): { authorized: boolean; environment: string; requests: number };
  snapshot(allocation: Allocation): WorkSnapshot;
}

// The shared work registry also serves fixed-target consumers. A module
// binding cannot silently discard creation receipts on that older path.
export class ModuleBinding {
  readonly authority: ModuleAuthority;
  constructor(authority: ModuleAuthority) {
    this.authority = authority;
  }
  scope(goal: Goal) {
    return this.authority.scope(goal);
  }
  available(goal: Goal) {
    return this.authority.available(goal);
  }
  snapshot(): never {
    ensure(false, 'DENIED');
  }
}
