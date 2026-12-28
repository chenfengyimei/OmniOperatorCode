/**
 * Read-only presentation state for work already owned by the product host.
 * This module does not persist state or introduce another lifecycle. Run,
 * task, worker and intervention records remain authoritative.
 */
export type ActivityState = 'working' | 'needs-user' | 'done' | 'failed' | 'idle';

export type ActivitySource = 'main' | 'worker' | 'subagent';

export type ActivityStatus = {
  state: ActivityState;
  source: ActivitySource;
  reason?: string;
};

const needsUser = new Set(['approval', 'paused', 'review', 'waiting-approval', 'waiting-review', 'unknown']);
const working = new Set([
  'queued',
  'reserved',
  'assigned',
  'running',
  'verifying',
  'writing',
  'text',
  'working',
  'replanning',
  'pausing',
  'cancelling',
]);
const failed = new Set([
  'failed',
  'cancelled',
  'interrupted',
  'blocked',
  'stale',
  'checkFailed',
  'unfinished',
]);
const done = new Set([
  'completed',
  'answered',
  'passed',
  'rechecked',
  'settled',
  'resolved',
  'saved',
  'applied',
]);

/**
 * Convert an existing host state and optional user signal into one compact UI
 * status. A signal wins over a running state because it means a decision is
 * required before work can safely continue.
 */
export function projectActivityStatus({
  source,
  state,
  running: active = false,
  signal,
  archived = false,
}: {
  source: ActivitySource;
  state?: string | null | undefined;
  running?: boolean;
  signal?: string | null | undefined;
  archived?: boolean;
}): ActivityStatus {
  if (signal) return { state: 'needs-user', source, reason: signal };
  if (active || (state && working.has(state)))
    return { state: 'working', source, ...(state ? { reason: state } : {}) };
  if (state && needsUser.has(state)) return { state: 'needs-user', source, reason: state };
  if (state && failed.has(state)) return { state: 'failed', source, reason: state };
  if (state && done.has(state)) return { state: 'done', source, reason: state };
  return { state: 'idle', source, ...(archived && { reason: 'archived' }) };
}

export function activityStatusLabel(status: ActivityStatus, en: boolean) {
  if (status.state === 'failed' && status.reason === 'interrupted') return en ? 'Interrupted' : '连接中断';
  const labels: Record<ActivityState, [string, string]> = {
    working: ['执行中', 'Working'],
    'needs-user': ['需要处理', 'Needs you'],
    done: ['已完成', 'Done'],
    failed: ['失败', 'Failed'],
    idle: ['空闲', 'Idle'],
  };
  return labels[status.state][en ? 1 : 0];
}
