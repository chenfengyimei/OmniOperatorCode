import { dirname } from 'node:path';
import { readFileSync } from 'node:fs';
import { test, expect } from 'vitest';
import { createDevelopmentKernel } from '@omnioperator/composition/development-v1';
import { hash, treeDigest, type FileEntry } from '@omnioperator/cp-core';
import { skillDigest } from '@omnioperator/ex-core';
import { openEngineeringLedger } from '@omnioperator/engineering-host';
import { openTaskWorkbench } from '@omnioperator/coding-pack/workbench-v1';
import { Catalog } from '@omnioperator/rt-tools';
import { project } from '@omnioperator/rt-tools/projection-v2';
import { fixture, eventually } from '../integration/isolated-fixture.js';
import { enabled } from '../isolation/container-fixture.js';
import { unwrap } from '../sandbox/fixtures.js';
import { source } from './stdio-fixture.js';

test.runIf(enabled)(
  'N90–94 Worker catalog through K16: clangd C and C++ symbols/definition, skill, MCP, revoked projection and shutdown',
  async () => {
    const f = await fixture(
      'write',
      undefined,
      readFileSync('sandbox/providers/dist/development-guest.js', 'utf8'),
    );
    const expires = Date.now() + 60000,
      subject = { spaceId: 'space', principalId: 'reader' };
    const scope = {
      project: 'space',
      assignment: 'language',
      workspace: 'root',
      actor: 'reader',
      policy: 'fixed',
      revision: 1,
      generation: 1,
      expires,
      read: ['.'],
      write: [],
      tools: ['read', 'symbols', 'definition', 'skill', 'mcp_query'],
    };
    const skill = 'Discuss the selected interface.';
    const files: FileEntry[] = [
      ['sum.c', 'int plus(int a,int b){return a+b;}\nint check(){return plus(2,3);}'],
      ['m.cpp', 'struct Counter { int value; };'],
      [
        'skills/sample/SKILL.json',
        JSON.stringify({
          name: 'sample',
          description: 'notes',
          version: '1.0.0',
          content: skillDigest(skill),
          capabilities: ['read'],
          resources: [],
        }),
      ],
      ['skills/sample/SKILL.md', skill],
    ];
    const digest = treeDigest(files);
    let activeDigest = digest;
    let active = true;
    const current = () => (active ? hash(scope) : hash('closed'));
    const host = unwrap(createDevelopmentKernel(f.options, f.plan, (i) => i.scope === current()));
    const ledger = openEngineeringLedger('space', 'owner', f.scratch);
    try {
      unwrap(await host.kernel.start());
      const api = unwrap(host.kernel.management()),
        approval = unwrap(api.admin('approval', 'space'));
      const client = unwrap(await api.connect(unwrap(api.admin('identity', 'space')), subject, expires));
      const grant = unwrap(
        await api.grant(unwrap(api.admin('grants', 'space')), {
          subject,
          action: 'invoke',
          capability: { name: 'sandbox.run', version: '3.0.0', generation: 1 },
          approval: true,
          targetId: 'root',
          until: expires,
        }),
      );
      const w = openTaskWorkbench(
        {
          scope,
          host,
          subject,
          client,
          ledger,
          entries: files,
          outputs: dirname(f.report),
          suites: {},
          now: Date.now,
          current,
          targetId: 'root',
          grantId: grant.id,
        },
        {
          allowed: () => active,
          activeTree: () => activeDigest,
          mcp: { program: source, server: 'registered.mjs', tool: 'echo', schema: { type: 'object' } },
        },
      );
      const catalog = new Catalog(w.bindings);
      expect(catalog.describe(scope.tools)).toHaveLength(5);
      const execute = async (name: string, args: Record<string, unknown>) => {
        const binding = w.bindings.find((v) => v.spec.name === name);
        if (!binding) throw Error(name);
        const call = { id: 'operation', name, arguments: JSON.stringify(args) };
        const key = hash(call);
        const submitted = await binding.port.submit(key, call.id, args);
        if (!submitted.operationId) return;
        const op = unwrap(await client.get(submitted.operationId));
        const q = unwrap(api.approval(approval, op.approvalId ?? 'missing'));
        unwrap(await api.decide(approval, q.id, q.fingerprint, true));
        const done = await eventually(async () => {
          const v = await binding.port.inspect(key, call.id, false);
          return v.state === 'settled' ? v : undefined;
        });
        expect(done.result?.status, name).toBe('ok');
        return () =>
          project(
            catalog,
            [
              {
                runId: 'run',
                message: { role: 'tool', callId: call.id, content: JSON.stringify(done.result) },
              },
            ],
            'run',
            [{ ...done, key, call }],
          )[0]?.message.content;
      };
      expect(await execute('symbols', { file: '../secret.c' })).toBeUndefined();
      const symbols = await execute('symbols', { file: 'm.cpp' });
      expect(symbols?.()).toContain('Counter');
      const definition = await execute('definition', { file: 'sum.c', line: 1, character: 21 });
      expect(definition?.()).toContain('sum.c');
      expect((await execute('skill', { name: 'sample' }))?.()).toContain(skill);
      expect((await execute('mcp_query', { value: 'approved' }))?.()).toContain('approved');
      expect(ledger.events().filter((e) => e.kind === 'settled')).toHaveLength(4);
      activeDigest = hash('new candidate');
      expect(JSON.parse(symbols?.() ?? 'null')).toMatchObject({ status: 'ok' });
      expect(symbols?.()).not.toContain('Counter');
      expect(await execute('symbols', { file: 'sum.c' })).toBeUndefined();
      expect(ledger.events().filter((e) => e.kind === 'settled')).toHaveLength(4);
      active = false;
      expect(() => symbols?.()).toThrow();
      await w.close();
      active = true;
      expect(() => definition?.()).toThrow();
      expect(await execute('symbols', { file: 'sum.c' })).toBeUndefined();
    } finally {
      ledger.close();
      await host.kernel.close();
      f.clean();
    }
  },
  30000,
);
