import { expect, test } from 'vitest';
import { createDevelopmentKernel } from '@omnioperator/composition/development-v1';
import { offer, claim } from '@omnioperator/sb-providers/lease-v1';
import { enabled } from '../isolation/container-fixture.js';
import { eventually, fixture } from '../integration/isolated-fixture.js';
import { fixtures, hash, unwrap } from '../sandbox/fixtures.js';

test('N81 expired ownership and old fences cannot extend or claim a second time', () => {
  const a = { ...fixtures().sb01, until: Date.now() + 12000 };
  const { spaceId, targetId, bootId, operationId, fence } = a;
  const first = {
    spaceId,
    targetId,
    bootId,
    operationId,
    fence,
    state: 'held' as const,
    until: a.until - 6000,
  };
  const owner = {};
  const control = offer(owner, a, first);
  expect(claim({}, a)).toBeUndefined();
  expect(claim(owner, a)).toBe(control);
  expect(claim(owner, a)).toBeUndefined();
  const lines: string[] = [];
  control.start((line) => lines.push(line));
  const next = { ...first, until: a.until - 1000 };
  for (const bad of [
    { bootId: 'expired' },
    { operationId: 'other' },
    { spaceId: 'other' },
    { targetId: 'other' },
    { fence: fence + 1 },
  ]) {
    expect(control.update({ ...next, ...bad })).toBe(false);
  }
  expect(control.update(next)).toBe(true);
  expect(control.update(first)).toBe(false);
  expect(control.update({ ...next, until: a.until + 10000 })).toBe(true);
  expect(lines.map((l) => Number(l.split(' ')[0]))).toEqual([first.until, next.until, a.until]);
  expect(() => offer(owner, a, { ...first, until: Date.now() - 1 })).toThrow();
});

test.runIf(enabled).each([true, false])(
  'N81 real supervised workload exceeds the first 1.6s lease only with committed renewals (%s)',
  async (allow) => {
    const f = await fixture('read', undefined, 'setTimeout(()=>process.stdout.write("done"),2450)');
    const subject = { spaceId: 'space', principalId: 'reader' };
    let valid = true;
    const host = unwrap(
      createDevelopmentKernel({ ...f.options, host: { leaseMs: 1600 } }, f.plan, () => valid),
    );
    try {
      unwrap(await host.kernel.start());
      const admin = unwrap(host.kernel.management()),
        until = Date.now() + 30000;
      const c = unwrap(await admin.connect(unwrap(admin.admin('identity', 'space')), subject, until));
      const r = unwrap(
        host.register({
          subject,
          assignment: 'assist',
          key: 'supervised',
          generation: 1,
          scope: hash,
          args: ['start'],
          timeoutMs: 8000,
          expires: until,
        }),
      );
      const g = unwrap(
        await admin.grant(unwrap(admin.admin('grants', 'space')), {
          subject,
          action: 'invoke',
          targetId: r.targetId,
          capability: r.capability,
          approval: true,
          until,
        }),
      );
      const op = unwrap(await c.submit(g.id, r));
      const a = unwrap(admin.admin('approval', 'space')),
        q = unwrap(admin.approval(a, op.approvalId ?? 'missing'));
      unwrap(await admin.decide(a, q.id, q.fingerprint, true));
      const start = Date.now();
      const v = await eventually(async () => {
        const view = unwrap(await c.get(op.id));
        if (!allow && Date.now() - start >= 650) valid = false;
        return view.receipt && view.cleanup === 'clear' ? view : undefined;
      });
      if (allow) expect(v.receipt?.reason).toBe('succeeded');
      else expect(v.receipt?.reason).not.toBe('succeeded');
      expect(Date.now() - start).toBeGreaterThan(1400);
    } finally {
      await host.kernel.close();
      f.clean();
    }
  },
  30000,
);
