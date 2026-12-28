import type { Id } from './generated.js';
import { recordText, recordHash } from './json.js';
import { boundary } from './result.js';
export { recordBytes } from './json.js';

export const validRecord = (value: unknown) => boundary(() => recordText(value)).ok;
export const recordDigest = (domain: Id, value: unknown) => boundary(() => recordHash(domain, value));
