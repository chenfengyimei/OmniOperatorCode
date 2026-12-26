import type { ProductUsage } from '@omnioperator/pd-contracts';
import type { ModelBinding } from '@omnioperator/wb-contracts';

// Up to eight private single-step requests fit inside the existing
// engineering hold, leaving room for planning, integration and reporting.
export const auxiliaryTokens = 20480;
export const changeTokens = 262144;

// Product reservations include outstanding and unknown charges. The OWA
// lower bound for completing a plan is a separate constraint.
export function turnBudget(
  model: ModelBinding,
  usage: ProductUsage,
  kind: 'inspect' | 'change' | 'verify',
  consultation = 16384,
) {
  const tokens = kind === 'verify' ? 0 : kind === 'change' ? changeTokens : Math.max(16384, consultation);
  const cost = Math.ceil((tokens * model.rate) / 1000000) + (kind === 'change' ? 64 : 0);
  const fits =
    usage.tokens + usage.unknown + usage.reserved + tokens <= model.tokens && usage.cost + cost <= model.cost;
  return { tokens, cost, fits };
}

export function availableInput(model: ModelBinding, usage: ProductUsage, window: number) {
  return Math.max(
    0,
    Math.min(
      window,
      model.tokens - usage.tokens - usage.reserved - usage.unknown,
      model.rate > 0 ? Math.floor(((model.cost - usage.cost) * 1000000) / model.rate) : model.tokens,
    ),
  );
}
