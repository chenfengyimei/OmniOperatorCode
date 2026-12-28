import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { startDaemon } from '@omnioperator/product-daemon';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { digest, openJournal } from '@omnioperator/product-store';
import { boardPages, type WorkbenchRequest } from '@omnioperator/wb-contracts';
import { test, expect } from 'vitest';
import { lab, localModel } from '../product/fixture.js';

async function bind(root: string, project: string, trust: number) {
  const { generation } = (await workbench(
    { project, trust, generation: 0, body: { action: 'open' } },
    root,
  )) as { generation: number };
  return (body: WorkbenchRequest['params']['body'], revision = generation) =>
    workbench({ project, trust, generation: revision, body }, root);
}
const window = { after: 0, watermark: 0 };

test('WB 1.8 uses one grant and event watermark and returns no title, prompt or event text', () =>
  lab(async ({ p, client, root }) => {
    const model = await localModel(client, p);
    try {
      const call = await bind(root, p.id, p.info.revision);
      const session = await p.conversations.create({ title: 'secret-title' });
      const run = await session.submit({
        requestKey: randomUUID(),
        mode: 'plan',
        text: 'sensitive-prompt /private/tmp/hidden',
      });
      await run.result();
      const summary = boardPages.overview(await call({ action: 'overview', ...window }));
      expect(summary.items[0]).toMatchObject({
        run: run.id,
        session: session.id,
        state: 'completed',
        mode: 'plan',
      });
      const limit = { after: 0, watermark: summary.cursor };
      const log = boardPages.activity(await call({ action: 'activity', run: run.id, ...limit }));
      expect(log.items.every((e) => e.run === run.id && e.session === session.id)).toBe(true);
      expect(log.items.some((e) => e.kind === 'plan')).toBe(true);
      expect(log.items.filter((e) => e.state === 'text').length).toBeLessThanOrEqual(1);
      const info = boardPages.execution(
        await call({ action: 'execution', run: run.id, flow: 'information', ...limit }),
      );
      const tasks = boardPages.tasks(await call({ action: 'tasks', ...limit }));
      expect(info.items.map((i) => i.edge)).toContain('context');
      expect(tasks.items).toEqual([]);
      expect(JSON.stringify([summary, log, tasks, info])).not.toMatch(
        /secret-title|sensitive-prompt|private\/tmp|回答内容|127\.0\.0\.1/,
      );
      expect(() => boardPages.overview({ ...summary, credential: 'secret' })).toThrow('INVALID');
      expect(() => boardPages.activity({ ...log, items: [{ ...log.items[0], text: 'secret' }] })).toThrow(
        'INVALID',
      );
      await expect(call({ action: 'tasks', ...limit }, 0)).rejects.toThrow('CONFLICT');
      await session.change('clear');
      for (const action of ['overview', 'tasks', 'activity'] as const) {
        await expect(call({ action, ...limit })).rejects.toThrow('CONFLICT');
        expect(JSON.stringify(await call({ action, ...window }))).not.toContain(run.id);
      }
      await expect(call({ action: 'execution', run: run.id, flow: 'execution', ...window })).rejects.toThrow(
        'DENIED',
      );
      await p.trust(false);
      await expect(call({ action: 'overview', ...window })).rejects.toThrow('DENIED');
    } finally {
      model.close();
    }
  }));

