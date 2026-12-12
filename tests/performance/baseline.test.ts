import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { createKernel } from '@omnioperator/composition';
import { SystemClock } from '@omnioperator/platform';
import type { CloseReport, Health, Result } from '@omnioperator/protocols';
import {
  TestBackend,
  fixtures,
  invokeGrant,
  nextTurn,
  testOptions,
  testClient,
  unwrap,
  withTempDirectory,
} from '@omnioperator/testing';

// Fixed in docs/development/BASELINE.md before collecting any timing samples.
for (const kind of ['memory', 'sqlite'] as const)
  it(
    'baseline ' + kind,
    () =>
      withTempDirectory(async (directory) => {
        const backend = new TestBackend(),
          clock = new SystemClock(),
          options = testOptions(backend, clock);
        const host = createKernel({ ...options, storage: { kind, directory } });
        const initial = process.memoryUsage.rss();
        let peak = initial;
        const sample = () => {
          peak = Math.max(peak, process.memoryUsage.rss());
        };
        const start = performance.now();
        unwrap(await host.start());
        const startupMs = performance.now() - start;
        let elapsedMs: number, counts: Health, closed: Result<CloseReport>;
        try {
          const api = unwrap(host.management()),
            expires = clock.sample().wallMs + 60000;
          const f = fixtures(),
            client = await testClient(api, f.Subject, expires);
          const grant = unwrap(
            await api.grant(unwrap(api.admin('grants', 'lab')), invokeGrant(false, expires)),
          );
          const begin = performance.now();
          for (let batch = 0; batch < 5; batch++) {
            const requests = Array.from({ length: 16 }, (_, i) => ({
              ...f.Request,
              key: `b${batch}.${i}`,
              timeoutMs: 10000,
            }));
            const views = await Promise.all(requests.map((request) => client.submit(grant.id, request)));
            await nextTurn();
            for (const view of views) {
              const result = unwrap(await client.get(unwrap(view).id));
              expect(result.receipt?.reason).toBe('succeeded');
              expect(result.cleanup).toBe('clear');
            }
            sample();
            await delay(Math.max(0, begin + (batch + 1) * 200 - performance.now()));
          }
          elapsedMs = performance.now() - begin;
          counts = unwrap(host.health());
          sample();
        } finally {
          // Release SQLite before the temporary directory is removed, even on assertion failures.
          closed = await host.close();
        }
        const report = unwrap(closed);
        sample();
        const rssGrowth = peak - initial,
          perSecond = 80000 / elapsedMs;
        console.log(
          'N04 baseline',
          JSON.stringify({
            kind,
            platform: process.platform,
            arch: process.arch,
            node: process.version,
            sqlite: process.versions['sqlite'],
            startupMs,
            elapsedMs,
            perSecond,
            initial,
            peak,
            rssGrowth,
            executes: backend.calls.execute,
            effects: backend.counter.count,
            active: counts.active,
            blocked: counts.blocked,
            report,
          }),
        );
        expect(startupMs).toBeLessThanOrEqual(2000);
        expect(elapsedMs).toBeLessThanOrEqual(10000);
        expect(perSecond).toBeGreaterThanOrEqual(8);
        expect(rssGrowth).toBeLessThanOrEqual(128 * 1024 * 1024);
        expect(backend.calls.execute).toBe(80);
        expect(backend.counter.count).toBe(80);
        expect(counts).toMatchObject({ active: 0, blocked: 0 });
        expect(report).toMatchObject({ complete: true, residual: [] });
      }),
    20000,
  );
