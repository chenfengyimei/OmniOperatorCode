import { ensure } from './graph.js';

/**
 * Runtime capacity is a project-level tuning surface, not a model request
 * budget.  The limits below protect the coordinator from malformed or
 * unbounded input while leaving ordinary long-running projects room to grow.
 * A value of zero for attempts or replan means that the coordinator does not
 * impose an attempt count.  Goal deadlines, budgets and the normal recovery
 * checks still apply.
 */
export interface OwaCapacity {
  workers: number;
  /** Outer deadline for a standalone consultation, including queued time. */
  consultationMs: number;
  planTasks: number;
  tasks: number;
  depth: number;
  attempts: number;
  replan: number;
  /** Number of unchanged heartbeat periods before a warning. */
  stalls: number;
  interventions: number;
  messages: number;
  messageBytes: number;
  proposalRequests: number;
  /** Structural repairs after the first response. Zero disables them. */
  corrections: number;
}

const consultationWindow = 60 * 60_000;
export const DEFAULT_CAPACITY: Readonly<OwaCapacity> = Object.freeze({
  workers: 5,
  consultationMs: consultationWindow,
  planTasks: 1024,
  tasks: 8192,
  depth: 32,
  attempts: 0,
  replan: 0,
  stalls: 6,
  interventions: 32,
  messages: 256,
  messageBytes: 32768,
  proposalRequests: 256,
  corrections: 2,
});

/** Hard safety ceilings.  They are deliberately above the defaults and are
 * only intended to bound resource exhaustion, not normal project size. */
const HARD_CAPACITY: Readonly<OwaCapacity> = Object.freeze({
  workers: 64,
  consultationMs: consultationWindow,
  planTasks: 1024,
  tasks: 16384,
  depth: 64,
  attempts: 65536,
  replan: 65536,
  stalls: 65536,
  interventions: 4096,
  messages: 4096,
  messageBytes: 4 * 1024 * 1024,
  proposalRequests: 1024,
  corrections: 32,
});

const nonZero = new Set<keyof OwaCapacity>([
  'workers',
  'consultationMs',
  'planTasks',
  'tasks',
  'depth',
  'stalls',
  'interventions',
  'messages',
  'messageBytes',
  'proposalRequests',
]);

export function resolveCapacity(input?: Partial<OwaCapacity>): OwaCapacity {
  const result = { ...DEFAULT_CAPACITY, ...(input ?? {}) };
  for (const key of Object.keys(DEFAULT_CAPACITY) as (keyof OwaCapacity)[]) {
    const value = result[key];
    ensure(Number.isSafeInteger(value) && value >= 0, 'CAPACITY');
    ensure(value <= HARD_CAPACITY[key], 'CAPACITY');
    if (nonZero.has(key)) ensure(value > 0, 'CAPACITY');
  }
  ensure(result.tasks >= result.planTasks, 'CAPACITY');
  return result;
}

export const limits = DEFAULT_CAPACITY;

// Generation counts actual dispatches. A replan or takeover also needs
// another dispatch and must not abandon the current owner at the limit.
export function canAttempt(capacity: Pick<OwaCapacity, 'attempts'>, generation: number) {
  return capacity.attempts === 0 || generation < capacity.attempts;
}
