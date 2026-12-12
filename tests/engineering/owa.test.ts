import { test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { selectTests, fingerprint } from '@omnioperator/test-governance';
import {
  activateCodingPack,
  codingManifest,
  reviewDelivery,
  deliveryBasis,
  type DeliveryInput,
} from '@omnioperator/coding-pack';
import { createDevelopmentKernel } from '@omnioperator/composition/development-v1';
import { hash, treeDigest, type Scope, type FileEntry } from '@omnioperator/cp-core';
import { openCandidateWorkspace } from '@omnioperator/engineering-host/workspace-v1';
import { openProject } from '@omnioperator/owa-composition';
import { gateway } from '@omnioperator/rt-gateway';
import { createModelHost, bindProvider } from '@omnioperator/md-providers';
import { fixture, eventually } from '../integration/isolated-fixture.js';
import { enabled } from '../isolation/container-fixture.js';
import { unwrap } from '../sandbox/fixtures.js';
import { serve, sse } from '../runtime/http.js';
import { answer, definition, price, limits, calls } from '../runtime/fixtures.js';
import { output, profiles } from '../owa/agents.js';
import { proposal, spec } from '../owa/common.js';
import { options, until } from '../owa/system.js';

const policy = {
  project: 'space',
  revision: 1,
  expires: 4000000000000,
  packages: ['coding'],
  permissions: ['read', 'edit', 'test'],
};
test('Coding Pack binds verified manifest and exposes only its two registered domains', async () => {
  let released = 0;
  const release = async () => {
    released++;
  };
  expect(() => activateCodingPack(policy, Date.now, () => false, release)).toThrow();
  const pack = activateCodingPack(policy, Date.now, (d) => d === hash(codingManifest()), release);
  expect(pack.domains().map((d) => d.id)).toEqual(['git', 'tests']);
  expect(() => pack.client('foreign')).toThrow('NOT_FOUND');
  await pack.close();
  expect(() => pack.domains()).toThrow('CLOSED');
  expect(released).toBe(1);
});
for (const failFirst of [false, true])
  test.runIf(enabled)(
    failFirst
      ? 'OWA verifies a failed run, scoped repair and independent regression evidence'
      : 'OWA plans a coding task. Main has no tools. Three V3 proofs and the verified candidate drive acceptance',
    async () => {
      const f = await fixture(
        'write',
        undefined,
        readFileSync('sandbox/providers/dist/development-guest.js', 'utf8'),
      );
      const subject = { principalId: 'reader', spaceId: 'space' };
      const storage = openCandidateWorkspace('space', 'owner', f.scratch, {
        allow: (d) => d === active,
        now: Date.now,
      });
      const ledger = storage.ledger;
      let workerScope: Scope | undefined;
      let active = '',
        assignment = '',
        n = 0;
      const host = unwrap(
        createDevelopmentKernel(f.options, f.plan, (r) => r.scope === active && r.assignment === assignment),
      );
      const file = 'src/add.cjs';
      const source: FileEntry[] = [
        [file, 'module.exports=(a,b)=>a-b;'],
        ['check.cjs', "if(require('./src/add.cjs')(2,3)!==5)process.exit(1)"],
      ];
      const suite = {
        id: 'unit',
        framework: 'node',
        modules: ['math'],
        command: {
          program: 'node',
          args: ['check.cjs'],
          cwd: '.',
          timeoutMs: 1500,
          shell: false,
          environmentRefs: [],
        },
      };
      let reviewed = false;
      const steps = failFirst ? 4 : 3;
      let initialFailure = false;
      const server = await serve((req, res) => {
        if (!req.tools) return sse(res, answer(JSON.stringify([proposal('a')])));
        const action = (failFirst ? ['test', 'read', 'edit', 'test'] : ['read', 'edit', 'test'])[n++];
        if (!action) return sse(res, answer(JSON.stringify(output)));
        const last = req.messages.at(-1);
        const view =
          last?.role === 'tool' ? JSON.parse(JSON.parse(last.content).untrustedData ?? 'null') : null;
        if (failFirst && n === 2) {
          initialFailure =
            view?.status === 'failed' && view?.exit === 1 && view?.candidate === treeDigest(source);
          if (!initialFailure) return sse(res, answer('unexpected baseline'));
        }
        const frames = calls(action);
        frames[0] = {
          kind: 'call',
          index: 0,
          id: 'id' + n,
          name: action,
          arguments: JSON.stringify(
            action === 'read'
              ? { file }
              : action === 'edit'
                ? { file, before: 'a-b', after: 'a+b', expected: view?.digest ?? 'none' }
                : { suite: 'unit' },
          ),
        };
        sse(res, frames);
      });
      const pack = activateCodingPack(
        policy,
        Date.now,
        (h) => hash(codingManifest()) === h,
        async () => {},
      );
      try {
        unwrap(await host.kernel.start());
        const api = unwrap(host.kernel.management()),
          approval = unwrap(api.admin('approval', 'space')),
          expires = Date.now() + 60000;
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
        const models = createModelHost(
          {
            project: 'space',
            providers: ['lab'],
            maxCost: 15000,
            maxRequests: 6,
            maxTokens: 48000,
            expires,
            state: 'active',
          },
          Date.now,
          ledger.usageJournal('main-and-workers'),
        );
        models.registerProvider({
          provider: {
            id: 'lab',
            endpoint: server.base,
            protocol: 'chat',
            revision: 1,
            local: true,
            enabled: true,
          },
          model: {
            provider: 'lab',
            model: 'fixture',
            context: 16384,
            maxOutput: 2048,
            status: 'verified',
            features: ['tools'],
            privacy: 'local',
            priceVersion: '1.0.0',
          },
          price: {
            provider: 'lab',
            model: 'fixture',
            input: 1,
            output: 2,
            cached: 1,
            cacheWrite: 2,
            currency: 'usd',
            version: '1.0.0',
          },
        });
        const runtime = pack.assemble({ memory: true }, (id, profile, workspace) => {
          const binding = models.createBinding(
            {
              id: profile,
              role: profile,
              project: 'space',
              required: profile === 'main' ? [] : ['tools'],
              providers: ['lab'],
              models: ['fixture'],
              maxOutput: limits.output,
              external: false,
            },
            100,
          );
          const agent = {
            id,
            identity: subject,
            config: { definition, price, limits },
            bindings: [],
            gateway: gateway(
              bindProvider(binding, {
                project: 'space',
                agent: id,
                session: id,
                allow: (req) => profile !== 'main' || !req.tools.length,
                credential: () => {
                  throw Error('unexpected key');
                },
              }),
              {
                binding: 'local',
                allow: () => true,
              },
            ),
          };
          if (profile === 'main') return { agent };
          const scope = {
            project: 'space',
            workspace,
            assignment: id,
            actor: 'reader',
            tools: policy.permissions,
            generation: 1,
            revision: 1,
            expires,
            policy: 'fixed',
            read: ['.'],
            write: ['src'],
          };
          workerScope = scope;
          active = hash(scope);
          assignment = id;
          return {
            agent,
            engineering: {
              ledger,
              host,
              client,
              subject,
              scope,
              now: Date.now,
              current: () => active,
              grantId: grant.id,
              targetId: 'root',
              outputs: dirname(f.report),
              entries: source,
              suites: { unit: suite.command },
            },
          };
        });
        const project = openProject(
          options({
            runtime,
            projectId: 'space',
            profiles: profiles
              .slice(0, 1)
              .map((v) => ({ ...v, workspace: 'dev', capabilities: policy.permissions })),
            perRun: { tokens: 16000, costMicros: 10000, tools: steps, steps: steps + 2 },
            validator: {
              id: 'receipt',
              version: '1.0.0',
              author: 'independent',
              environment: 'linux',
              verify: ({ operations, task, allocation }) => {
                const report = pack.client(assignment).report();
                const evidence = unwrap(f.journal.load())
                  .map((e) => e.evidence)
                  .filter((e) => e?.stopped);
                const valid =
                  operations.length === steps &&
                  report.operations.length === steps &&
                  operations.every(
                    (op) =>
                      op.result?.digest &&
                      evidence.some(
                        (e) =>
                          e?.attempt.operationId === op.operationId && e?.resultDigest === op.result?.digest,
                      ),
                  );
                const edit = report.operations.at(-2),
                  last = report.operations.at(-1);
                if (
                  !valid ||
                  !edit ||
                  !workerScope ||
                  !last?.test ||
                  last.test.candidate !== report.candidate ||
                  last.test.status !== 'passed' ||
                  allocation.id !== assignment
                )
                  throw Error('missing evidence');
                const restored = storage.restore(edit.key, workerScope);
                const expected = treeDigest([[file, 'module.exports=(a,b)=>a+b;'], source[1] as FileEntry]);
                if (
                  restored.digest !== expected ||
                  restored.operation !== edit.operationId ||
                  restored.receipt !== edit.digest
                )
                  throw Error('wrong output');
                const c = allocation.contract,
                  base = treeDigest(source);
                const plan = selectTests(
                  expected,
                  [file],
                  [{ id: 'math', roots: ['src'], dependsOn: [] }],
                  [suite],
                );
                const context = {
                  project: c.projectId,
                  producer: workerScope.actor,
                  workspace: c.workspace,
                  policy: hash(c.policies),
                  contract: c.digest,
                  environment: 'linux',
                  dependencies: base,
                  validator: 'receipt-v1',
                };
                const row = {
                  id: last.operationId,
                  author: 'independent',
                  candidate: expected,
                  fingerprint: fingerprint(plan, suite, context),
                  suite: 'unit',
                  count: 1,
                  expires,
                  result: 'passed' as const,
                };
                const history: DeliveryInput['history'] = [];
                if (failFirst) {
                  const first = report.operations[0];
                  if (
                    !first ||
                    !initialFailure ||
                    first.test?.candidate !== base ||
                    first.test?.status !== 'failed'
                  )
                    throw Error('lost failure');
                  history.push({
                    ...row,
                    id: first.operationId,
                    result: 'failed',
                    candidate: base,
                    fingerprint: fingerprint({ ...plan, candidate: base }, suite, context),
                  });
                }
                history.push(row);
                const trusted: DeliveryInput = {
                  context,
                  history,
                  plan,
                  suites: [suite],
                  changes: [
                    {
                      id: edit.key,
                      assignment,
                      base,
                      candidate: expected,
                      patch: hash([base, expected]),
                      paths: [file],
                      operations: [edit.operationId],
                    },
                  ],
                  findings: [
                    {
                      id: 'check',
                      candidate: expected,
                      author: 'independent',
                      severity: 'info',
                      evidence: [edit.operationId, last.operationId],
                      resolved: true,
                    },
                  ],
                  delivery: {
                    goal: task.goalId,
                    revision: task.goalRevision,
                    candidate: expected,
                    changes: [edit.key],
                    tests: [row.id],
                    reviews: ['check'],
                    risks: [],
                    state: 'review',
                  },
                };
                reviewed = reviewDelivery(
                  trusted,
                  {
                    basis: deliveryBasis(trusted),
                    candidate: report.candidate,
                    assignment,
                    base,
                    paths: workerScope.write,
                    remaining: ledger.pending(workerScope.workspace).length,
                    verified: (id) =>
                      operations.some((op) => op.operationId === id && op.state === 'settled'),
                    trusted: (v) =>
                      hash(v) === hash(row) &&
                      last.test?.exit === 0 &&
                      operations.some((op) => op.operationId === v.id && op.result?.digest === last.digest),
                  },
                  Date.now(),
                ).accepted;
                return {
                  valid: reviewed,
                  content: report.candidate,
                  ttl: 60000,
                  visibility: [],
                };
              },
            },
          }),
        );
        try {
          const c = project.connect(),
            g = c.createGoal('goal', spec);
          await project.plan('plan', g.id);
          const seen = new Set<string>();
          for (let step = 0; step < steps; step++) {
            const op = await eventually(async () => {
              if (!assignment) return;
              const key = pack.client(assignment).inspect().pending[0];
              if (!key || seen.has(key)) return;
              const v = await client.byKey(key);
              if (v.ok && v.value.phase === 'waiting') {
                seen.add(key);
                return v.value;
              }
              return;
            }, 6500);
            const a = unwrap(api.approval(approval, op.approvalId ?? 'missing'));
            unwrap(await api.decide(approval, a.id, a.fingerprint, true));
          }
          await until(() => c.getGoal(g.id).state === 'completed', 5000);
          expect(server.seen[0]?.tools).toBeUndefined();
          expect(models.getUsage().filter((r) => r.state === 'settled')).toHaveLength(steps + 2);
          expect(reviewed).toBe(true);
          expect(c.getReport(g.id).acceptance).toHaveLength(1);
          expect(ledger.pending('dev')).toHaveLength(0);
        } finally {
          await project.close();
        }
      } finally {
        server.close();
        await host.kernel.close();
        ledger.close();
        f.clean();
        await pack.close();
      }
    },
    35000,
  );
