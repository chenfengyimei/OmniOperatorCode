import type { AgentConfig } from './ports.js';
import { ensure } from './validation.js';

// A host policy. It is never inferred from the tool names or model text.
// The original RT ports and public SDK remain independent of this extension.
export interface ExecutionConfig extends AgentConfig {
  /** Host opt-in. Preserve this much reply space when fitting context, then
   * size the decision up to RT10.output using the actual remaining budget. */
  outputFloor?: number;
  requireToolUse?: boolean;
  requiredTools?: string[];
  /** The last required step must also be the final operation before reporting. */
  requireFinalTool?: boolean;
  /** Single-tool form used by older managed hosts. */
  requiredTool?: string;
  /**
   * Continue the same durable run when its per-segment step or tool window
   * is exhausted. Unknown tool effects and spending/context limits still
   * stop for review. This is deliberately opt-in for ordinary agents.
   */
  continueOnLimit?: boolean;
}

export function requiredSteps(config: ExecutionConfig, available: readonly string[]) {
  if (!config.requireToolUse) return [];
  const steps = config.requiredTools ?? (config.requiredTool ? [config.requiredTool] : []);
  ensure(
    Array.isArray(steps) &&
      steps.length > 0 &&
      new Set(steps).size === steps.length &&
      steps.every((name) => available.includes(name)) &&
      (!config.requiredTool || steps.includes(config.requiredTool)),
    'DENIED',
  );
  return [...steps];
}
