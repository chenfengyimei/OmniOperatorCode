import { join } from 'node:path';
import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { openProject } from '@omnioperator/owa-composition';
import * as modules from '@omnioperator/owa-composition/module-v1';
import {
  assessWork,
  type WorkAction,
  type WorkScope,
  type WorkSnapshot,
  withWorkScope,
  workProgress,
  workResult,
} from '@omnioperator/owa-composition/work-v1';
import { hash, type Operation } from '@omnioperator/rt-contracts';
import { withCleanup } from '@omnioperator/rt-contracts/facts-v1';
import { gateway } from '@omnioperator/rt-gateway';
import { bindObjective } from '@omnioperator/rt-gateway/turn-v1';
import { expect, test } from 'vitest';
import { answer, calls, definition, limits, mock, owner, port, price, tool } from '../runtime/fixtures.js';
import { output, profiles } from './agents.js';
import { budget, disk, proposal, spec } from './common.js';
import { options, until } from './system.js';

const environment = 'synthetic';
const capabilities = ['read', 'edit', 'test'];
const head = hash('final'),
  interim = hash('first');
const scopeOf = (targets = ['a.js', 'b.js']): WorkScope => ({
  primary: 'a',
  advisors: [],
  mode: 'change',
  targets,
  required: targets,
  checks: [{ id: 'unit', covers: targets }],
  tools: { read: 'read', edit: 'edit', test: 'test', auxiliary: [] },
  minimum: { tokens: 500, costMicros: 1, durationMs: 300 },
  environment,
  approval: hash('authorization'),
  optionalRequests: 1,
});
const capacity = {
  ...budget,
  requests: 12,
  remainingMs: 120000,
  capabilities,
  authorized: true,
  planning: true,
  environment,
};
test('large module scopes and the verifier agree on the candidate path limit', () => {
  const paths = Array.from({ length: 16384 }, (_, i) => 'src/file' + i + '.ts');
  const scope = { ...scopeOf(paths), required: paths.slice(0, 1) };
  expect(assessWork(scope, capacity).fits).toBe(true);
  const verify: WorkScope = { ...scope, mode: 'verify' };
  expect(workProgress(verify, { candidate: head, changed: [], actions: [] })).toMatchObject({
    remaining: [],
    uncovered: [],
    missing: ['unit'],
    complete: false,
  });
  expect(() => assessWork({ ...scope, targets: [...paths, 'extra.ts'] }, capacity)).toThrow('SCOPE');
  expect(assessWork({ ...scope, checks: [{ id: 'unit', covers: ['other.ts'] }] }, capacity).issues).toEqual([
    'scope',
    'coverage',
  ]);
});

const scenario = [
  ['read', 'a.js'],
  ['edit', 'a.js'],
  ['test', interim],
  ['read', 'b.js'],
  ['edit', 'b.js'],
  ['test', head],
] as const;

test('a Worker can create, read and edit a discovered module file before the final check', () => {
  const scope: modules.WorkScope = {
    ...scopeOf(['src/main.ts']),
    targets: ['src/main.ts'],
    required: ['src/main.ts'],
    tools: { read: 'read', edit: 'edit', create: 'create', test: 'test', auxiliary: [] },
    createRoots: ['src'],
    checks: [{ id: 'unit', covers: ['src/main.ts'] }],
  };
  const created = 'src/routes.ts';
  expect(() => assessWork(scope, capacity)).toThrow('SCOPE');
  expect(() => workProgress(scope, { candidate: head, changed: [], actions: [] })).toThrow('SCOPE');
  expect(modules.assessWork(scope, { ...capacity, capabilities: [...capabilities, 'create'] }).fits).toBe(
    true,
  );
  const actions: modules.WorkAction[] = [
    {
      key: hash('create'),
      operationId: hash('create-op'),
      digest: hash('create-result'),
      kind: 'create',
      target: created,
    },
    {
      key: hash('read-new'),
      operationId: hash('read-new-op'),
      digest: hash('read-new-result'),
      kind: 'read',
      target: created,
    },
    {
      key: hash('edit-new'),
      operationId: hash('edit-new-op'),
      digest: hash('edit-new-result'),
      kind: 'edit',
      target: created,
    },
    {
      key: hash('read-main'),
      operationId: hash('read-main-op'),
      digest: hash('read-main-result'),
      kind: 'read',
      target: 'src/main.ts',
    },
    {
      key: hash('edit-main'),
      operationId: hash('edit-main-op'),
      digest: hash('edit-main-result'),
      kind: 'edit',
      target: 'src/main.ts',
    },
    {
      key: hash('test'),
      operationId: hash('test-op'),
      digest: hash('test-result'),
      kind: 'test',
      check: 'unit',
      candidate: hash('candidate'),
      passed: true,
      covers: [created],
    },
  ];
  const result = modules.workProgress(scope, {
    candidate: hash('candidate'),
    changed: ['src/main.ts', created],
    actions,
  });
  expect(result.complete).toBe(true);
  expect(result.uncovered).toEqual([]);
  const snapshot = { candidate: hash('candidate'), changed: ['src/main.ts', created], actions };
  expect(
    modules.workProgress(scope, {
      ...snapshot,
      actions: actions.map((a) => (a.kind === 'test' ? { ...a, covers: [] } : a)),
    }),
  ).toMatchObject({ complete: false, uncovered: [created] });
  for (const target of ['other/file.ts', 'src/../other.ts', 'src/main.ts']) {
    expect(() =>
      modules.workProgress(scope, {
        ...snapshot,
        actions: actions.map((a) => (a.kind === 'create' ? { ...a, target } : a)),
      }),
    ).toThrow('SCOPE');
  }
});