test('WB projections separate worker generations, missing dependencies, unknown outcomes and paged events', () =>
  lab(async ({ p, client, root, stop }) => {
    const session = (await p.conversations.create({ title: 'private' })).id;
    const project = p.id,
      trust = p.info.revision,
      run = randomUUID(),
      hidden = randomUUID();
    client.close();
    await stop();
    const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
    try {
      db.atomic(() => {
        for (const id of [run, hidden]) {
          db.put('run', id, {
            project,
            id,
            session,
            mode: 'build',
            state: 'review',
            created: db.now(),
            revision: 3,
            key: randomUUID(),
          });
          db.put('binding', id, { trust: id === run ? trust : trust + 1 });
        }
        for (const [id, state] of [
          ['a', 'completed'],
          ['b', 'waiting-dependency'],
          ['c', 'blocked'],
          ['private-task', 'failed'],
        ] as const) {
          db.put('task-view', id, {
            id,
            run: id === 'private-task' ? hidden : run,
            state,
            generation: 2,
            revision: 4,
            profile: 'developer',
            goalId: 'goal',
          });
          if (id !== 'c')
            db.put('web-dependencies', id, {
              run,
              task: id,
              requires: id === 'b' ? ['a', 'private-task'] : [],
              planId: 'plan',
              workstream: 'code',
            });
        }
        for (const generation of [1, 2])
          db.put('worker-view', 'w' + generation, {
            id: 'w' + generation,
            run,
            taskId: 'a',
            state: generation === 1 ? 'cancelled' : 'settled',
            generation,
            attempt: generation,
          });
        db.put('worker-view', 'bad', {
          id: 'other-worker',
          run: hidden,
          taskId: 'a',
          generation: 1,
          state: 'running',
          attempt: 4,
        });
        for (let i = 0; i < 140; i++)
          db.event({ kind: 'task.completed', subject: 'a', run, revision: i + 1 });
        db.event({ kind: 'run.review', subject: run, session, run, revision: 3 });
        db.event({
          kind: 'run.text',
          run: hidden,
          session,
          subject: hidden,
          text: 'private-answer',
          revision: 2,
        });
      });
      db.checkpoint();
    } finally {
      db.close();
    }
    const host = await startDaemon(root);
    try {
      const call = await bind(root, project, trust);
      const summary = boardPages.overview(await call({ action: 'overview', ...window, scope: 'attention' }));
      expect(summary).toMatchObject({
        total: 1,
        pending: 1,
        workers: 2,
        partial: true,
        items: [{ run, attention: 'inspect', block: 'unknown' }],
      });
      const tasks = boardPages.tasks(await call({ action: 'tasks', ...window, agent: 'developer' }));
      expect(tasks.total).toBe(3);
      expect(tasks.items[0]?.workers.map((w) => w.generation)).toEqual([1, 2]);
      expect(tasks.items[1]).toMatchObject({ requires: ['a'], missing: 1 });
      expect(tasks.items[2]?.requires).toBeNull();
      const filtered = boardPages.tasks(await call({ action: 'tasks', ...window, block: 'dependency' }));
      expect(filtered.items.map((t) => t.id)).toEqual(['b']);
      const flow = boardPages.execution(
        await call({ action: 'execution', run, flow: 'execution', ...window }),
      );
      expect(flow.items.filter((e) => e.edge === 'requires')).toMatchObject([
        { source: { id: 'a' }, target: { id: 'b' } },
      ]);
      expect(flow.missing).toBe(2);
      const content = boardPages.execution(
        await call({ action: 'execution', run, flow: 'information', ...window }),
      );
      expect(content.items.every((e) => e.edge !== 'requires')).toBe(true);
      const sequences: number[] = [];
      let after: number | null = 0;
      while (after !== null) {
        const activity = boardPages.activity(
          await call({ action: 'activity', after, watermark: summary.cursor, task: 'a', agent: 'developer' }),
        );
        expect(activity.items.length).toBeLessThanOrEqual(64);
        sequences.push(...activity.items.map((e) => e.sequence));
        after = activity.next;
      }
      expect(sequences).toHaveLength(140);
      expect(new Set(sequences).size).toBe(140);
      expect(sequences).toEqual([...sequences].sort((a, b) => b - a));
      expect(JSON.stringify([summary, tasks, content, flow])).not.toMatch(
        /private-task|other-worker|private-answer/,
      );
      await expect(call({ action: 'execution', run: hidden, flow: 'execution', ...window })).rejects.toThrow(
        'DENIED',
      );
    } finally {
      await host.close();
    }
  }));

