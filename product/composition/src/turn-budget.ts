import { developmentLimits } from '@omnioperator/cp-core';
import type { ProductUsage } from '@omnioperator/pd-contracts';
import { defaults } from '@omnioperator/rt-budget';
import type { ModelBinding } from '@omnioperator/wb-contracts';

// Both the RT10 run and the kernel identity are valid for at most one day.
export const engineeringLeaseMs = 24 * 60 * 60 * 1000;
// Only the explicit intake option separates admission and execution.
// Both deadlines are fixed at configuration time, including for a recheck.
export function developmentWindow(expires: number, duration: unknown, continuing: boolean) {
  if (duration !== 'hourTask') return { admission: expires, expires };
  const end = expires + engineeringLeaseMs - 60 * 60 * 1000;
  if (!Number.isSafeInteger(end)) throw Error('DENIED');
  return { admission: continuing ? end : expires, expires: end, startBefore: expires };
}
export function engineeringExpiry(
  now: number,
  scope: { expires: number; verification?: string; regression?: string },
  inherited?: number,
) {
  // Allow setup and collection around the complete behavior suite.
  const verificationMs =
    scope.regression === 'behavior-v2' || scope.regression === 'behavior-v3'
      ? developmentLimits.testWindowMs + 5 * 60_000
      : 15 * 60_000;
  return Math.min(
    scope.expires,
    now + (scope.verification ? verificationMs : engineeringLeaseMs),
    inherited ?? Infinity,
  );
}
// Cleanup windows never extend either the execution ticket or the project grant.
export const bridgeTimeoutMs = engineeringLeaseMs + 5000;
export const guestTimeoutMs = bridgeTimeoutMs + 10000;
export function bridgeWindow(now: number, project: number, ticket: number) {
  return Math.min(bridgeTimeoutMs, Math.max(0, Math.min(project, ticket) - now) + 5000);
}
// RT uses requestMs for both model calls and pending tool receipts. The
// decision and its tool still share one step, bounded by the assignment.
export const diagnosticWallMs = developmentLimits.bashMs + 10_000;
export const engineeringTimeouts = Object.freeze({ stepMs: defaults.stepMs, requestMs: defaults.requestMs });
// Reservation sizes, never per-task spending limits.
export const auxiliaryTokens = 20480;
export const changeTokens = 262144;

// A reply ceiling is per decision. Keep at least as much input room as
// earlier hosts when an instruction, tool result or correction is large.
export const consultationFloor = 2048;
export function replyLimit(window: number) {
  return Math.min(defaults.output, Math.floor(window / 4));
}
export function engineeringOutputLimit(window = defaults.window) {
  return Math.min(defaults.output, Math.floor(window / 2));
}
// A module reserves its own reply before the developer can receive later
// user directions. Allocation and last-mile fitting must agree on this floor.
export function teamFloor(window: number) {
  return Math.min(8192, engineeringOutputLimit(window));
}
export function engineeringFloor(provider: ModelBinding['provider'], output: number) {
  return Math.min(output, provider === 'go' ? consultationFloor : 8192);
}

export function turnCost(tokens: number, rate: number) {
  return Number((BigInt(tokens) * BigInt(rate) + 999999n) / 1000000n);
}

export function unlimitedBudget(model: Pick<ModelBinding, 'tokens' | 'cost'>) {
  return model.tokens === 0 && model.cost === 0;
}

const remaining = (limit: number, used: number) => (limit === 0 ? Infinity : limit - used);
const fits = (limit: number, used: number) => Number.isSafeInteger(used) && (limit === 0 || used <= limit);

// Product reservations include outstanding and unknown charges. The OWA
// lower bound for completing a plan is a separate constraint.
export function turnBudget(
  model: ModelBinding,
  usage: ProductUsage,
  kind: 'inspect' | 'change' | 'verify',
  consultation = 16384,
  window = changeTokens,
) {
  // A change turn reserves the selected model window. The old fixed
  // 262,144-token reservation made a 600k/800k/1M context appear available in
  // the UI while the first large response was rejected by the product meter.
  // The reservation is still a project hold and can be extended later when a
  // worker needs another model window.
  const initial = availableInput(model, usage, kind === 'change' ? window : changeTokens);
  // The quote already includes the minimum reply. Only uncapped turns
  // expand the initial hold for extra reply space. Do not displace approved
  // history, or reject a capped request that still fits with a shorter reply.
  const extra = unlimitedBudget(model) ? Math.max(0, replyLimit(window) - consultationFloor) : 0;
  const tokens =
    kind === 'verify'
      ? 0
      : kind === 'change'
        ? Math.max(16384, initial)
        : Math.max(16384, consultation, Math.min(window, consultation + extra));
  const cost = turnCost(tokens, model.rate);
  const tokenUse = usage.tokens + usage.unknown + usage.reserved + tokens;
  const costUse = usage.cost + cost;
  return { tokens, cost, fits: fits(model.tokens, tokenUse) && fits(model.cost, costUse) };
}

export function availableInput(model: ModelBinding, usage: ProductUsage, window: number) {
  return Math.max(
    0,
    Math.min(
      window,
      remaining(model.tokens, usage.tokens + usage.reserved + usage.unknown),
      model.cost && model.rate ? Math.floor(((model.cost - usage.cost) * 1000000) / model.rate) : Infinity,
    ),
  );
}

// Already reserved cost is included in usage. Only reserve the difference
// of the rounded totals. Unknown charges are never credited back.
export function extendHold(
  model: ModelBinding,
  usage: ProductUsage,
  held: { tokens: number; cost: number },
  increment: number,
) {
  if (usage.reserved < held.tokens || usage.cost < held.cost) return;
  // Price the replacement as a whole. The final rounded unit of this
  // hold may still cover more tokens, even if no new unit can be bought.
  const others = { ...usage, reserved: usage.reserved - held.tokens, cost: usage.cost - held.cost };
  const tokens = availableInput(model, others, held.tokens + increment);
  if (tokens <= held.tokens) return;
  const cost = turnCost(tokens, model.rate);
  if (
    !fits(model.cost, others.cost + cost) ||
    !fits(model.tokens, others.tokens + others.reserved + others.unknown + tokens)
  )
    return;
  return { tokens, cost };
}
