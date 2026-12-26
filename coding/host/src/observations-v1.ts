import { must } from '@omnioperator/cp-core';
import { observations } from './staging.js';
import type { createCodingHost } from './index.js';

/** Join using the original binding. Never infer file names from a prompt or tool order. */
export function observedActions(host: ReturnType<typeof createCodingHost>) {
  const targets = observations.get(host);
  must(targets, 'DENIED');
  return host.facts().map(({ key, operationId, digest, test }) => {
    const fact = targets.get(key);
    must(fact, 'UNKNOWN');
    const { target, kind, covers } = fact;
    const identity = { key, operationId, digest };
    if (kind !== 'test') return { ...identity, kind, target };
    must(test, 'UNKNOWN');
    return {
      ...identity,
      kind,
      check: target,
      ...(covers && { covers: [...covers] }),
      candidate: test.candidate,
      passed: test.status === 'passed' && test.exit === 0,
    };
  });
}
