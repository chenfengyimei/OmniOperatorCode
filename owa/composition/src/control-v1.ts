import { ensure } from '@omnioperator/owa-core';
import { controls } from './control-store.js';
import type { openProject } from './index.js';
export type { Knowledge, Publication } from './control-store.js';
/** The authority is the actual host object, never its string identity or a public connection. */
export function control(host: ReturnType<typeof openProject>) {
  const bound = controls.get(host);
  ensure(bound, 'DENIED');
  return bound;
}