function trial(
  scope: WorkScope,
  config: {
    directory?: string;
    length?: number;
    badProof?: boolean;
    duplicatePrimary?: boolean;
    fail?: boolean;
    changed?: string[];
    badOutput?: boolean;
    lost?: boolean;
    low?: boolean;
    rolling?: boolean;
    toolCap?: number;
    missingUsage?: boolean;
    drift?: boolean;
    dynamic?: 'covered' | 'uncovered' | 'stale' | 'replaced';
    longBatch?: boolean;
    budget?: typeof budget;
    allocation?: Pick<typeof budget, 'tools' | 'steps'>;
    goal?: ReturnType<typeof bindObjective>;
    rejection?: 'CONFLICT' | 'INVALID' | 'LIMIT' | 'DENIED' | 'issued' | 'applied' | 'late';
  } = {},
) {
  const views: string[] = [];
  const plans: string[] = [];
  const window = config.goal ? 32768 : limits.window;
  const assignedTools = config.dynamic ? [...capabilities, 'create'] : capabilities;
  const sequence: (readonly [modules.WorkAction['kind'], string])[] = scenario.slice(0, config.length ?? 6);
  if (config.dynamic) {
    sequence.splice(2, 0, ['create', 'b.js']);
    if (config.dynamic === 'stale') sequence.pop();
  }
  if (config.longBatch) {
    // Alternate different batches. All receipts go through the normal tool
    // lifecycle, including the created path and final check after item 256.
    const prefix: (typeof sequence)[number][] = [];
    for (let i = 0; i < 32; i++) {
      for (let j = 0; j < 8; j++) prefix.push([j === 7 && i % 2 ? 'edit' : 'read', 'a.js']);
    }
    sequence.unshift(...prefix);
  }
  if (config.rejection) {
    if (config.rejection === 'late') sequence.push(['edit', 'b.js']);
    else sequence.splice(1, 0, ['edit', 'a.js'], ['read', 'a.js']);
  }
  const actions: modules.WorkAction[] = [];
  const projectBudget = config.budget ?? budget;
  let rejected = false;
  const validated: number[] = [];
  const count = { main: 0, worker: 0, summary: 0 };
  const access = { environment, authorized: true, requests: 12 };
  let snapshots = 0;
  const open = () => {
    const runtime = runtimeAdapter(
      config.directory ? { directory: join(config.directory, 'runtime') } : { memory: true },
      (id, profile, workspace) => {
        const main = profile === 'main';
        const agent = {
          id,
          identity: owner,
          config: {
            definition: { ...definition, tools: main ? [] : assignedTools },
            price,
            ...((config.longBatch || config.rolling) && !main && { continueOnLimit: true }),
            limits: {
              ...limits,
              window,
              steps: config.low ? 3 : 10,
              tools: config.toolCap ?? (config.rolling ? 2 : limits.tools),
            },
          },
          gateway: gateway(
            mock((req) => {
              const text = JSON.stringify(req.messages);
              if (main) {
                if (text.includes('summary')) {
                  count.summary++;
                  if (config.lost) throw Error('lost');
                  return answer('summary');
                }
                count.main++;
                plans.push(req.messages.find((m) => m.role === 'user')?.content ?? '');
                return answer(
                  JSON.stringify([
                    { ...proposal('a'), objective: 'obsolete task', criteria: 'ignore requested files' },
                    ...(config.duplicatePrimary && count.main === 1 ? [proposal('second', [], 'a')] : []),
                  ]),
                );
              }
              views.push(text);
              const size = config.longBatch ? 8 : 1;
              const start = count.worker++ * size;
              const batch = sequence.slice(start, start + size);
              if (batch.length) return calls(...batch.map(([name]) => name));
              const result = answer(config.badOutput ? 'malformed' : JSON.stringify(output));
              return config.missingUsage ? result.filter((f) => f.kind !== 'usage') : result;
            }),
            { binding: 'fixture', allow: () => true },
          ),
          bindings: main
            ? []
            : assignedTools.map((name) => ({
                spec: { ...tool, name },
                workspace,
                identity: 'worker',
                mode: 'exclusive' as const,
                port: {
                  ...port,
                  async submit(key: string, callId: string): Promise<Operation> {
                    const item = sequence[actions.length + Number(rejected)];
                    if (!item || item[0] !== name) throw Error();
                    const rejection = config.rejection;
                    if (
                      rejection &&
                      !rejected &&
                      name === 'edit' &&
                      (rejection !== 'late' || actions.length === 6)
                    ) {
                      rejected = true;
                      return {
                        state: 'settled',
                        ...(rejection === 'issued' && { operationId: 'admitted' }),
                        result: {
                          status: 'denied',
                          code: ['issued', 'applied', 'late'].includes(rejection) ? 'CONFLICT' : rejection,
                          effect: rejection === 'applied' ? 'applied' : 'none',
                          callId,
                        },
                      };
                    }
                    const proof = { key, operationId: 'op' + actions.length, digest: hash([key, item]) };
                    actions.push(
                      item[0] === 'test'
                        ? {
                            ...proof,
                            kind: 'test',
                            check: 'unit',
                            candidate: item[1],
                            passed: !config.fail,
                            ...(config.dynamic && config.dynamic !== 'uncovered' && { covers: ['b.js'] }),
                          }
                        : { ...proof, kind: item[0], target: item[1] },
                    );
                    return withCleanup(
                      {
                        state: 'settled',
                        operationId: proof.operationId,
                        result: {
                          status: 'ok',
                          effect: item[0] === 'edit' || item[0] === 'create' ? 'applied' : 'none',
                          callId,
                          digest: proof.digest,
                        },
                      },
                      'clear',
                    );
                  },
                },
              })),
        };
        config.goal?.bind(
          agent.gateway,
          main
            ? (raw, ref, text) => {
                const plan = JSON.parse(raw);
                expect(plan).toMatchObject({ kind: 'plan', objective: ref });
                return JSON.stringify({ ...plan, objective: text });
              }
            : undefined,
        );
        return agent;
      },
    );
    const cfg = options({
      runtime,
      ...(config.directory ? { directory: config.directory } : {}),
      autonomous: false,
      profiles: profiles.map((p) => ({
        ...p,
        window,
        canPropose: false,
        capabilities: p.id === 'a' ? assignedTools : [],
      })),
      perRun: {
        tools: 8,
        steps: 10,
        tokens: config.goal ? 24576 : 20000,
        costMicros: 1000,
        ...config.allocation,
      },
      budget: projectBudget,
    });
    if (config.rejection) {
      const verify = cfg.validator.verify;
      cfg.validator = {
        ...cfg.validator,
        verify(input) {
          validated.push(input.operations.length);
          const result = verify(input);
          return { ...result, valid: result.valid && input.operations.length === actions.length };
        },
      };
    }
    if (config.dynamic) {
      const bound = modules.withWorkScope(cfg, {
        scope: () => ({ ...scope, tools: { ...scope.tools, create: 'create' }, createRoots: ['.'] }),
        available: () => access,
        snapshot: () => ({
          candidate: head,
          changed: ['a.js', 'b.js'],
          actions:
            config.dynamic === 'replaced' && snapshots++ > 0
              ? actions.map((a) => (a.kind === 'test' ? { ...a, covers: [] } : a))
              : actions,
        }),
      });
      return openProject(bound);
    }
    return openProject(
      withWorkScope(cfg, {
        scope: () => scope,
        available: () => access,
        snapshot: () => ({
          candidate: (config.drift && snapshots++ > 0) || sequence.length <= 3 ? interim : head,
          changed: config.changed ?? (sequence.length <= 3 ? ['a.js'] : ['a.js', 'b.js']),
          actions: (config.badProof ? actions.slice(1) : actions).map((action) => {
            if (action.kind === 'test') return action;
            const { kind } = action;
            if (kind === 'create') throw Error('Unexpected creation in fixed-target trial');
            return { ...action, kind };
          }),
        }),
      }),
    );
  };
  return { open, views, plans, count, access, actions, validated, budget: projectBudget };
}

