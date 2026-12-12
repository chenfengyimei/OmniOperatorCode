import { test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createDevelopmentKernel, type Intent } from '@omnioperator/composition/development-v1';
import { fixture, eventually } from '../integration/isolated-fixture.js';
import { enabled } from '../isolation/container-fixture.js';
import { unwrap, hash } from '../sandbox/fixtures.js';
test.runIf(enabled)(
  'P15 V3 two independent approved calls on one actual K12 target',
  async () => {
    const f = await fixture(
      'write',
      undefined,
      "import fs from 'node:fs';fs.appendFileSync('out/report',process.argv[2],{flush:true})",
    );
    const actor = { principalId: 'reader', spaceId: 'space' };
    let active = true;
    const h = unwrap(
      createDevelopmentKernel(
        f.options,
        f.plan,
        (i) => active && i.subject.principalId === 'reader' && i.assignment === 'assign',
      ),
    );
    const until = Date.now() + 60000;
    const i: Intent = {
      assignment: 'assign',
      generation: 1,
      subject: actor,
      scope: hash,
      expires: until,
      timeoutMs: 8000,
      key: 'first',
      args: ['A'],
    };
    try {
      expect(h.register(i).ok).toBe(false);
      unwrap(await h.kernel.start());
      const api = unwrap(h.kernel.management());
      const c = unwrap(await api.connect(unwrap(api.admin('identity', 'space')), actor, until));
      const r = unwrap(h.register(i)),
        s = unwrap(h.register({ ...i, key: 'second', args: ['B'] }));
      expect(h.register({ ...i, args: ['C'] }).ok).toBe(false);
      i.args[0] = 'changed';
      const a = unwrap(api.admin('approval', 'space'));
      const g = unwrap(
        await api.grant(unwrap(api.admin('grants', 'space')), {
          subject: actor,
          action: 'invoke',
          capability: r.capability,
          targetId: r.targetId,
          approval: true,
          until,
        }),
      );
      expect((await c.submit(g.id, { ...s, key: 'other' })).ok).toBe(false);
      for (const req of [r, s]) {
        const v = unwrap(await c.submit(g.id, req));
        expect(v.phase).toBe('waiting');
        const ask = unwrap(api.approval(a, v.approvalId ?? 'missing'));
        unwrap(await api.decide(a, ask.id, ask.fingerprint, true));
        const end = await eventually(async () => {
          const x = unwrap(await c.get(v.id));
          return x.receipt && x.cleanup === 'clear' ? x : undefined;
        });
        expect(end.receipt?.reason).toBe('succeeded');
        h.retire(req.key);
      }
      expect(readFileSync(f.report, 'utf8')).toBe('AB');
      active = false;
      expect(h.register({ ...i, key: 'third' }).ok).toBe(false);
    } finally {
      await h.kernel.close();
      f.clean();
    }
  },
  30000,
);
