import { test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  createDevelopmentKernel,
  type Intent,
  type DevelopmentHost,
} from '@omnioperator/composition/development-v1';
import {
  createQualifiedDevelopmentKernel,
  type QualifiedDevelopmentHost,
} from '@omnioperator/composition/qualification-v1';
import { qualification, connectQualification } from '@omnioperator/execution/qualification-v1';
import { ok, fail } from '@omnioperator/protocols';
import { fixture, eventually } from '../integration/isolated-fixture.js';
import { enabled } from '../isolation/container-fixture.js';
import { unwrap, hash } from '../sandbox/fixtures.js';

test('qualification links are private to one assembly, closed until connected and never rebound', async () => {
  const allowed = () => true;
  const first = qualification(allowed);
  const other = qualification(allowed);
  expect(await first.prepareQualification(hash)).toMatchObject({ ok: false, error: { code: 'CLOSED' } });
  connectQualification(allowed, async () => ok(undefined));
  expect(await first.prepareQualification(hash)).toMatchObject({ ok: false, error: { code: 'CLOSED' } });
  connectQualification(first.guard, async (binding) => (binding === hash ? ok(undefined) : fail('DENIED')));
  connectQualification(first.guard, async () => fail('CLOSED'));
  expect(await first.prepareQualification(hash)).toEqual(ok(undefined));
  expect(await first.prepareQualification('other')).toEqual(fail('DENIED'));
  expect(await other.prepareQualification(hash)).toEqual(fail('CLOSED'));
});

for (const create of [createDevelopmentKernel, createQualifiedDevelopmentKernel])
  test.runIf(enabled)(
    'P15 V3 two independent approved calls on one actual K12 target via ' + create.name,
    async () => {
      const f = await fixture(
        'write',
        undefined,
        "import fs from 'node:fs';fs.appendFileSync('out/report',process.argv[2],{flush:true})",
      );
      const actor = { principalId: 'reader', spaceId: 'space' };
      let active = true;
      const h = unwrap<DevelopmentHost | QualifiedDevelopmentHost>(
        create(
          f.options,
          f.plan,
          (i) => active && i.subject.principalId === 'reader' && i.assignment === 'assign',
        ),
      );
      const prepare = 'prepareQualification' in h ? h.prepareQualification : undefined;
      expect(!!prepare).toBe(create === createQualifiedDevelopmentKernel);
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
        if (prepare) expect(await prepare(hash)).toMatchObject({ ok: false, error: { code: 'CLOSED' } });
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
          const binding = String(req.args['binding']);
          if (prepare) expect(await prepare(hash)).toMatchObject({ ok: false, error: { code: 'DENIED' } });
          if (prepare) expect(await prepare(binding)).toEqual({ ok: true, value: undefined });
          expect((await c.byKey(req.key)).ok).toBe(false);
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
          if (prepare)
            expect(await prepare(binding)).toMatchObject({
              ok: false,
              error: { code: 'DENIED' },
            });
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
