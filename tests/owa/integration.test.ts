import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { openProject } from '@omnioperator/owa-composition';
import { withWorkScope, workResult } from '@omnioperator/owa-composition/work-v1';
import { runtimeAdapter, bindKernel } from '@omnioperator/owa-adapters';
import { gateway } from '@omnioperator/rt-gateway';
import { hash } from '@omnioperator/rt-contracts';
import { chat } from '@omnioperator/rt-providers';
import { fixture, real } from '../integration/isolated-fixture.js';
import { enabled } from '../isolation/container-fixture.js';
import { unwrap } from '../sandbox/fixtures.js';
import { answer, calls, definition, price, limits, owner, mock } from '../runtime/fixtures.js';
import { serve, sse } from '../runtime/http.js';
import { proposal, spec } from './common.js';
import { cap, profiles, output } from './agents.js';
import { options, until } from './system.js';
it.skipIf(!real)(
  'A E Main SSE plan, concurrent real authorized read and write, independent evidence',
  async () => {
    const read = await fixture('read'),
      write = await fixture();
    const server = await serve((req, res) => {
      const tool = req.tools?.[0]?.function.name;
      if (!tool) return sse(res, answer(JSON.stringify([proposal('a'), proposal('b')])));
      return sse(res, req.messages.at(-1)?.role === 'tool' ? answer(JSON.stringify(output)) : calls(tool));
    });
    try {
      const left = await read.start(),
        right = await write.start();
      try {
        const bindings = [left, right].map((h, i) => {
          const name = i ? 'write' : 'read';
          return bindKernel({
            client: h.client,
            grantId: h.grant.id,
            request: h.request('template'),
            name,
            description: 'Controlled sample',
            workspace: name,
            mode: i ? 'exclusive' : 'read',
          });
        });
        const rt = runtimeAdapter({ memory: true, maxWorkers: 3 }, (id, profile) => {
          const binding = profile === 'main' ? undefined : bindings[profile === 'a' ? 0 : 1];
          return {
            id,
            identity: owner,
            config: {
              definition: { ...definition, tools: binding ? [binding.spec.name] : [] },
              price,
              limits,
            },
            gateway: gateway(chat({ model: 'fixture', base: server.base, local: true }), {
              binding: 'local',
              allow: (req) => req.messages.every((m) => !m.content.includes('private sentinel')),
            }),
            bindings: binding ? [binding] : [],
          };
        });
        const p = openProject(
          options({
            runtime: rt,
            profiles: profiles.slice(0, 2).map((v, i) => ({
              ...v,
              workspace: i ? 'write' : 'read',
              capabilities: [i ? 'write' : 'read'],
            })),
            perRun: { ...cap, tools: 1 },
            validator: {
              id: 'isolation',
              version: '1.0.0',
              author: 'reviewer',
              environment: enabled ? 'linux' : 'macos',
              verify: ({ task, operations }) => {
                const proof = unwrap((task.profile === 'a' ? read : write).journal.load()).at(-1)?.evidence;
                const op = operations[0];
                return {
                  valid:
                    !!proof?.stopped &&
                    op?.result?.digest === proof.resultDigest &&
                    op?.result?.status === 'ok' &&
                    (task.profile === 'a' || op.result.effect === 'applied'),
                  content: JSON.stringify({ operation: op?.operationId, result: proof?.resultDigest }),
                  visibility: [],
                  ttl: 60000,
                };
              },
            },
          }),
        );
        try {
          const c = p.connect(),
            g = c.createGoal('g', spec);
          await p.plan('plan', g.id);
          await until(
            () => c.listTasks(g.id).filter((t) => t.state === 'waiting-approval').length === 2,
            18000,
          );
          expect(write.written()).toBe(false);
          expect(await c.submit('status', { kind: 'status', text: 'progress', target: g.id })).toContain(
            'waiting-approval',
          );
          for (const [i, h] of [left, right].entries()) {
            const t = c.listTasks().find((t) => t.profile === (i ? 'b' : 'a'));
            const id = p.observe(t?.assignment ?? '')?.operations[0]?.operationId;
            if (!id || !t) throw Error('missing operation');
            await h.approve(await h.get(id));
            await h.completed(id);
            await until(() => c.getTask(t.id).state === 'completed', 15000);
            if (!i) expect(write.written()).toBe(false);
          }
          expect(c.getReport(g.id).acceptance).toHaveLength(2);
          expect(c.getGoal(g.id).state).toBe('completed');
          expect(read.written()).toBe(false);
          expect(write.written()).toBe(true);
          if (enabled) expect(readFileSync(write.report, 'utf8')).toBe('1');
          expect(server.seen).toHaveLength(5);
          expect(server.seen[0]?.tools).toBeUndefined();
        } finally {
          await p.close();
        }
      } finally {
        await left.close();
        await right.close();
      }
    } finally {
      server.close();
      read.clean();
      write.clean();
    }
  },
  60000,
);

