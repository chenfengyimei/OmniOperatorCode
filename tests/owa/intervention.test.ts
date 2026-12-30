import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { openProject } from '@omnioperator/owa-composition';
import { control } from '@omnioperator/owa-composition/control-v1';
import { gateway } from '@omnioperator/rt-gateway';
import { expect, it } from 'vitest';
import { answer, definition, limits, mock, owner, price } from '../runtime/fixtures.js';
import { agents, cap, output, profiles } from './agents.js';
import { budget, disk, proposal, spec } from './common.js';
import { options, until } from './system.js';

function worker() {
  return runtimeAdapter({ memory: true }, (id, profile) => ({
    id,
    config: { definition, limits, price },
    bindings: [],
    identity: owner,
    gateway: gateway(
      mock(async (_, signal) => {
        if (profile === 'a' && !signal.aborted)
          await new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }));
        return answer(JSON.stringify(output));
      }),
      { binding: 'transfer', allow: () => true },
    ),
  }));
}
for (const cut of [
  'complete',
  'busy',
  'disconnect',
  'stale',
  'other',
  'not-stopped',
  'not-revoked',
  'unsettled',
  'no-permission',
] as const)
  it('D F14 F15 WF25–26 takeover requires all proofs, boundary=' + cut, async () => {
    let attempts = 0;
    const p = openProject(
      options({
        runtime: worker(),
        transfer: async (a) => {
          attempts++;
          if (cut === 'disconnect') throw Error('DISCONNECTED');
          return {
            assignmentId: cut === 'other' ? 'unknown-assignment' : a.id,
            generation: a.generation + (cut === 'stale' ? 1 : 0),
            revoked: cut !== 'not-revoked',
            stopped: cut !== 'not-stopped',
            effectsSettled: cut !== 'unsettled',
            workspaceFree: cut !== 'busy',
            replacementGranted: cut !== 'no-permission',
          };
        },
      }),
    );
    try {
      const client = p.connect(),
        g = client.createGoal('g', spec);
      p.commitPlan('p', g.id, 1, 0, [proposal('a')]);
      await until(() => client.listTasks()[0]?.state === 'running');
      const t = client.listTasks()[0];
      if (!t) throw Error();
      const assist = client.requestIntervention('help', t.id, t.revision, 'assist', 'inspect');
      expect(client.getTask(t.id).assignment).toBe(t.assignment);
      const i = client.requestIntervention('move', t.id, t.revision, 'takeover', 'replace', assist.id);
      expect(() => client.requestIntervention('again', t.id, t.revision, 'assist', 'nested', i.id)).toThrow(
        'DEPTH',
      );
      for (const state of ['evaluating', 'approved', 'assigned', 'running'] as const)
        p.intervention.change(state, i.id, state, 'b');
      if (cut !== 'complete') {
        await expect(p.intervention.takeover(i.id, 'b')).rejects.toThrow(
          cut === 'disconnect' ? 'DISCONNECTED' : 'HOLD',
        );
        await p.tick();
        await p.tick();
        expect(p.allocations()).toHaveLength(1);
        expect(client.getTask(t.id)).toMatchObject({ assignment: t.assignment, generation: 1, profile: 'a' });
        expect(attempts).toBe(1);
        expect(p.evidence()).toEqual([]);
      } else {
        const packet = await p.intervention.takeover(i.id, 'b');
        expect(packet.previous).toBe(t.assignment);
        p.intervention.change('verify', i.id, 'verifying');
        p.intervention.change('resolve', i.id, 'resolved', undefined, packet.digest);
        await until(() => client.getTask(t.id).state === 'completed');
        expect(client.getTask(t.id)).toMatchObject({ generation: 2, profile: 'b' });
        expect(
          p
            .allocations()
            .map((x) => x.state)
            .sort(),
        ).toEqual(['cancelled', 'settled']);
      }
    } finally {
      await p.close();
    }
  });