test('a historical empty build has the same failed status in the chat, board and activity log', () =>
  lab(async ({ p, client, root, stop }) => {
    const session = (await p.conversations.create({ title: 'Empty build' })).id;
    const project = p.id,
      trust = p.info.revision,
      run = randomUUID(),
      key = randomUUID();
    client.close();
    await stop();
    const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
    try {
      db.atomic(() => {
        db.put('run', run, {
          project,
          id: run,
          session,
          mode: 'build',
          state: 'completed',
          created: db.now(),
          revision: 3,
          key,
          answer: 'Verified isolated candidate ' + 'a'.repeat(64),
        });
        db.put('binding', run, { trust });
        db.put('input', run, { project, session, key, text: 'Build a website', mode: 'build' });
        db.put('review', run, { payload: { changes: [] } });
        // Simulate a browser that lost the response after the host had already
        // settled the submission. The terminal run is the authoritative owner
        // and must release the old intent from the inbox.
        db.put('web-intent', randomUUID(), {
          trust,
          state: 'checking',
          action: 'submit',
          reference: run,
        });
        db.event({ kind: 'run.completed', subject: run, session, run, revision: 3 });
      });
    } finally {
      db.close();
    }
    const host = await startDaemon(root);
    try {
      const call = await bind(root, project, trust);
      expect(await call({ action: 'thread', session, ...window })).toMatchObject({
        items: [{ id: run, state: 'failed', reason: 'NO_CHANGE', answer: '', review: false }],
      });
      const overview = boardPages.overview(await call({ action: 'overview', ...window }));
      expect(overview).toMatchObject({ pending: 0 });
      expect(overview.items[0]).toMatchObject({ run, state: 'failed', attention: 'failed', result: null });
      const attention = boardPages.overview(
        await call({ action: 'overview', ...window, scope: 'attention' }),
      );
      expect(attention).toMatchObject({ pending: 0, items: [] });
      const notifications = boardPages.overview(
        await call({ action: 'overview', ...window, scope: 'interruptions' }),
      );
      expect(notifications.items).toMatchObject([{ run, state: 'failed', attention: 'failed' }]);
      const activity = boardPages.activity(await call({ action: 'activity', ...window, run }));
      expect(activity.items).toContainEqual(
        expect.objectContaining({ run, kind: 'run', state: 'failed', proof: 'failed' }),
      );
      expect(activity.items.some((item) => item.kind === 'candidate')).toBe(false);
    } finally {
      await host.close();
    }
  }));

test('WB07 correlates Main coordination with the original request and authenticated module owner', () =>
  lab(async ({ p, root, client, stop }) => {
    const session = (await p.conversations.create({ title: 'Coordination' })).id;
    const project = p.id,
      trust = p.info.revision;
    const run = randomUUID(),
      direct = randomUUID(),
      consult = randomUUID(),
      workerId = randomUUID(),
      other = randomUUID();
    client.close();
    await stop();
    const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
    try {
      db.atomic(() => {
        for (const id of [run, direct, consult]) {
          db.put('run', id, {
            project,
            session,
            id,
            mode: id === consult ? 'ask' : 'build',
            key: randomUUID(),
            state: 'failed',
            reason: 'DENIED',
            created: db.now(),
            revision: 4,
          });
          db.put('binding', id, {
            trust,
            ...(id === direct && { direct: true }),
            ...(id === consult && { discussion: true }),
          });
        }
        const roster = {
          project,
          trust,
          session,
          run,
          members: [{ workerId, module: 'private-name', files: ['private.ts'] }],
        };
        db.put('worker-roster', run, { roster, seal: digest(roster) });
        const event = (kind: string, id = run, subject = id, chat = session) =>
          db.event({ kind, run: id, subject, session: chat, revision: 2 });
        for (const kind of ['model.plan', 'model.assigned', 'model.step', 'model.reported', 'main.reporting'])
          event(kind);
        for (const kind of ['main.guided', 'message.guided', 'main.repair']) event(kind, run, workerId);
        for (const kind of [
          'main.supers',
          'main.requests',
          'main.sessions',
          'main.records',
          'main.activity',
          'main.attention',
          'main.checks',
        ])
          event(kind, consult);
        event('model.dispatch', direct);
        event('model.plan', direct);
        event('main.reporting', direct);
        event('main.guided', run, other);
        event('main.repair', run, workerId, other);
        event('main.repair', direct, workerId);
        event('model.reported', run, other);
        event('main.activity', consult, other);
        event('main.unlisted', consult);
      });
    } finally {
      db.close();
    }
    const host = await startDaemon(root);
    try {
      const call = await bind(root, project, trust);
      const rows = async (run: string) =>
        boardPages.activity(await call({ action: 'activity', ...window, session, run })).items;
      const events = await rows(run);
      expect(events.map((e) => [e.agent, e.state, e.reference])).toEqual([
        ['main', 'repair', workerId],
        ['user', 'guided', workerId],
        ['main', 'guided', workerId],
        ['main', 'summarizing', run],
        ['worker', 'reported', run],
        ['worker', 'continuing', run],
        ['main', 'delegated', run],
        ['main', 'planned', run],
      ]);
      expect(events.every((e) => e.proof === 'observed' && !e.task)).toBe(true);
      const queries = await rows(consult);
      expect(queries).toHaveLength(7);
      expect(
        queries.every((e) => e.agent === 'main' && e.kind === 'organization' && e.reference === consult),
      ).toBe(true);
      expect(JSON.stringify([queries, events])).not.toMatch(/private|unlisted/);
      expect(await rows(direct)).toMatchObject([{ agent: 'worker', state: 'started', reference: direct }]);
      const guided = boardPages.activity(
        await call({ action: 'activity', ...window, agent: 'main', state: 'guided' }),
      );
      expect(guided.items).toMatchObject([{ session, run, reference: workerId }]);
    } finally {
      await host.close();
    }
  }));

