import { it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { openProject } from '@omnioperator/owa-composition';
import { bindKernel, runtimeAdapter } from '@omnioperator/owa-adapters';
import { gateway } from '@omnioperator/rt-gateway';
import { openJournal } from '@omnioperator/sb-providers';
import { fixture } from '../integration/isolated-fixture.js';
import { unwrap } from '../sandbox/fixtures.js';
import { enabled, containers } from '../isolation/container-fixture.js';
import { mock, definition, price, limits } from '../runtime/fixtures.js';
import { disk, budget } from './common.js';
import { cap, profiles } from './agents.js';
import { options } from './system.js';
it.skipIf(!enabled)(
  'F04 F07 F08 F19 physical write, kill host, recover original key twice, zero additional calls',
  async () => {
    const before = containers(),
      f = await fixture('crash');
    const home = disk(),
      directory = home.directory;
    const config = { definition: { ...definition, tools: ['write'] }, price, limits };
    const tool = { name: 'write', description: 'Crash test', workspace: 'write', mode: 'exclusive' as const };
    const { source, policy, inputDigest, identity } = f.plan;
    const owa = {
      ...home,
      profiles: profiles.slice(0, 1).map((p) => ({ ...p, workspace: 'write', capabilities: ['write'] })),
      budget,
      perRun: { ...cap, tools: 1 },
    };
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
          runtime: { config, tool, directory, owa },
        }),
        encoding: 'utf8',
        timeout: 25000,
      });
      expect(cut.signal, cut.stderr).toBe('SIGKILL');
      const { grantId, key, binding, allocation } = JSON.parse(
        readFileSync(join(directory, 'links.json'), 'utf8'),
      ) as Record<'grantId' | 'key' | 'binding' | 'allocation', string>;
      const journal = unwrap(openJournal(f.database));
      Object.assign(f.plan, { journal });
      let calls = 0,
        inspections = 0;
      try {
        for (let i = 0; i < 2; i++) {
          const kernel = await f.start();
          const next = kernel.request('crashed', 9000);
          expect(next.args['binding']).not.toBe(binding);
          const runtime = runtimeAdapter({ directory: join(directory, 'runtime') }, (id) => ({
            id,
            identity: { spaceId: 'space', principalId: 'reader' },
            config,
            bindings: [
              bindKernel({
                ...tool,
                client: kernel.client,
                grantId,
                request: { ...next, args: { binding } },
              }),
            ],
            gateway: gateway(
              mock(() => {
                calls++;
                return [];
              }),
              { binding: 'crash', allow: () => true },
            ),
          }));
          const p = openProject(
            options({
              ...owa,
              runtime,
              reconcile: async (a, ops) => {
                inspections++;
                expect(a.id).toBe(allocation);
                expect(ops[0]?.key).toBe(key);
                const v = unwrap(await kernel.client.byKey(key));
                expect(v).toMatchObject({ phase: 'review', cleanup: 'held', receipt: { effect: 'unknown' } });
                return 'review';
              },
            }),
          );
          try {
            await p.ready;
            await p.tick();
            expect(inspections).toBe(i + 1);
            expect(p.connect().listTasks()[0]?.state).toBe('waiting-review');
            expect(p.connect().inspect().pending).toEqual([allocation]);
            expect(p.observe(allocation)?.operations[0]?.key).toBe(key);
            expect(p.usage().tokens).toBe(cap.tokens);
            expect(unwrap(journal.load()).at(-1)?.evidence).toMatchObject({
              stopped: true,
              effect: 'unknown',
            });
            expect(readFileSync(f.report, 'utf8')).toBe('1');
            expect(calls).toBe(0);
            expect(containers()).toEqual(before);
          } finally {
            await p.close();
            await kernel.close();
          }
        }
      } finally {
        journal.close();
      }
    } finally {
      f.clean();
    }
  },
  60000,
);
