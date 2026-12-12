import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { bindKernel } from '@omnioperator/rt-adapters';
import { createRuntime } from '@omnioperator/rt-composition';
import { gateway } from '@omnioperator/rt-gateway';
import { openJournal } from '@omnioperator/sb-providers';
import { fixture } from '../integration/isolated-fixture.ts';
import { unwrap } from '../sandbox/fixtures.ts';
import { containers, enabled } from '../isolation/container-fixture.ts';
import { definition, price, limits, mock } from './fixtures.ts';

test.skipIf(!enabled)(
  'D: kill after physical effect, twice recover original operation, never repeat write',
  async () => {
    const before = containers(),
      f = await fixture('crash');
    const directory = mkdtempSync(join(tmpdir(), 'runtime-cut-'));
    const config = { definition: { ...definition, tools: ['write'] }, price, limits };
    const tool = { name: 'write', description: 'Crash test', workspace: 'write', mode: 'exclusive' as const };
    const { source, policy, inputDigest, identity } = f.plan;
    f.journal.close();
    try {
      const cut = spawnSync(process.execPath, [resolve('tests/integration/isolated-crash.mjs')], {
        input: JSON.stringify({
          source,
          policy,
          inputDigest,
          identity,
          options: f.options,
          report: f.report,
          database: f.database,
          limits: f.limits,
          scratch: f.scratch,
          runtime: { config, tool, directory },
        }),
        encoding: 'utf8',
        timeout: 25000,
      });
      expect(cut.signal, cut.stderr).toBe('SIGKILL');
      const {
        runId,
        grantId,
        key,
        binding: originalBinding,
      } = JSON.parse(readFileSync(join(directory, 'links.json'), 'utf8')) as Record<
        'runId' | 'grantId' | 'key' | 'binding',
        string
      >;
      expect(readFileSync(f.report, 'utf8')).toBe('1');
      const journal = unwrap(openJournal(f.database));
      try {
        Object.assign(f.plan, { journal });
        const last = unwrap(journal.load()).at(-1);
        expect(last?.environment.state).toBe('running');
        let requests = 0;
        for (let i = 0; i < 2; i++) {
          const h = await f.start();
          const rt = createRuntime({ directory });
          try {
            // P15 V2 approval binds bootId. Reconnect the same principal with the original
            // request for byKey only. The fresh descriptor cannot stand in for the historical one.
            const next = h.request('crashed', 9000);
            expect(next.args['binding']).not.toBe(originalBinding);
            const binding = bindKernel({
              ...tool,
              client: h.client,
              grantId,
              request: { ...next, args: { binding: originalBinding } },
            });
            const agent = await rt.createAgent({
              id: 'agent',
              identity: { spaceId: 'space', principalId: 'reader' },
              config,
              gateway: gateway(
                mock(() => {
                  requests++;
                  return [];
                }),
                { binding: 'crash', allow: () => true },
              ),
              bindings: [binding],
            });
            const s = agent.openSession('crash');
            const status = await s.inspect(runId);
            expect(status.state).toBe('waiting-review');
            expect(status.operations).toEqual([
              { key, state: 'review', operationId: last?.environment.attempt.operationId },
            ]);
            expect(unwrap(await h.client.byKey(key))).toMatchObject({
              phase: 'review',
              cleanup: 'held',
              receipt: { effect: 'unknown' },
            });
            expect(unwrap(journal.load()).at(-1)?.evidence).toMatchObject({
              stopped: true,
              effect: 'unknown',
            });
            expect(() => s.clearSession()).toThrow('CONFLICT');
            expect(readFileSync(f.report, 'utf8')).toBe('1');
            expect(requests).toBe(0);
            expect(containers()).toEqual(before);
          } finally {
            await rt.close();
            await h.close();
          }
        }
      } finally {
        journal.close();
      }
    } finally {
      f.clean();
      rmSync(directory, { recursive: true, force: true });
    }
  },
  60000,
);
