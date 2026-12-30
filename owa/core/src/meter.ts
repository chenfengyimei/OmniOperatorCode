import { validate } from '@omnioperator/ow-contracts/record-v1';
import type { Budget, Goal } from '@omnioperator/ow-contracts';
import { ensure } from './graph.js';
import type { Unit } from './registry.js';

export interface Meter {
  id: string;
  goalId: string;
  cap: Budget;
  used?: Budget;
  unknown?: boolean;
}
export const dimensions = ['tokens', 'tools', 'costMicros', 'steps'] as const;
export function ledger(db: Unit, budget: Budget) {
  validate('ow24', budget);
  function usage(goalId?: string) {
    const total = { tokens: 0, costMicros: 0, tools: 0, steps: 0 };
    for (const m of db.list<Meter>('meter'))
      if (!goalId || m.goalId === goalId)
        for (const k of dimensions)
          total[k] += m.used && !m.unknown ? m.used[k] : Math.max(m.cap[k], m.used?.[k] ?? 0);
    return total;
  }
  function permits(cap: Budget, g?: Goal) {
    const total = usage(),
      goalUse = g && usage(g.id);
    return dimensions.every(
      (k) => total[k] + cap[k] <= budget[k] && (!g || !goalUse || goalUse[k] + cap[k] <= g.budget[k]),
    );
  }
  function hold(id: string, cap: Budget, g?: Goal) {
    ensure(!db.get('meter', id) && permits(cap, g), 'BUDGET');
    db.put('meter', id, { id, goalId: g?.id ?? 'main', cap: validate('ow24', cap) });
  }
  function settle(id: string, used: Budget, unknown: boolean) {
    const m = db.need<Meter>('meter', id);
    ensure(!m.used && dimensions.every((k) => Number.isSafeInteger(used[k]) && used[k] >= 0), 'METER');
    // Never clamp the bill to its reservation. A terminal overrun has
    // known effects and must be accounted for exactly once, even on failure.
    db.put('meter', id, { ...m, used, unknown });
    return dimensions.every((k) => used[k] <= m.cap[k]);
  }
  return { usage, permits, hold, settle };
}
