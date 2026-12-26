import type { Options } from './index.js';
import { ModuleBinding, type ModuleAuthority } from './module-binding.js';
import { withWorkScope as bindWork } from './work-v1.js';

export { workResult } from './work-v1.js';
export { assessWork, type WorkScope, type ModuleAuthority } from './module-binding.js';
export type { WorkCapacity } from './progress.js';
export {
  workProgress,
  type WorkSnapshot,
  type WorkAction,
} from './module-progress.js';

export function withWorkScope(options: Options, authority: ModuleAuthority): Options {
  return bindWork(options, new ModuleBinding(authority));
}
