import { describe, expect, test } from 'vitest';
import { activityStatusLabel, projectActivityStatus } from '@omnioperator/workbench-client';

describe('workbench activity projection', () => {
  test('prioritizes a user decision over a running state', () => {
    const status = projectActivityStatus({
      source: 'main',
      state: 'running',
      running: true,
      signal: 'Approval required',
    });
    expect(status).toEqual({ state: 'needs-user', source: 'main', reason: 'Approval required' });
    expect(activityStatusLabel(status, false)).toBe('需要处理');
  });

  test('maps existing run and task states without changing them', () => {
    expect(projectActivityStatus({ source: 'worker', state: 'queued' }).state).toBe('working');
    expect(projectActivityStatus({ source: 'worker', state: 'completed' }).state).toBe('done');
    expect(projectActivityStatus({ source: 'worker', state: 'failed' }).state).toBe('failed');
    expect(projectActivityStatus({ source: 'subagent', state: 'review' }).state).toBe('needs-user');
    expect(projectActivityStatus({ source: 'main' }).state).toBe('idle');
  });
});
