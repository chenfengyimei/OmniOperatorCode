import type { ProductUsage } from '@omnioperator/pd-contracts';
import type { ModelBinding } from '@omnioperator/wb-contracts';

// Product reservations include outstanding and unknown charges. The OWA
// lower bound for completing a plan is a separate constraint.
export function turnBudget(model: ModelBinding, usage: ProductUsage, kind: 'inspect' | 'change' | 'verify') {
  const tokens = kind === 'verify' ? 0 : kind === 'change' ? 262144 : 16384;
  const cost = Math.ceil((tokens * model.rate) / 1000000) + (kind === 'change' ? 64 : 0);
  const fits =
    usage.tokens + usage.unknown + usage.reserved + tokens <= model.tokens && usage.cost + cost <= model.cost;
  return { tokens, cost, fits };
}