it.skipIf(!real)(
  'a scoped investigation reports only an approved, stopped, read-only isolation operation',
  async () => {
    const sample = await fixture('read');
    try {
      const kernel = await sample.start();
      try {
        const binding = bindKernel({
          client: kernel.client,
          grantId: kernel.grant.id,
          request: kernel.request('template'),
          name: 'read',
          description: 'Read fixed input',
          workspace: 'wsa',
          mode: 'read',
        });
        const runtime = runtimeAdapter({ memory: true }, (id, role) => {
          const main = role === 'main';
          return {
            id,
            identity: owner,
            config: { definition: { ...definition, tools: main ? [] : ['read'] }, price, limits },
            bindings: main ? [] : [binding],
            gateway: gateway(
              mock((req) =>
                main
                  ? answer(JSON.stringify([proposal('a')]))
                  : req.messages.at(-1)?.role === 'tool'
                    ? answer(JSON.stringify(output))
                    : calls('read'),
              ),
              { binding: 'readonly', allow: () => true },
            ),
          };
        });
        const environment = sample.plan.source.kind;
        const evidence = () => unwrap(sample.journal.load()).at(-1)?.evidence;
        let key = '';
        const p = openProject(
          withWorkScope(
            options({
              runtime,
              profiles: profiles
                .slice(0, 1)
                .map((v) => ({ ...v, capabilities: ['read'], canPropose: false })),
              perRun: { ...cap, tools: 1 },
              validator: {
                id: 'isolation',
                author: 'reviewer',
                version: '1.0.0',
                environment,
                verify({ operations }) {
                  const proof = evidence();
                  return {
                    valid:
                      !!proof?.stopped &&
                      operations.length === 1 &&
                      operations[0]?.key === key &&
                      operations[0].operationId === proof.attempt.operationId &&
                      operations[0].result?.effect === 'none' &&
                      operations[0].result.digest === proof.resultDigest,
                    content: JSON.stringify({ key }),
                    visibility: [],
                    ttl: 60000,
                  };
                },
              },
            }),
            {
              scope: () => ({
                mode: 'inspect',
                primary: 'a',
                advisors: [],
                environment,
                targets: ['sample'],
                required: ['sample'],
                checks: [],
                approval: hash([kernel.grant.id, kernel.request('template')]),
                minimum: { tokens: 1, costMicros: 1, durationMs: 1 },
                optionalRequests: 0,
                tools: { read: 'read', edit: 'edit', test: 'test', auxiliary: [] },
              }),
              available: () => ({ authorized: true, environment, requests: 3 }),
              snapshot() {
                const proof = evidence();
                if (!proof?.stopped || !proof.resultDigest) throw Error();
                return {
                  candidate: sample.plan.inputDigest,
                  changed: [],
                  actions: [
                    {
                      kind: 'read',
                      target: 'sample',
                      key,
                      operationId: proof.attempt.operationId,
                      digest: proof.resultDigest,
                    },
                  ],
                };
              },
            },
          ),
        );
        try {
          await p.ready;
          const client = p.connect();
          const id = client.createGoal('g', { ...spec, objective: 'inspect sample' }).id;
          await p.plan('plan', id);
          await until(() => client.listTasks(id)[0]?.state === 'waiting-approval', 15000);
          const op = p.observe(client.listTasks(id)[0]?.assignment ?? '')?.operations[0];
          if (!op?.operationId) throw Error();
          key = op.key;
          expect(client.getReport(id).summary).toBeUndefined();
          await kernel.approve(await kernel.get(op.operationId));
          await until(() => client.getGoal(id).state === 'completed', 15000);
          const result = workResult(p, id);
          expect(result).toMatchObject({
            state: 'completed',
            progress: { observed: ['sample'], changed: [] },
          });
          expect(result.rows[0]?.receipt?.facts.calls).toMatchObject([
            { key, operationId: op.operationId, cleanup: 'clear', effect: 'none' },
          ]);
          expect(client.getReport(id).summary).toContain('已读取 sample');
          expect(sample.written()).toBe(false);
          const frames = unwrap(sample.journal.load());
          expect(frames.map((f) => f.environment.state)).toEqual([
            'creating',
            'ready',
            'running',
            'stopping',
            'destroyed',
          ]);
          expect(new Set(frames.map((f) => f.environment.attempt.operationId))).toEqual(
            new Set([op.operationId]),
          );
        } finally {
          await p.close();
        }
      } finally {
        await kernel.close();
      }
    } finally {
      sample.clean();
    }
  },
  40000,
);