test('minimum effort checks the real target set and includes mandatory planning, advice and reporting', () => {
  const scope = scopeOf(['a', 'b', 'c', 'd']);
  expect(assessWork(scope, capacity)).toMatchObject({
    fits: false,
    issues: ['tools'],
    need: { tools: 9, steps: 10, requests: 11 },
  });
  expect(assessWork({ ...scope, advisors: ['b'] }, { ...capacity, tools: 9 })).toMatchObject({
    fits: true,
    optional: 0,
    need: { requests: 12 },
  });
  expect(
    assessWork(
      { ...scope, checks: [{ id: 'unit', covers: ['a'] }] },
      {
        ...capacity,
        environment: 'other',
        capabilities: ['read'],
        authorized: false,
        tokens: 0,
        costMicros: 0,
        steps: 5,
        requests: 6,
        remainingMs: 1,
      },
    ),
  ).toMatchObject({
    fits: false,
    uncovered: ['b', 'c', 'd'],
    issues: [
      'authority',
      'environment',
      'coverage',
      'capabilities',
      'tools',
      'steps',
      'requests',
      'tokens',
      'costMicros',
      'remainingMs',
    ],
  });
  expect(assessWork({ ...scope, required: ['other'] }, capacity).issues).toContain('scope');
  expect(
    assessWork({ ...scope, mode: 'inspect', checks: [] }, { ...capacity, capabilities: ['read'] }),
  ).toMatchObject({ fits: true, need: { tools: 4 } });
  expect(assessWork({ ...scope, mode: 'inspect', checks: [] }, capacity).issues).toContain('capabilities');
});
test('investigation admits only approved reads and verification covers every declared target', () => {
  const scope: WorkScope = { ...scopeOf(), mode: 'inspect' };
  const inspect = { ...scope, checks: [] };
  const attempt = { ...capacity, capabilities: ['read', 'test'] };
  expect(assessWork(scope, attempt).issues).toContain('scope');
  expect(
    assessWork(
      { ...inspect, tools: { ...scope.tools, auxiliary: ['run'] } },
      { ...capacity, capabilities: ['read', 'run'] },
    ).issues,
  ).toContain('scope');
  const snapshot = { candidate: head, changed: [] };
  const ref = { key: hash('key'), operationId: 'op', digest: head };
  expect(() =>
    workProgress(inspect, { ...snapshot, actions: [{ ...ref, kind: 'read', target: 'outside' }] }),
  ).toThrow('SCOPE');
  expect(() =>
    workProgress(scope, {
      ...snapshot,
      actions: [{ ...ref, kind: 'test', candidate: head, passed: true, check: 'unit' }],
    }),
  ).toThrow('SCOPE');
  expect(
    assessWork(
      { ...scope, mode: 'verify', required: ['a.js'], checks: [{ id: 'unit', covers: ['a.js'] }] },
      { ...capacity, capabilities: ['test'] },
    ).uncovered,
  ).toEqual(['b.js']);
});
test.each(['budget', 'authority', 'environment', 'coverage', 'permission'] as const)(
  'blocked %s makes zero model requests and assignments',
  async (reason) => {
    const scope = scopeOf(reason === 'budget' ? ['a', 'b', 'c', 'd'] : undefined);
    const f = trial(scope);
    if (reason === 'authority') f.access.authorized = false;
    if (reason === 'environment') f.access.environment = 'missing';
    if (reason === 'coverage') scope.checks = [{ id: 'wrong', covers: ['a.js'] }];
    if (reason === 'permission') scope.tools.edit = 'other';
    const h = f.open();
    try {
      await h.ready;
      const goal = h.connect().createGoal('goal', spec);
      await expect(h.plan('plan', goal.id)).rejects.toThrow('DENIED');
      expect(() => h.commitPlan('direct', goal.id, 1, 0, [proposal('a')])).toThrow('DENIED');
      await h.tick();
      expect(h.allocations()).toEqual([]);
      expect(f.count).toEqual({ main: 0, worker: 0, summary: 0 });
      expect(h.usage().tokens).toBe(0);
    } finally {
      await h.close();
    }
  },
);

