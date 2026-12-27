import { fail, type Reply } from '@omnioperator/protocols';
import type { Guard } from './development-v1.js';

type Prepare = (binding: string) => Reply<void>;
const pending = new WeakMap<Guard, (prepare: Prepare) => void>();

// A fresh guard per assembly keeps otherwise identical hosts independent.
// Only the matching execution instance may attach a refresh, exactly once.
export function qualification(allowed: Guard) {
  const guard: Guard = (intent) => allowed(intent);
  let refresh: Prepare | undefined;
  pending.set(guard, (prepare) => {
    refresh = prepare;
  });
  return {
    guard,
    async prepareQualification(binding: string): Reply<void> {
      return refresh ? refresh(binding) : fail('CLOSED');
    },
  };
}

export function connectQualification(guard: Guard, prepare: Prepare) {
  const attach = pending.get(guard);
  pending.delete(guard);
  attach?.(prepare);
}
