import { ensure } from '@omnioperator/owa-core';
import type { Options, openProject } from './index.js';
import { results, workSources, type WorkAuthority } from './work-store.js';
export type { WorkAuthority } from './work-store.js';
export {
  assessWork,
  workProgress,
  type WorkScope,
  type WorkCapacity,
  type WorkSnapshot,
  type WorkAction,
} from './progress.js';

/** Bind to the sole runtime owned by the project before any recovery can occur. */
export function withWorkScope(options: Options, authority: WorkAuthority): Options {
  ensure(!workSources.has(options.runtime), 'CONFLICT');
  const bound = Object.freeze({ ...options });
  workSources.set(bound.runtime, authority);
  return bound;
}

export function workResult(host: ReturnType<typeof openProject>, goalId: string) {
  const read = results.get(host);
  ensure(read, 'DENIED');
  return read(goalId);
}