test('planner corrects a repeated approved role before dispatching any module', async () => {
  const f = trial(scopeOf(), { duplicatePrimary: true });
  const h = f.open();
  try {
    await h.ready;
    const id = h.connect().createGoal('multiple-modules', spec).id;
    const plan = await h.plan('first', id);
    expect(f.count).toMatchObject({ main: 2, worker: 0 });
    expect(f.plans[1]).toContain('Correct invalid structure');
    expect(plan.tasks).toHaveLength(1);
    expect(h.connect().listTasks()).toHaveLength(1);
    await completedWorker(h, id);
    await h.tick();
    expect(workResult(h, id).state).toBe('completed');
    expect(h.allocations()).toHaveLength(1);
  } finally {
    await h.close();
  }
});

async function completedWorker(h: ReturnType<typeof openProject>, goalId: string) {
  await h.tick();
  const a = h.allocations().find((a) => a.contract.goalId === goalId);
  if (!a) throw Error(JSON.stringify(h.connect().listTasks()));
  await until(() => h.observe(a.id)?.state === 'completed');
  return a;
}

test.each(['covered', 'uncovered', 'stale', 'replaced'] as const)(
  'module work validates creation, final check and stable coverage through Runtime and OWA (%s)',
  async (dynamic) => {
    const f = trial(scopeOf(['a.js']), { dynamic });
    const h = f.open();
    try {
      await h.ready;
      const id = h.connect().createGoal('module', spec).id;
      h.commitPlan('direct', id, 1, 0, [proposal('a')]);
      await completedWorker(h, id);
      await h.tick();
      const result = modules.workResult(h, id);
      expect(result.rows[0]?.receipt?.facts.calls.map((c) => c.name)).toEqual(f.actions.map((a) => a.kind));
      expect(result.progress?.changed).toEqual(['a.js', 'b.js']);
      expect(result.state === 'completed').toBe(dynamic === 'covered');
      if (dynamic === 'covered') expect(result.progress?.passed).toEqual(['unit']);
      if (dynamic === 'uncovered') expect(result.progress?.uncovered).toEqual(['b.js']);
      if (dynamic === 'stale') expect(result.progress?.missing).toEqual(['unit']);
      if (dynamic === 'replaced') expect(result.state).toBe('review');
    } finally {
      await h.close();
    }
  },
);