// The hosted Windows suite allows 45 s per case. Leave 15 s for both
// reopens after the child loads Node, opens two stores and flushes the cut.
const cutTimeout = process.platform === 'win32' && process.env['GITHUB_ACTIONS'] === 'true' ? 30000 : 10000;
for (const phase of ['before', 'after'] as const)
  it('WF25–26 stop ' + phase + ' durable handoff and reopen twice', async () => {
    const home = disk();
    const settings = { ...home, profiles, budget, perRun: cap };
    const child = spawnSync(process.execPath, [resolve('tests/owa/handoff-cut.mjs')], {
      input: JSON.stringify({ phase, settings, spec, proposal: proposal('a') }),
      encoding: 'utf8',
      timeout: cutTimeout,
      windowsHide: true,
    });
    expect(child.error, child.stderr).toBeUndefined();
    if (process.platform === 'win32') {
      expect(child.status, child.stderr).not.toBeNull();
      expect(child.status, child.stderr).not.toBe(0);
    } else expect(child.signal, child.stderr).toBe('SIGKILL');
    const cut = JSON.parse(readFileSync(join(home.directory, 'cut.json'), 'utf8')) as {
      phase: string;
      task: string;
      assignment: string;
      intervention: string;
      packet?: unknown;
    };
    expect(cut.phase).toBe(phase);
    const dispatched: string[] = [];
    let prior: unknown;
    for (let i = 0; i < 2; i++) {
      const runtime = agents(
        (profile) => {
          dispatched.push(profile);
          return JSON.stringify(output);
        },
        join(home.directory, 'runtime'),
      );
      let calls = 0;
      const host = openProject(
        options({
          ...settings,
          runtime,
          transfer: async () => {
            calls++;
            throw Error('unexpected repeat');
          },
        }),
      );
      try {
        await host.ready;
        const client = host.connect();
        await host.tick();
        if (phase === 'after') await until(() => client.getTask(cut.task).state === 'completed');
        await host.tick();
        const task = client.getTask(cut.task);
        const transfers = control(host).explain(cut.task).handoffs;
        const allocations = host.allocations();
        expect(host.intervention.get(cut.intervention).state).toBe('running');
        expect(dispatched).toEqual(phase === 'before' ? [] : ['b']);
        if (phase === 'before') {
          expect(task).toMatchObject({ assignment: cut.assignment, generation: 1, state: 'waiting-review' });
          expect(transfers).toEqual([]);
          expect(allocations).toMatchObject([{ id: cut.assignment, state: 'review' }]);
          expect(host.evidence()).toEqual([]);
        } else {
          expect(task).toMatchObject({ profile: 'b', generation: 2, state: 'completed' });
          expect(transfers).toEqual([cut.packet]);
          expect(allocations).toHaveLength(2);
          expect(allocations.find((a) => a.id === cut.assignment)?.state).toBe('cancelled');
          expect(allocations.find((a) => a.id === task.assignment)?.state).toBe('settled');
          expect(host.evidence()).toHaveLength(1);
        }
        const repeat = host.intervention.takeover(cut.intervention, 'b');
        if (phase === 'before') await expect(repeat).rejects.toThrow('HOLD');
        else await expect(repeat).resolves.toEqual(cut.packet);
        expect(calls).toBe(0);
        const snapshot = { task, transfers, allocations, usage: host.usage(), evidence: host.evidence() };
        if (prior) expect(snapshot).toEqual(prior);
        prior = snapshot;
      } finally {
        await host.close();
      }
    }
  });
it('E F05 independent cancellation while a second workstream verifies', async () => {
  const p = openProject(options({ runtime: worker() }));
  try {
    const c = p.connect(),
      g = c.createGoal('g', spec);
    p.commitPlan('p', g.id, 1, 0, [proposal('a'), proposal('b')]);
    await until(() => c.listTasks().some((t) => t.state === 'completed'));
    const a = c.listTasks().find((t) => t.profile === 'a');
    if (!a) throw Error();
    c.cancel('cancel', a.id, a.revision, 'task');
    await until(() => c.getTask(a.id).state === 'cancelled');
    expect(c.listTasks().some((t) => t.state === 'completed')).toBe(true);
  } finally {
    await p.close();
  }
});
for (const kind of ['assist', 'integration', 'review', 'arbitration', 'recovery', 'human', 'domain'] as const)
  it('N58 requires task-specific evidence and checks the assignee for ' + kind, async () => {
    const p = openProject(options());
    try {
      const c = p.connect(),
        g = c.createGoal('goal', spec);
      p.commitPlan('plan', g.id, 1, 0, [proposal('a'), proposal('b')]);
      await until(() => c.getGoal(g.id).state === 'completed');
      const t = c.listTasks().find((t) => t.profile === 'a');
      if (!t) throw Error();
      const i = c.requestIntervention('new', t.id, t.revision, kind, 'confirm source');
      const change = p.intervention.change;
      change('start', i.id, 'evaluating');
      change('accept', i.id, 'approved');
      if (['human', 'domain', 'review'].includes(kind))
        expect(() => change('invalid', i.id, 'assigned', 'a')).toThrow();
      const target =
        kind === 'review' ? 'reviewer' : kind === 'domain' ? 'acceptance' : kind === 'human' ? 'alice' : 'b';
      change('assign', i.id, 'assigned', target);
      change('run', i.id, 'running');
      change('verify', i.id, 'verifying');
      const own = p.evidence().find((e) => c.getArtifact(e.artifact).taskId === t.id);
      const other = p.evidence().find((e) => e.id !== own?.id);
      if (!own || !other) throw Error();
      expect(() => change('wrong', i.id, 'resolved', undefined, other.id)).toThrow('PROOF');
      expect(change('done', i.id, 'resolved', undefined, own.id).state).toBe('resolved');
    } finally {
      await p.close();
    }
  });
