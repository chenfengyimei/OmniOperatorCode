import type { RunRecord } from '@omnioperator/rt-contracts';

export const readers = new WeakMap<
  object,
  (id: string) => { run: RunRecord; storage: 'memory' | 'persistent' }
>();