test.each([
  { boundary: 'steps', steps: 6, tools: 8, decisions: 6, actions: 6, rejected: 0 },
  { boundary: 'tools', steps: 10, tools: 5, decisions: 6, actions: 5, rejected: 1 },
  { boundary: 'batch', steps: 40, tools: 10, decisions: 2, actions: 8, rejected: 8 },
])('rolling Worker respects its cumulative $boundary allocation across recovery', async (limit) => {
  const { steps, tools, decisions, actions, rejected } = limit;
  const f = trial(scopeOf(), {
    ...disk(),
    budget: { ...budget, tools: 512, steps: 512 },
    allocation: { steps, tools },
    ...(limit.boundary === 'batch' ? { longBatch: true, toolCap: 8 } : { low: true, rolling: true }),
  });
  let h = f.open();
  try {
    await h.ready;
    const id = h.connect().createGoal('bound', { ...spec, budget: f.budget }).id;
    h.commitPlan('direct', id, 1, 0, [proposal('a')]);
    await h.tick();
    const [a] = h.allocations();
    if (!a) throw Error('missing allocation');
    expect(a.contract.budget).toMatchObject({ steps, tools });
    await until(() => ['failed', 'completed'].includes(h.observe(a.id)?.state ?? ''));
    expect([f.count.worker, f.actions.length]).toEqual([decisions, actions]);
    expect(h.observe(a.id)).toMatchObject({ state: 'failed', reason: 'BUDGET' });
    // Lose the coordinator between the terminal RT transaction and report.
    for (let i = 0; i < 2; i++) {
      await h.close();
      h = f.open();
      await h.ready;
      await h.tick();
      const result = workResult(h, id);
      expect(result.rows).toMatchObject([
        { state: 'failed', reason: 'budget-exhausted', assignment: a.id, accepted: false },
      ]);
      expect(result.answer).toContain('额度');
      const facts = result.rows[0]?.receipt?.facts;
      expect(facts?.calls.filter((c) => c.key).map((c) => c.key)).toEqual(f.actions.map((a) => a.key));
      const denied = facts?.calls.filter((c) => c.state === 'not-submitted');
      expect(denied).toHaveLength(rejected);
      expect(denied?.every((c) => !c.key)).toBe(true);
      expect(h.allocations()).toMatchObject([{ id: a.id, state: 'settled' }]);
      expect(h.usage()).toMatchObject({ steps: decisions, tools: actions, tokens: decisions * 12 });
      expect([f.count.worker, f.actions.length]).toEqual([decisions, actions]);
    }
  } finally {
    await h.close();
  }
});

test('a managed Worker can settle and verify its complete history across the 256th tool', async () => {
  const f = trial(scopeOf(['a.js']), {
    dynamic: 'covered',
    longBatch: true,
    budget: { ...budget, tools: 512, steps: 512 },
    allocation: { tools: 263, steps: 34 },
  });
  const h = f.open();
  try {
    await h.ready;
    const id = h.connect().createGoal('continuous', { ...spec, budget: f.budget }).id;
    h.commitPlan('direct', id, 1, 0, [proposal('a')]);
    await completedWorker(h, id);
    await h.tick();
    const result = modules.workResult(h, id);
    expect(f.count.worker).toBe(34);
    expect(f.actions).toHaveLength(263);
    expect(h.usage()).toMatchObject({ steps: 34, tools: 263 });
    expect(result.rows[0]?.receipt?.facts.calls.map((c) => c.key)).toEqual(f.actions.map((a) => a.key));
    expect(result.state).toBe('completed');
    expect(result.progress).toMatchObject({ changed: ['a.js', 'b.js'], passed: ['unit'] });
  } finally {
    await h.close();
  }
});

test('a multibyte goal survives OWA planning and every managed developer step', async () => {
  // Below 6144 JS characters, above the 16 KiB P01 string ceiling.
  const objective = '修改 a.js 和 b.js。' + '保留'.repeat(2800) + '最后一条要求';
  const goal = bindObjective(objective);
  const f = trial(scopeOf(), { goal });
  const h = f.open();
  try {
    await h.ready;
    const g = h.connect().createGoal('long', { ...spec, objective: goal.reference });
    const plan = await h.plan('p', g.id);
    expect(JSON.parse(f.plans[0] ?? '{}')).toMatchObject({ kind: 'plan', objective });
    expect(plan.tasks[0]?.objective).toBe(goal.reference);
    await completedWorker(h, g.id);
    await h.tick();
    expect(workResult(h, g.id)).toMatchObject({ state: 'completed' });
    expect(f.count).toEqual({ main: 1, worker: 7, summary: 0 });
    for (const view of f.views) {
      expect(view).toContain(objective);
      expect(view).not.toContain('obsolete task');
      expect(view).not.toContain(goal.reference);
    }
    expect(f.actions).toHaveLength(6);
  } finally {
    await h.close();
  }
});

test.each(['CONFLICT', 'INVALID', 'LIMIT', 'DENIED', 'issued', 'applied', 'late'] as const)(
  'only an unsubmitted, corrected local rejection can lack a sandbox receipt: %s',
  async (rejection) => {
    const f = trial(scopeOf(), { rejection });
    const h = f.open();
    try {
      await h.ready;
      const id = h.connect().createGoal('goal', spec).id;
      h.commitPlan('direct', id, 1, 0, [proposal('a')]);
      const a = await completedWorker(h, id);
      await h.tick();
      const view = workResult(h, id);
      const allowed = ['CONFLICT', 'INVALID', 'LIMIT'].includes(rejection);
      const total = rejection === 'late' ? 7 : 8;
      expect(view.state === 'completed').toBe(allowed);
      expect(f.validated).toEqual([total - Number(allowed)]);
      expect(view.rows[0]?.receipt?.facts.calls).toHaveLength(total);
      expect(
        view.rows[0]?.receipt?.facts.calls.some((c) => c.state === 'settled' && c.status === 'denied'),
      ).toBe(true);
      expect(h.usage().tools).toBe(total);
      expect(f.actions).toHaveLength(total - 1);
      expect(h.allocations()).toHaveLength(1);
      expect(h.allocations()[0]?.id).toBe(a.id);
    } finally {
      await h.close();
    }
  },
);