test('filtering the board does not resurrect an older copy of a candidate or hide an uncertain write', () =>
  lab(async ({ p, root, client, stop }) => {
    const project = p.id,
      trust = p.info.revision;
    const session = (await p.conversations.create({ title: 'Older' })).id;
    const other = (await p.conversations.create({ title: 'Newer' })).id;
    const old = randomUUID(),
      latest = randomUUID(),
      lostSave = randomUUID(),
      unresolved = randomUUID();
    client.close();
    await stop();
    const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
    try {
      db.atomic(() => {
        const candidate = digest('same tree');
        for (const id of [old, unresolved, lostSave, latest]) {
          db.put('run', id, {
            project,
            session: id === latest ? other : session,
            id,
            mode: 'build',
            state: 'completed',
            answer: 'Verified isolated candidate ' + candidate,
            key: randomUUID(),
            created: db.now(),
            revision: 4,
          });
          db.put('binding', id, { trust });
          const decision = {
            project,
            id,
            candidate,
            base: digest('base'),
            state: 'requested',
            evidence: ['fixture'],
          };
          const payload = {
            decision,
            tests: [],
            changes: [
              { file: 'fixture.ts', from: digest('a'), to: digest('b'), patch: '@@ -1 +1 @@\n-a\n+b\n' },
            ],
          };
          db.put('review', id, { payload, seal: digest(payload) });
        }
        db.put('save-request', lostSave, { trust, approved: digest('approval'), job: randomUUID() });
        const ticket = randomUUID();
        db.put('ticket', ticket, {
          project,
          trust,
          id: ticket,
          run: unresolved,
          kind: 'apply',
          state: 'pending',
          expires: db.now() + 60000,
        });
        db.put('web-intent', randomUUID(), {
          trust,
          state: 'checking',
          action: 'confirm',
          reference: ticket,
        });
      });
    } finally {
      db.close();
    }
    const host = await startDaemon(root);
    try {
      const call = await bind(root, project, trust);
      const read = async (filter: { run?: string; session?: string }) =>
        boardPages.overview(await call({ action: 'overview', ...window, ...filter }));
      const global = await read({});
      expect(global.items.find((r) => r.run === latest)?.attention).toBe('inspect');
      for (const overview of [global, await read({ session }), await read({ run: old })]) {
        expect(overview.items.find((r) => r.run === old)?.attention).toBeNull();
      }
      for (const overview of [global, await read({ session }), await read({ run: unresolved })]) {
        expect(overview.items.find((r) => r.run === unresolved)?.attention).toBe('inspect');
      }
      expect(global.items.find((r) => r.run === lostSave)?.attention).toBe('inspect');
      expect(global.pending).toBe(3);
      expect(global.checking).toBe(0);
    } finally {
      await host.close();
    }
  }));
