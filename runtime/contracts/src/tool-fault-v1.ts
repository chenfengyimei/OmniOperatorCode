import type { FaultCode, ToolIntent } from './generated.js';
import type { Operation } from './ports.js';
import { check } from './validation.js';

// Observations accompany the synchronous journal callback, never the RT08
// payload. A thrown exception alone cannot prove that a write had no effect.
type Item = Operation | ToolIntent;
const failures = new WeakMap<Item, FaultCode>();
export function withToolFault<T extends Item>(item: T, error: unknown): T {
  try {
    const field = (name: string) => Object.getOwnPropertyDescriptor(error, name)?.value;
    const code =
      typeof error === 'string' ? error : (field('code') ?? (error instanceof Error && field('message')));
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