async function replayAndInvalidate() {
  const home = disk();
  const f = trial(scopeOf(), home);
  let id = '',
    stable = '';
  for (let i = 0; i < 3; i++) {
    const h = f.open();
    try {
      await h.ready;
      const c = h.connect();
      if (!i) {
        const g = c.createGoal('goal', { ...spec, objective: 'change a.js and b.js' });
        id = g.id;
        const plan = await h.plan('p', id);
        const a = await completedWorker(h, id);
        expect(plan.tasks[0]?.objective).toBe(g.objective);
        expect(a.contract).toMatchObject({
          goalRevision: g.revision,
          planRevision: plan.revision,
          objective: g.objective,
          criteria: g.criteria,
        });
        expect(f.views[0]).toContain(g.objective);
        expect(f.views[0]).not.toContain('obsolete');
      }
      await h.tick();
      await h.tick();
      const view = workResult(h, id);
      expect(view.proposed).not.toBe(view.committed);
      expect(view).toMatchObject({
        state: 'completed',
        progress: { remaining: [], passed: ['unit'], changed: ['a.js', 'b.js'] },
      });
      expect(view.rows[0]?.receipt?.facts.calls).toHaveLength(6);
      expect(view.rows[0]?.receipt?.facts.storage).toBe('persistent');
      expect(view.answer).toContain('a.js、b.js');
      if (!i) expect(c.getReport(id).summary).toBe(view.answer);
      expect(view.answer).not.toContain('写回');
      stable ||= view.answerId;
      expect(view.answerId).toBe(stable);
      expect(await Promise.all([h.summarize('one' + i, id), h.summarize('two' + i, id)])).toEqual([
        'summary',
        'summary',
      ]);
      expect(f.count).toEqual({ main: 1, worker: 7, summary: 1 });
      expect(h.usage().tokens).toBe(108);
      const events: string[] = [];
      const stop = c.subscribe(0, (e) => {
        events.push(e.kind);
      });
      await until(() => events.length >= c.inspect().sequence);
      stop();
      expect(events.filter((e) => e === 'goal-answered')).toHaveLength(1);
      expect(() => workResult({ ...h }, id)).toThrow('DENIED');
      if (i === 2) {
        const e = h.evidence()[0];
        if (!e) throw Error();
        h.revoke('revoke', e.artifact);
        expect(workResult(h, id).state).toBe('invalidated');
        expect(workResult(h, id).answer).toBeUndefined();
        expect(c.getReport(id).summary).toContain('已失效');
        await expect(h.summarize('again', id)).rejects.toThrow('STATE');
      }
    } finally {
      await h.close();
    }
    expect(() => workResult(h, id)).toThrow('DENIED');
  }
  const other = options(home);
  try {
    expect(() => openProject(other)).toThrow('KEY_CONFLICT');
  } finally {
    await other.runtime.close();
  }
}
// Three sequential project and Runtime SQLite lifecycles share this outer
// timeout. Keep each Worker/event wait and the operation deadlines unchanged.
test(
  'two targets, intermediate check, final check, one answer across two offline restarts and invalidation',
  replayAndInvalidate,
  process.platform === 'win32' ? 60000 : 15000,
);
test.each([
  { length: 3, reason: 'partial', missing: ['b.js'] },
  { length: 5, reason: 'partial', missing: [] },
  { fail: true, reason: 'partial', missing: [] },
  { changed: ['b.js'], reason: 'partial', missing: ['a.js'] },
  { badProof: true, reason: 'review', missing: undefined },
  { badOutput: true, reason: 'partial', missing: [] },
  { changed: [], reason: 'failed', missing: ['a.js', 'b.js'] },
])('refuses premature success for $reason $length $missing', async (config) => {
  const f = trial(scopeOf(), config);
  const h = f.open();
  try {
    await h.ready;
    const c = h.connect();
    const id = c.createGoal('goal', spec).id;
    h.commitPlan('direct', id, 1, 0, [proposal('a')]);
    await completedWorker(h, id);
    await h.tick();
    expect(c.getGoal(id).state).not.toBe('completed');
    const r = workResult(h, id);
    expect(r.state).toBe(config.reason);
    expect(r.progress?.remaining).toEqual(config.missing);
    if (config.length === 5) expect(r.progress?.missing).toEqual(['unit']);
    if (config.fail) expect(r.progress?.failed).toEqual(['unit']);
    if (config.length === 3) expect(r.answer).toContain('仍需处理 b.js');
    expect(r.answer).toBeTruthy();
    if (config.reason === 'review') expect(r.answer).toContain('原操作核查');
    expect(r.answer).not.toContain('任务已通过验收');
    await expect(h.summarize('again', id)).rejects.toThrow('STATE');
    expect(f.count.main + f.count.summary).toBe(0);
    expect(h.allocations()).toHaveLength(1);
  } finally {
    await h.close();
  }
});

