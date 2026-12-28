import { assertSafe, ensure, hash, type ModelRequest, validate } from '@omnioperator/rt-contracts';
import { MeteredCallLimit } from '@omnioperator/rt-contracts/call-limit-v1';
import type { Gateway } from './index.js';

// Only a complete, usage-bearing rejection from the assembler is eligible.
// Do not expose its class, raw arguments, or a way to construct a tool call.
export function rejectedCallSize(error: unknown) {
  if (error instanceof MeteredCallLimit)
    return { tool: error.tool, length: error.length, usage: { ...error.usage } };
  return undefined;
}

// Only the exact gateway object can resolve the full, approved objective.
// The host owns any outer planner envelope. RT14 stores the short reference.
type Envelope = (raw: string, reference: string, text: string) => string;
const originals = new WeakMap<Gateway, (objective: string) => string>();
export function bindObjective(text: string, mode: 'auto' | 'reference' = 'auto') {
  assertSafe(text);
  // The goal and the planner's escaped copy cross P01 before RT14. The
  // short form must fit by UTF-8 bytes as well as by character count.
  const bytes = new TextEncoder().encode(JSON.stringify(text)).byteLength;
  const reference = mode === 'auto' && bytes <= 6144 ? text : '[approved:' + hash(text) + ']';
  return {
    reference,
    bind<T extends Gateway>(gate: T, expand?: Envelope): T {
      if (reference !== text) {
        ensure(!originals.has(gate), 'CONFLICT');
        originals.set(gate, (raw) => {
          if (raw === reference) return text;
          ensure(expand, 'DENIED');
          const expanded = expand(raw, reference, text);
          assertSafe(expanded);
          return expanded;
        });
      }
      return gate;
    },
  };
}
export function assignedObjective(gate: Gateway, objective: string) {
  return originals.get(gate)?.(objective) ?? objective;
}

// Host-added history, tool instructions and corrections follow the same
// message bounds and redaction checks as the original gateway request.
export function checkTurnMessages(request: ModelRequest) {
  const { messages } = request;
  ensure(messages.length <= 1024, 'LIMIT');
  for (const { content } of messages) {
    ensure(content.isWellFormed() && Array.from(content).length <= 65536, 'LIMIT');
    assertSafe(content);
  }
  // Validate before the host consumes steering or marks the provider contacted.
  validate('rt06', request);
}
