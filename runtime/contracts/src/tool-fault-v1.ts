import type { FaultCode, ToolIntent } from './generated.js';
import type { Operation } from './ports.js';
import { check, codeOf } from './validation.js';

// Observations accompany the synchronous journal callback, never the RT08
// payload. A thrown exception alone cannot prove that a write had no effect.
type Item = Operation | ToolIntent;
const failures = new WeakMap<Item, FaultCode>();
export function withToolFault<T extends Item>(item: T, error: unknown): T {
  try {
    // Provider and transport libraries often throw ordinary Error instances.
    // Preserve a stable diagnosis instead of collapsing every network failure
    // into UNKNOWN, while keeping the original message private.
    let code = codeOf(error);
    if (code === 'UNKNOWN') {
      // P02 has a wider vocabulary than RT05. Translate only explicit tool
      // codes, without changing the receipt or the provider retry policy.
      const raw =
        typeof error === 'string'
          ? error
          : error && typeof error === 'object'
            ? Object.getOwnPropertyDescriptor(error, 'code')?.value
            : undefined;
      if (raw === 'STALE') code = 'CONFLICT';
      if (raw === 'BLOCKED' || raw === 'ISOLATION') code = 'DENIED';
      if (raw === 'BUSY') code = 'UNAVAILABLE';
    }
    check('FaultCode', code);
    failures.set(item, code);
  } catch {
    failures.set(item, 'UNKNOWN');
  }
  return item;
}
export function toolFaultOf(item: Item) {
  return failures.get(item);
}
