import type { Options } from '@omnioperator/owa-composition';
import { defaults } from '@omnioperator/rt-budget';
import type { ModelBinding } from '@omnioperator/wb-contracts';
import { workerPrompt } from './harness-prompts.js';
import { promptBytes } from './model-context.js';
import { changeTokens, engineeringLeaseMs, engineeringTimeouts } from './turn-budget.js';
import { engineeringOutputLimit } from './worker-model.js';

export const developerCriteria = 'Verified unit suite on the final candidate.';
type Model = Pick<ModelBinding, 'provider' | 'rate'> & Partial<Pick<ModelBinding, 'tokens'>>;

// OW24 reserves the mandatory effort calculated by OWA. RT10 keeps each
// individual window within its frozen limits. Only the bound developer can
// advance that window, after validating settled receipts.
const executionSlots = 512;
// A replacement, an independent reviewer, Main and the developer can each
// hold one complete OW24 allocation. The product meter alone reserves spend.
export const maxEngineeringSlots = 4;
export function engineeringLimits(
  model: Model,
  window = defaults.window,
  need?: { steps: number; tools: number; requests: number },
) {
  // RT10 renews step windows, but the RT ledger and OW24 allocation keep
  // cumulative usage for the entire assignment. Size the uncapped envelope
  // for a full context every millisecond of the existing lease. This is an
  // integer accounting range only, never a reservation in the project ledger.
  const unit = Math.ceil(model.rate / 1_000_000);
  const safeTokens = Math.floor(Number.MAX_SAFE_INTEGER / maxEngineeringSlots / Math.max(1, unit));
  const tokens =
    model.tokens === 0
      ? Math.min(safeTokens, engineeringLeaseMs * window)
      : (model.tokens ?? Math.max(changeTokens, window));
  const steps = Math.max(executionSlots, model.tokens === 0 ? engineeringLeaseMs : tokens, need?.steps ?? 0);
  const perRun: Options['perRun'] = {
    tokens,
    // A sum of per-request ceilings is bounded by the sum of per-token
    // ceilings. PD enforces actual aggregate spend, including other Workers.
    costMicros: Math.max(1, tokens * unit),
    steps,
    tools: Math.max(steps, need?.tools ?? 0),
  };
  const limits = {
    ...defaults,
    ...perRun,
    tools: executionSlots,
    steps: executionSlots,
    runMs: engineeringLeaseMs,
    ...engineeringTimeouts,
    window,
    output: Math.min(engineeringOutputLimit(model.provider), Math.floor(window / 2)),
    parallel: 1,
    batch: 1,
    retries: 0,
  };
  return { perRun, limits, requests: Math.max(steps, need?.requests ?? 0) };
}

// Account for both layers of escaping in the mandatory assignment. History
// and subsequent observations are fitted separately against the live meter.
export function fitsInstruction(
  spec: { context?: { window: number } },
  model: Model,
  objective: string,
): boolean {
  const { limits } = engineeringLimits(model, spec.context?.window);
  const assignment = JSON.stringify({ objective, inputs: [], criteria: developerCriteria, format: 'json' });
  return (
    Array.from(assignment).length <= 65536 &&
    promptBytes(assignment) + promptBytes(workerPrompt) + limits.output <=
      Math.min(limits.window, limits.tokens)
  );
}
