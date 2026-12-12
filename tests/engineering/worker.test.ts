import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from 'vitest';
import { createRuntime } from '@omnioperator/rt-composition';
import { gateway } from '@omnioperator/rt-gateway';
import { chat } from '@omnioperator/rt-providers';
import { createDevelopmentKernel } from '@omnioperator/composition/development-v1';
import { hash, textDigest } from '@omnioperator/cp-core';
import { openCandidateWorkspace } from '@omnioperator/engineering-host/workspace-v1';
import { createCodingHost } from '@omnioperator/engineering-host';
import { enabled } from '../isolation/container-fixture.js';
import { fixture, eventually } from '../integration/isolated-fixture.js';
import { unwrap } from '../sandbox/fixtures.js';
import { serve, sse } from '../runtime/http.js';
import { answer, assignment, calls, definition, limits, price } from '../runtime/fixtures.js';

const languages = [
  ['node', 'src/add.cjs', 'module.exports=(a,b)=>a-b;\n', 'a-b', 'a+b', ['test.cjs']],
  [
    'node',
    'src/add.mts',
    'const sum=(a:number,b:number)=>a-b;\nif(sum(1,2)!==3)process.exit(1)',
    'a-b',
    'a+b',
    ['src/add.mts'],
  ],
  ['python', 'src/add.py', 'def add(a,b):return a-b\nassert add(1,2)==3', 'a-b', 'a+b', ['src/add.py']],
  [
    'go',
    'src/add.go',
    'package demo\nfunc add(a,b int) int { return a+missing }',
    'missing',
    'b',
    ['tool', 'compile', 'src/add.go'],
  ],
  [
    'rustc',
    'src/add.rs',
    'pub fn add(a:i32,b:i32)->i32{a+missing}',
    'missing',
    'b',
    ['--sysroot=/usr', '--crate-type=lib', '--emit=metadata', 'src/add.rs'],
  ],
  [
    'gcc',
    'src/add.c',
    'int add(int a,int b){return a+missing;}',
    'missing',
    'b',
    ['-fno-use-linker-plugin', '-ffreestanding', '-fsyntax-only', 'src/add.c'],
  ],
] as const;
for (const [program, file, src, before, after, args] of languages)
  test.runIf(enabled && (file === 'src/add.cjs' || process.env['OMNI_ENGINEERING_MATRIX'] === '1'))(
    'single Worker: local SSE → read → edit → verify ' + file,
    async () => {
      const f = await fixture(
        'write',
        undefined,
        readFileSync('sandbox/providers/dist/development-guest.js', 'utf8'),
      );
      const subject = { spaceId: 'space', principalId: 'reader' },
        until = Date.now() + 60000;
      const scope = {
        project: 'space',
        workspace: 'dev',
        assignment: 'assign',
        generation: 1,
        revision: 1,
        tools: ['read', 'edit', 'test'],
        read: ['.'],
        write: ['src'],
        expires: until,
        policy: 'fixed',
        actor: 'reader',
      };
      let authorized = true;
      const current = () => hash(scope);
      const open = () =>
        openCandidateWorkspace('space', 'owner', f.scratch, {
          now: Date.now,
          allow: (d, w, a) => authorized && d === current() && w === scope.workspace && a === scope.actor,
        });
      const storage = open();
      const ledger = storage.ledger;
      const host = unwrap(
        createDevelopmentKernel(
          f.options,
          f.plan,
          (r) =>
            r.scope === current() && r.subject.principalId === 'reader' && r.assignment === scope.assignment,
        ),
      );

      const rt = createRuntime({ memory: true });
      let turn = 0;
      const views: unknown[] = [];
      const server = await serve((req, res) => {
        const v = req.messages.at(-1);
        const view = v?.role === 'tool' ? JSON.parse(JSON.parse(v.content).untrustedData ?? 'null') : null;
        views.push(view);
        const action = ['read', 'edit', 'test'][turn++];
        if (!action) return sse(res, answer('verified'));
        const frames = calls(action);
        frames[0] = {
          kind: 'call',
          index: 0,
          id: 'call' + turn,
          name: action,
          arguments: JSON.stringify(
            action === 'read'
              ? { file }
              : action === 'edit'
                ? { file, expected: view?.digest ?? 'none', before, after }
                : { suite: 'unit' },
          ),
        };
        sse(res, frames);
      });
      try {
        unwrap(await host.kernel.start());
        const api = unwrap(host.kernel.management()),
          approval = unwrap(api.admin('approval', 'space'));
        const client = unwrap(await api.connect(unwrap(api.admin('identity', 'space')), subject, until));
        const grant = unwrap(
          await api.grant(unwrap(api.admin('grants', 'space')), {
            subject,
            action: 'invoke',
            capability: { name: 'sandbox.run', version: '3.0.0', generation: 1 },
            approval: true,
            targetId: 'root',
            until,
          }),
        );
        const cp = createCodingHost({
          ledger,
          client,
          grantId: grant.id,
          scope,
          subject,
          current,
          now: Date.now,
          outputs: dirname(f.report),
          host,
          targetId: 'root',
          entries: [
            [file, src],
            ['test.cjs', "const add=require('./src/add.cjs'); if(add(1,2)!==3) process.exit(1)"],
          ],
          suites: {
            unit: {
              program,
              args: [...args],
              timeoutMs: 2000,
              cwd: '.',
              environmentRefs: [],
              shell: false,
            },
          },
        });
        const worker = rt.createWorker(
          {
            id: 'developer',
            identity: subject,
            config: { definition: { ...definition, tools: scope.tools }, limits, price },
            gateway: gateway(chat({ model: 'fixture', local: true, base: server.base }), {
              binding: 'offline',
              allow: () => true,
            }),
            bindings: cp.bindings,
          },
          'dev',
        );
        await worker.assign({
          ...assignment,
          deadline: until,
          workspaceBinding: 'dev',
          allowedCapabilities: scope.tools,
        });
        for (let i = 0; i < 3; i++) {
          const report = await worker.inspect();
          expect(report.state, JSON.stringify({ report, views, operations: cp.inspect() })).toBe(
            'waiting-approval',
          );
          const key = cp.inspect().pending[0];
          if (!key) throw Error('missing operation');
          const op = unwrap(await client.byKey(key));
          const a = unwrap(api.approval(approval, op.approvalId ?? 'missing'));
          unwrap(await api.decide(approval, a.id, a.fingerprint, true));
          const r = await eventually(async () => {
            const x = unwrap(await client.get(op.id));
            return x.receipt && x.cleanup === 'clear' ? x.receipt : undefined;
          });
          expect(r.reason, JSON.stringify(r)).toBe('succeeded');
        }
        expect((await worker.inspect()).state).toBe('completed');
        expect(views[1]).toEqual({ file, digest: textDigest(src), text: src });
        const candidate = cp.candidate();
        expect(new Map(candidate.files).get(file)).toBe(src.replace(before, after));
        expect(views[3]).toMatchObject({ status: 'passed', exit: 0, candidate: candidate.digest });
        expect(cp.inspect().settled).toHaveLength(3);
        expect(ledger.events().map((e) => e.kind)).toEqual([
          'intent',
          'settled',
          'intent',
          'settled',
          'intent',
          'settled',
        ]);
        expect(cp.facts().at(-1)?.test?.candidate).toBe(candidate.digest);
        expect(worker.report().output).toBe('verified');
        const edit = cp.facts().find((e) => e.kind === 'edit');
        if (!edit) throw Error();
        expect(storage.restore(edit.key, scope).operation).toBe(edit.operationId);
        storage.close();
        for (let i = 0; i < 2; i++) {
          const next = open();
          try {
            const restored = next.restore(edit.key, scope);
            expect(restored.digest).toBe(candidate.digest);
            expect(restored.files).toEqual(candidate.files);
            expect(restored.receipt).toBe(edit.digest);
            expect(() => next.restore(edit.key, { ...scope, actor: 'foreign' })).toThrow('DENIED');
            authorized = false;
            expect(() => next.restore(edit.key, scope)).toThrow('DENIED');
            authorized = true;
          } finally {
            next.close();
          }
        }
      } finally {
        await rt.close();
        await host.kernel.close();
        server.close();
        ledger.close();
        f.clean();
      }
    },
    35000,
  );
