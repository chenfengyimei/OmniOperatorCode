import { readFileSync } from 'node:fs';
import { test, expect } from 'vitest';
import { enabled, containers } from '../isolation/container-fixture.js';
import { fixture, real } from './isolated-fixture.js';
import { unwrap } from '../sandbox/fixtures.js';

test.skipIf(!real)(
  'N17 simultaneous clients and duplicate submissions share one writer per physical target',
  async () => {
    const before = enabled ? containers() : [];
    const f = await fixture();
    try {
      const h = await f.start();
      try {
        const requests = Array.from({ length: 4 }, (_, i) => h.request('burst' + i, 30000));
        const views = await Promise.all(
          Array.from({ length: 64 }, async (_, i) => {
            const req = requests[i % requests.length];
            if (!req) throw Error('Missing request');
            return unwrap(await h.client.submit(h.grant.id, structuredClone(req)));
          }),
        );
        const unique = [...new Map(views.map((v) => [v.id, v])).values()];
        expect(unique).toHaveLength(4);
        const changed = await h.client.submit(h.grant.id, h.request('burst0', 29999));
        expect(changed).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
        expect(unwrap(f.journal.load())).toHaveLength(0);
        await Promise.all(unique.map(h.approve));
        const results = await Promise.all(unique.map((v) => h.completed(v.id)));
        for (const result of results)
          expect(result.receipt).toMatchObject({ reason: 'succeeded', effect: 'applied' });
        const frames = unwrap(f.journal.load());
        expect(frames).toHaveLength(20);
        const fences = new Set<number>();
        for (let offset = 0; offset < frames.length; offset += 5) {
          const batch = frames.slice(offset, offset + 5);
          expect(batch.map((r) => r.environment.state)).toEqual([
            'creating',
            'ready',
            'running',
            'stopping',
            'destroyed',
          ]);
          expect(new Set(batch.map((r) => r.environment.attempt.operationId)).size).toBe(1);
          const a = batch[0]?.environment.attempt;
          if (!a) throw Error('Missing attempt');
          expect(a.fence).toBeGreaterThan(Math.max(0, ...fences));
          fences.add(a.fence);
          expect(batch.at(-1)?.evidence).toMatchObject({ stopped: true, attempt: a });
        }
        expect(fences.size).toBe(4);
        if (enabled) {
          expect(readFileSync(f.report, 'utf8')).toBe('1111');
          expect(containers()).toEqual(before);
        }
      } finally {
        await h.close();
      }
    } finally {
      f.clean();
    }
  },
  60000,
);
