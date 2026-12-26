export type * from './generated.js';
export { runtimeVersion } from './generated.js';
export type * from './ports.js';
/** Maximum serialized size of one runtime journal in persistent storage. */
export const journalLimitBytes = 16 * 1024 * 1024;
export {
  RuntimeFault,
  ensure,
  codeOf,
  validate,
  check,
  transition,
  terminal,
  hash,
  screen,
  assertSafe,
} from './validation.js';
