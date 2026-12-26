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
    const code = codeOf(error);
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