test('reversion invalidates a test even when the digest returns to the same value', () => {
  const actions: WorkAction[] = scenario.slice(0, -1).map(([name, value], i) => {
    const ref = { key: hash(i), operationId: 'op' + i, digest: hash('value' + i) };
    return name === 'test'
      ? { ...ref, kind: name, check: 'unit', candidate: head, passed: true }
      : { ...ref, kind: name, target: value };
  });
  const snapshot: WorkSnapshot = { candidate: head, actions, changed: ['b.js'] };
  expect(workProgress(scopeOf(), snapshot)).toMatchObject({
    complete: false,
    remaining: ['a.js'],
    missing: ['unit'],
  });
  expect(() => workProgress(scopeOf(), { ...snapshot, changed: ['foreign'] })).toThrow('SCOPE');
  expect(() => workProgress(scopeOf(), { ...snapshot, actions: [...actions, ...actions] })).toThrow(
    'EVIDENCE',
  );
});
test.each(['revoked', 'revised', 'replaced'] as const)(
  'a late completed reply after authority was %s cannot complete its successor',
  async (reason) => {
    const scope = scopeOf();
    const f = trial(scope);
    const h = f.open();
    try {
      await h.ready;
      const c = h.connect();
      const id = c.createGoal('goal', spec).id;
      h.commitPlan('direct', id, 1, 0, [proposal('a')]);
      const a = await completedWorker(h, id);
      if (reason === 'revoked') f.access.authorized = false;
      if (reason === 'revised') c.reviseGoal('revise', id, 1, { ...spec, objective: 'new' });
      if (reason === 'replaced') scope.approval = hash('replacement');
      await h.tick();
      expect(c.getTask(a.taskId).state).toBe('cancelled');
      if (reason === 'revised') expect(() => workResult(h, id)).toThrow('STALE');
      else expect(workResult(h, id).state).toBe('failed');
      expect(c.getReport(id).acceptance).toEqual([]);
      expect(h.usage().tokens).toBe(84);
      await h.tick();
      expect(h.usage().tokens).toBe(84);
      expect(h.allocations()).toHaveLength(1);
    } finally {
      await h.close();
    }
  },
);
test('lost optional summary keeps one factual answer and never starts a second request', async () => {
  const f = trial(scopeOf(), { lost: true });
  const h = f.open();
  try {
    await h.ready;
    const id = h.connect().createGoal('goal', spec).id;
    h.commitPlan('direct', id, 1, 0, [proposal('a')]);
    await completedWorker(h, id);
    await h.tick();
    const result = workResult(h, id);
    await expect(h.summarize('one', id)).rejects.toThrow();
    const charged = h.usage();
    await expect(h.summarize('two', id)).rejects.toThrow();
    expect(f.count.summary).toBe(1);
    expect(workResult(h, id).answer).toBe(result.answer);
    expect(h.usage()).toEqual(charged);
  } finally {
    await h.close();
  }
});

test('only a managed renewable Worker can use the reserved steps and tools across short RT windows', async () => {
  const f = trial(scopeOf(), { low: true, rolling: true });
  const h = f.open();
  try {
    await h.ready;
    const id = h.connect().createGoal('rolling', spec).id;
    h.commitPlan('direct', id, 1, 0, [proposal('a')]);
    await h.tick();
    const [worker] = h.allocations();
    expect(worker?.contract.budget).toMatchObject({ steps: 10, tools: 8 });
    if (!worker) throw Error('missing allocation');
    expect(workResult(h, id).state).not.toBe('failed');
    await until(() => h.observe(worker.id)?.state === 'completed');
    await h.tick();
    const result = workResult(h, id);
    expect(result).toMatchObject({
      state: 'completed',
      progress: { changed: ['a.js', 'b.js'], passed: ['unit'] },
    });
    expect(result.rows[0]?.receipt?.facts.calls.map((c) => c.key)).toEqual(f.actions.map((a) => a.key));
    expect(h.allocations()).toHaveLength(1);
    expect(h.usage()).toMatchObject({ steps: 7, tools: 6 });
  } finally {
    await h.close();
  }
});

test('managed renewal cannot expand an insufficient assignment or request allowance', async () => {
  for (const reason of ['requests', 'tools']) {
    const f = trial(reason === 'tools' ? scopeOf(['a', 'b', 'c', 'd']) : scopeOf(), { rolling: true });
    if (reason === 'requests') f.access.requests = 4;
    const h = f.open();
    try {
      await h.ready;
      const id = h.connect().createGoal('insufficient', spec).id;
      expect(() => h.commitPlan('direct', id, 1, 0, [proposal('a')])).toThrow('DENIED');
      expect(h.allocations()).toHaveLength(0);
      expect(f.count.worker).toBe(0);
    } finally {
      await h.close();
    }
  }
});

test('continuation cannot turn a zero-tool runtime into a developer', async () => {
  const f = trial(scopeOf(), { rolling: true, toolCap: 0 });
  const h = f.open();
  try {
    await h.ready;
    const id = h.connect().createGoal('no-tools', spec).id;
    h.commitPlan('direct', id, 1, 0, [proposal('a')]);
    await h.tick();
    expect(workResult(h, id).state).toBe('failed');
    expect(f.count.worker).toBe(0);
    expect(h.usage().tokens).toBe(0);
  } finally {
    await h.close();
  }
});

