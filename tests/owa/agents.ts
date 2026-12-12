import { gateway } from '@omnioperator/rt-gateway';
import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { limits, owner, definition, price, answer, mock } from '../runtime/fixtures.js';
import { proposal } from './common.js';
export const cap = { tokens: 5000, costMicros: 1000, steps: 3, tools: 0 };
export const profiles = ['a', 'b', 'c'].map((id) => ({
  id,
  role: 'general',
  model: 'fixture',
  workspace: 'ws' + id,
  capabilities: [] as string[],
  concurrency: 1,
  window: 8192,
  cost: 1,
  canPropose: true,
}));
export const output = { summary: 'verified sample', artifacts: [], requests: [], remaining: [], risks: [] };
export function agents(
  respond = (p: string) =>
    p === 'main' ? JSON.stringify([proposal('a'), proposal('b')]) : JSON.stringify(output),
  directory?: string,
) {
  return runtimeAdapter({ ...(directory ? { directory } : { memory: true }), maxWorkers: 4 }, (id, p) => ({
    id,
    identity: owner,
    config: { definition, price, limits },
    bindings: [],
    gateway: gateway(
      mock(() => answer(respond(p))),
      { binding: p, allow: () => true },
    ),
  }));
}
