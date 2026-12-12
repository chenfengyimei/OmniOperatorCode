import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test, expect } from 'vitest';
import { createDevelopmentKernel } from '@omnioperator/composition/development-v1';
import { openCandidateWorkspace } from '@omnioperator/engineering-host/workspace-v1';
import { prepareIsolatedAction, type IsolatedAction } from '@omnioperator/engineering-host';
import { hash, treeDigest } from '@omnioperator/cp-core';
import { enabled } from '../isolation/container-fixture.js';
import { fixture, eventually } from '../integration/isolated-fixture.js';
import { unwrap } from '../sandbox/fixtures.js';

import { offlineModule } from './inputs.js';
const source = `import {createInterface} from 'node:readline';
let ready=false;
for await (const line of createInterface({input:process.stdin})){
 const {id,method,params}=JSON.parse(line);
 if(method==='notifications/initialized'){ready=true;continue;}
 let result;
 if(id===1)result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}};
 if(ready&&method==='tools/list')result={tools:[{name:'echo',inputSchema:{type:'object'}}]};
 if(ready&&method==='tools/call'&&params.name==='echo')result={content:[{type:'text',text:params.arguments.value}]};
 console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
}`;
const actions: IsolatedAction[] = [
  {
    kind: 'command',
    command: {
      program: 'node',
      args: ['check.cjs'],
      cwd: '.',
      timeoutMs: 1000,
      shell: false,
      environmentRefs: [],
    },
  },
  {
    kind: 'worktree',
    candidate: [
      ['src/main.ts', 'export const answer=42;'],
      ['tests/assert.ts', 'export {};'],
    ],
  },
  {
    kind: 'stdio',
    service: 'echo',
    generation: 1,
    server: 'server.mjs',
    tool: 'echo',
    schema: { type: 'object' },
    args: { value: 'bounded' },
  },
  {
    kind: 'command',
    command: {
      program: 'sh',
      args: ['-c', 'test -f src/main.ts && test ! -e .git'],
      shell: true,
      cwd: '.',
      environmentRefs: [],
      timeoutMs: 1000,
    },
  },
];
for (const action of actions)
  test.runIf(enabled)(
    'K16 approval, K12 and verified receipt for ' +
      action.kind +
      (action.kind === 'command' ? ' ' + action.command.program : ''),
    async () => {
      const f = await fixture(
        'write',
        undefined,
        readFileSync('sandbox/providers/dist/development-guest.js', 'utf8'),
      );
      const subject = { spaceId: 'space', principalId: 'reader' },
        expires = Date.now() + 60000;
      const scope = {
        project: 'space',
        workspace: 'dev',
        assignment: 'assign',
        generation: 1,
        revision: 1,
        tools: [action.kind, 'shell', 'read', 'dependencies'],
        read: ['.'],
        write: ['src', 'tests'],
        expires,
        policy: 'fixed',
        actor: 'reader',
      };
      const open = () =>
        openCandidateWorkspace('space', 'owner', f.scratch, {
          allow: (key) => key === hash(scope),
          now: Date.now,
        });
      const store = open(),
        ledger = store.ledger;
      const host = unwrap(
        createDevelopmentKernel(
          f.options,
          f.plan,
          (i) => i.scope === hash(scope) && i.assignment === scope.assignment,
        ),
      );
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
        let approved = '';
        const job = prepareIsolatedAction(
          {
            ledger,
            host,
            client,
            subject,
            grantId: grant.id,
            targetId: 'root',
            scope,
            now: Date.now,
            current: () => hash(scope),
            outputs: dirname(f.report),
            entries:
              action.kind === 'stdio'
                ? [['server.mjs', source]]
                : action.kind === 'command' && action.command.program === 'node'
                  ? offlineModule(scope).mount().entries
                  : [['src/main.ts', 'export const answer=0;']],
          },
          hash(action.kind),
          action,
          (d) => approved === d,
        );
        await expect(job.submit()).rejects.toThrow('STALE');
        approved = job.approval;
        const op = await job.submit();
        await expect(job.submit()).rejects.toThrow('CONFLICT');
        expect((await job.inspect()).state).toBe('pending');
        if (action.kind === 'worktree')
          expect(() => store.restore(hash(action.kind), scope)).toThrow('UNSETTLED');
        const a = unwrap(api.approval(approval, op.approvalId ?? 'missing'));
        unwrap(await api.decide(approval, a.id, a.fingerprint, true));
        const response = await eventually(async () => {
          const v = unwrap(await client.get(op.id));
          if (!v.receipt || v.cleanup !== 'clear') return;
          expect(v.receipt.reason, JSON.stringify(v.receipt)).toBe('succeeded');
          return job.inspect();
        });
        if (response.state !== 'settled') throw Error('not settled');
        expect(response.result).toMatchObject(
          action.kind === 'worktree'
            ? { clean: true }
            : action.kind === 'command'
              ? { status: 'passed', exit: 0 }
              : { trust: 'untrusted', text: 'bounded' },
        );
        expect(ledger.events().map((e) => e.kind)).toEqual(['intent', 'settled']);
        expect(
          unwrap(f.journal.load()).some(
            (row) => row.evidence?.stopped && row.evidence.resultDigest === response.digest,
          ),
        ).toBe(true);
        if (action.kind === 'worktree') {
          const key = hash(action.kind);
          ledger.close();
          for (let i = 0; i < 2; i++) {
            const next = open();
            try {
              const copy = next.restore(key, scope);
              expect(copy.digest).toBe(treeDigest(action.candidate));
              expect(copy.files).toEqual(action.candidate);
              expect(copy.receipt).toBe(response.digest);
              next.ledger.check(scope.workspace, treeDigest([['src/main.ts', 'export const answer=0;']]));
            } finally {
              next.close();
            }
          }
          const privateDir = join(f.scratch, 'engineering-v1', 'artifacts');
          const name = readdirSync(privateDir)[0];
          if (!name) throw Error();
          writeFileSync(join(privateDir, name), 'damaged');
          const corrupt = open();
          try {
            expect(() => corrupt.restore(key, scope)).toThrow('CORRUPT');
          } finally {
            corrupt.close();
          }
        }
        approved = '';
        await expect(job.inspect()).rejects.toThrow('STALE');
      } finally {
        await host.kernel.close();
        ledger.close();
        f.clean();
      }
    },
    30000,
  );