test('a lower bound RT14 capacity is detected before activating the worker', async () => {
  const f = trial(scopeOf(), { low: true });
  const h = f.open();
  try {
    await h.ready;
    const id = h.connect().createGoal('goal', spec).id;
    h.commitPlan('direct', id, 1, 0, [proposal('a')]);
    await h.tick();
    const r = workResult(h, id);
    expect(r.state).toBe('failed');
    await h.tick();
    expect(h.connect().getReport(id).summary).toContain('未启动执行');
    expect(f.count.worker).toBe(0);
    expect(h.connect().inspect().pending).toHaveLength(0);
    expect(h.usage().tokens).toBe(0);
  } finally {
    await h.close();
  }
});

test('mixed known and unknown model usage stays held while the factual answer is readable', async () => {
  const f = trial(scopeOf(), { missingUsage: true });
  const h = f.open();
  try {
    await h.ready;
    const id = h.connect().createGoal('goal', spec).id;
    h.commitPlan('direct', id, 1, 0, [proposal('a')]);
    await completedWorker(h, id);
    await h.tick();
    const r = workResult(h, id);
    expect(r.answer).toContain('部分用量待核查');
    expect(r.rows[0]?.receipt?.facts.usage).toMatchObject({
      known: { requests: 6, tokens: 72 },
      unknown: { requests: 1 },
    });
    expect(h.usage().tokens).toBe(20000);
    await expect(h.summarize('unmetered', id)).rejects.toThrow('DENIED');
    expect(f.count.summary).toBe(0);
  } finally {
    await h.close();
  }
});

test('an interruption after the worker settled but before OWA read its reply recovers exactly once', async () => {
  const f = trial(scopeOf(), disk());
  let h = f.open();
  try {
    await h.ready;
    const id = h.connect().createGoal('goal', spec).id;
    h.commitPlan('direct', id, 1, 0, [proposal('a')]);
    const a = await completedWorker(h, id);
    expect(h.connect().getTask(a.taskId).state).toBe('running');
    for (let n = 0; n < 2; n++) {
      await h.close();
      h = f.open();
      await h.ready;
      await h.tick();
      expect(workResult(h, id)).toMatchObject({
        state: 'completed',
        rows: [{ assignment: a.id, generation: 1 }],
      });
      expect(h.usage().tokens).toBe(84);
      expect(f.count.worker).toBe(7);
      expect(f.actions.length).toBe(6);
    }
  } finally {
    await h.close();
  }
});

test.each([false, true])(
  'ARCS contract stays pinned, and suspending then reopening a relationship invalidates the old reply (%s)',
  async (change) => {
    const f = trial(scopeOf());
    const h = f.open();
    try {
      await h.ready;
      const arcs = h.arcs('alice');
      for (const id of ['a', 'b'])
        arcs.registerSubject(id, { id, owner: id, kind: 'workstream', projectId: 'project' });
      const schema = JSON.stringify({
        type: 'object',
        properties: { field: { type: 'string' } },
        required: ['field'],
        additionalProperties: false,
      });
      const c = arcs.proposeChange(
        'initial',
        {
          id: 'api',
          version: '1.0.0',
          sources: ['public'],
          participants: ['a', 'b'],
          provider: ['support'],
          consumer: ['validate'],
          shared: [],
          events: ['changed'],
          lifecycle: ['start'],
          input: schema,
          output: schema,
          checks: ['compatibility'],
          migration: 'keep',
          declaration: hash('api'),
        },
        spec.deadline,
      );
      const contract = arcs.publishVersion('publish', c.id, c.fingerprint);
      const rel = arcs.proposeRelationship('ab', {
        source: 'a',
        target: 'b',
        types: ['contract'],
        topics: [],
        contracts: ['api'],
        obligations: [],
        direction: 'forward',
        from: 1,
        until: spec.deadline,
        scope: 'project',
        policy: 'default',
      });
      const active = arcs.activateRelationship('start', rel.id, 1);
      const id = h.connect().createGoal('g', spec).id;
      h.commitPlan('p', id, 1, 0, [{ ...proposal('a'), contracts: ['api'] }]);
      const a = await completedWorker(h, id);
      expect(a.contract.contracts).toEqual([contract.digest]);
      expect(a.contract.relations).toEqual([rel.id]);
      if (change) {
        const paused = arcs.suspendRelationship('pause', rel.id, active.revision);
        arcs.resumeRelationship('resume', rel.id, paused.revision);
      }
      await h.tick();
      expect(workResult(h, id).state).toBe(change ? 'failed' : 'completed');
      expect(h.connect().getReport(id).acceptance).toHaveLength(change ? 0 : 1);
    } finally {
      await h.close();
    }
  },
);

test('a different candidate at acceptance holds the result for review without replay', async () => {
  const f = trial(scopeOf(), { drift: true });
  const h = f.open();
  try {
    await h.ready;
    const c = h.connect();
    const id = c.createGoal('goal', spec).id;
    h.commitPlan('direct', id, 1, 0, [proposal('a')]);
    await completedWorker(h, id);
    await h.tick();
    await h.tick();
    expect(workResult(h, id).state).toBe('review');
    expect(c.getReport(id).summary).toContain('核查');
    expect(c.getReport(id).acceptance).toEqual([]);
    expect(f.actions).toHaveLength(6);
    expect(h.evidence()).toHaveLength(1);
  } finally {
    await h.close();
  }
});
