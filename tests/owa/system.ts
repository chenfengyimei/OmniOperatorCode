import { expect } from 'vitest';
import type { Options } from '@omnioperator/owa-composition';
import { budget, project } from './common.js';
import { agents, cap, profiles } from './agents.js';
export function options(patch: Partial<Options> = {}): Options {
  return {
    ...project,
    runtime: patch.runtime ?? agents(),
    profiles,
    budget,
    perRun: cap,
    authorize: () => true,
    validator: {
      id: 'sample',
      version: '1.0.0',
      author: 'reviewer',
      environment: 'synthetic',
      verify: ({ task, output }) => ({
        content: JSON.stringify({ task: task.id, summary: output.summary }),
        valid: task.criteria === 'ok' && output.summary === 'verified sample',
        visibility: ['a', 'b'],
        ttl: 60000,
      }),
    },
    ...patch,
  };
}
export async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(check()).toBe(true);
}
