import { assemble } from '@omnioperator/rt-model';
import {
  ensure,
  RuntimeFault,
  codeOf,
  validate,
  assertSafe,
  type Decision,
  type ModelRequest,
  type ModelSource,
} from '@omnioperator/rt-contracts';
export type { ModelSource } from '@omnioperator/rt-contracts';
export interface Gateway {
  readonly model: string;
  readonly binding: string;
  decide(request: ModelRequest, signal: AbortSignal, delta?: (text: string) => void): Promise<Decision>;
}
export interface Egress {
  binding: string;
  allow(request: Readonly<ModelRequest>): boolean;
  concurrent?: number;
}
/** A shared FIFO gate. Aborted waiters never hold capacity. */
export function gateway(source: ModelSource, policy: Egress): Gateway {
  const max = policy.concurrent ?? 4;
  ensure(Number.isSafeInteger(max) && max >= 1 && max <= 64 && policy.binding.length > 0);
  const model = source.model,
    binding = policy.binding,
    allow = policy.allow;
  let count = 0;
  const waiters = new Set<() => void>();
  const release = () => {
    count--;
    waiters.values().next().value?.();
  };
  const take = (signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const abort = () => {
        waiters.delete(start);
        reject(new RuntimeFault('ABORTED'));
      };
      const start = () => {
        signal.removeEventListener('abort', abort);
        waiters.delete(start);
        count++;
        resolve();
      };
      if (signal.aborted) abort();
      else if (count < max) start();
      else {
        ensure(waiters.size < 256, 'LIMIT');
        waiters.add(start);
        signal.addEventListener('abort', abort, { once: true });
      }
    });
  return Object.freeze({
    model,
    binding,
    async decide(raw: ModelRequest, signal: AbortSignal, delta?: (text: string) => void) {
      const request = validate('rt06', raw);
      ensure(request.model === model && source.model === model, 'DENIED');
      for (const [i, m] of request.messages.entries()) {
        validate('rt04', m);
        ensure(!i || m.role !== 'system', 'DENIED');
        assertSafe(m.content);
        for (const c of m.calls ?? []) assertSafe(c.arguments);
      }
      for (const t of request.tools) {
        assertSafe(t.name);
        assertSafe(t.parameters);
        assertSafe(t.description);
      }
      await take(signal);
      try {
        ensure(!signal.aborted, 'ABORTED');
        ensure(allow(structuredClone(request)) === true, 'DENIED');
        let abort = () => {};
        const interrupted = new Promise<never>((_, reject) => {
          abort = () => reject(new RuntimeFault('ABORTED'));
          signal.addEventListener('abort', abort, { once: true });
        });
        try {
          return await Promise.race([interrupted, assemble(source, request, signal, delta)]);
        } finally {
          signal.removeEventListener('abort', abort);
        }
      } catch (e) {
        if (signal.aborted) throw new RuntimeFault('ABORTED');
        if (e instanceof RuntimeFault) throw e;
        const cause = codeOf(e);
        throw new RuntimeFault(cause === 'TIMEOUT' || cause === 'UNAVAILABLE' ? cause : 'INTERRUPTED');
      } finally {
        release();
      }
    },
  });
}
