import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { linkSync, mkdirSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer, request as http } from 'node:http';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { validate } from '@omnioperator/pd-contracts';
import { startDaemon } from '@omnioperator/product-daemon';
import { operate } from '@omnioperator/product-sdk/operator-v1';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { digest as journalDigest, openJournal } from '@omnioperator/product-store';
import type {
  BranchPage,
  ClearPreview,
  Layout,
  ReplyFile,
  ThreadPage,
  WebCommand,
  SessionDirectory,
  WorkbenchRequest,
  WorkerThread,
} from '@omnioperator/wb-contracts';
import { startWeb } from '@omnioperator/web-gateway';
import { expect, test } from 'vitest';
import { lab, localModel } from '../product/fixture.js';

type Params = WorkbenchRequest['params'];
async function session(root: string, project: string, trust: number) {
  const base = { project, trust };
  const { generation } = (await workbench({ ...base, generation: 0, body: { action: 'open' } }, root)) as {
    generation: number;
  };
  return <T = unknown>(body: Params['body'], rev = generation) =>
    workbench({ ...base, generation: rev, body }, root) as Promise<T>;
}
test('Worker messages stay bound to one Super run and disappear when its thread is cleared', () =>
  lab(async ({ root, p, stop }) => {
    const c = await p.conversations.create({ title: 'Super' });
    const other = await p.conversations.create({ title: 'Other' });
    const file = join(root, 'projects', p.id, 'product.sqlite');
    const trust = p.info.revision;
    await stop();
    const db = openJournal(file, p.id);
    const run = randomUUID(),
      historic = randomUUID(),
      recheck = randomUUID(),
      stale = randomUUID();
    const assignment = { objective: 'Inspect the heading', criteria: 'Keep the title', at: db.now() };
    const payload = {
      project: p.id,
      run,
      developer: { assignment, report: { summary: 'Heading checked', at: db.now() } },
      reviewer: { assignment: { ...assignment, objective: 'Check the change independently' }, report: null },
      calls: Array.from({ length: 33 }, () => ({ name: 'read', file: 'index.html', at: db.now() })),
    };
    const steps = {
      project: p.id,
      run,
      steps: {
        1: { binding: journalDigest(payload.calls[0]), source: '<h1>Earlier heading</h1>' },
        33: { binding: journalDigest(payload.calls[32]), source: '界'.repeat(10000) },
      },
    };
    try {
      db.atomic(() => {
        for (const id of [run, historic, recheck, stale]) {
          const key = randomUUID();
          const base = { project: p.id, session: c.id, key, mode: 'build' };
          db.put('run', id, { ...base, id, state: 'completed', revision: 3, created: db.now() });
          db.put('binding', id, { trust: id === stale ? trust + 1 : trust, model: 0 });
          db.put('input', id, { ...base, text: 'Check my website' });
        }
        db.put('recheck', recheck, { run, trust });
        db.put('worker-thread', run, { payload, seal: journalDigest(payload) });
        db.put('worker-steps', run, { payload: steps, seal: journalDigest(steps) });
        // Orphan pages are still private and must be erased with the run.
        db.put('worker-pages:' + run, 'calls:256', { damaged: true });
        db.put('worker-pages:' + run, 'steps:256', { damaged: true });
        db.put('worker-pages:' + other.id, 'steps:256', { retained: true });
        db.put('disclosure', run, {
          spec: { project: p.id, files: ['index.html'], writable: [] },
        });
        for (const step of ['plan', 'read', 'edit', 'edit', 'test', 'response']) {
          db.event({ kind: 'model.' + step, subject: historic, run: historic, session: c.id, revision: 3 });
        }
        db.event({ kind: 'model.read', subject: historic, run: historic, session: other.id, revision: 3 });
      });
    } finally {
      db.close();
    }
    const daemon = await startDaemon(root);
    const body = { action: 'workerThread', session: c.id, run } as const;
    const step = { ...body, action: 'workerStep', ordinal: 1 } as const;
    try {
      const call = await session(root, p.id, trust);
      expect(await call<WorkerThread>(body)).toMatchObject({
        ...payload,
        session: c.id,
        operations: [],
        files: [],
      });
      expect(await call(step)).toMatchObject({
        ...payload.calls[0],
        source: steps.steps[1].source,
        status: 'returned',
        patch: null,
        command: null,
        exit: null,
      });
      expect(await call({ ...step, ordinal: 33 })).toMatchObject({
        status: 'returned',
        source: steps.steps[33].source,
      });
      await expect(call({ ...step, ordinal: 34 })).rejects.toThrow('DENIED');
      expect(await call({ ...step, run: historic })).toMatchObject({
        name: 'read',
        status: 'requested',
        source: null,
        file: null,
      });
      expect(await call({ ...body, run: historic })).toMatchObject({
        developer: { assignment: null, report: null },
        input: 'Check my website',
        calls: ['read', 'edit', 'edit', 'test'].map((name) => ({ name, file: null, at: expect.any(Number) })),
        operations: [],
      });
      for (const wrong of [{ session: other.id }, { run: recheck }, { run: stale }]) {
        await expect(call({ ...body, ...wrong })).rejects.toThrow('DENIED');
        await expect(call({ ...step, ...wrong })).rejects.toThrow('DENIED');
      }
      const worker = { session: c.id, run, role: 'developer' } as const;
      const resolve = { action: 'workerSession', ...worker } as const;
      const create = { action: 'create', title: 'Worker', worker, key: randomUUID() } as const;
      expect(await call(resolve)).toMatchObject({ id: null });
      await expect(call({ ...create, parent: other.id, key: randomUUID() })).rejects.toThrow('INVALID');
      for (const wrong of [
        { session: other.id },
        { run: recheck },
        { run: stale },
        { run: historic, role: 'reviewer' as const },
      ]) {
        await expect(call({ ...resolve, ...wrong })).rejects.toThrow('DENIED');
        await expect(call({ ...create, key: randomUUID(), worker: { ...worker, ...wrong } })).rejects.toThrow(
          'DENIED',
        );
      }
      const child = await call<{ id: string }>(create);
      expect(child.id).not.toBe(c.id);
      expect(await call(create)).toMatchObject({ id: child.id, duplicate: true });
      await expect(call({ ...create, key: randomUUID() })).rejects.toThrow('CONFLICT');
      expect(await call(resolve)).toMatchObject({ id: child.id });
      expect(await call({ action: 'thread', session: child.id, after: 0, watermark: 0 })).toMatchObject({
        branch: [],
        items: [],
      });
      expect(await call({ action: 'snapshot', after: 0, watermark: 0 })).toMatchObject({ total: 3 });
      const reviewer = await call<{ id: string }>({
        ...create,
        worker: { ...worker, role: 'reviewer' },
        key: randomUUID(),
      });
      expect(reviewer.id).not.toBe(child.id);
      expect(await call({ ...resolve, role: 'reviewer' })).toMatchObject({ id: reviewer.id });
      for (const mode of ['work', 'build'] as const)
        await expect(
          call({
            action: 'submit',
            session: reviewer.id,
            mode,
            text: 'edit',
            revision: 1,
            key: randomUUID(),
          }),
        ).rejects.toThrow('DENIED');
      await expect(
        call({
          action: 'submit',
          session: child.id,
          mode: 'build',
          text: 'test',
          revision: 1,
          key: randomUUID(),
        }),
      ).rejects.toThrow('DENIED');
      for (const state of ['archive', 'clear'] as const)
        await expect(
          call({ action: 'change', session: child.id, state, revision: 1, key: randomUUID() }),
        ).rejects.toThrow('DENIED');
      expect(await call(resolve)).toMatchObject({ id: child.id });
      await expect(call({ ...create, key: randomUUID() })).rejects.toThrow('CONFLICT');
      await c.change('clear');
      await expect(call(resolve)).rejects.toThrow('DENIED');
      await expect(call(body)).rejects.toThrow('DENIED');
      await expect(call(step)).rejects.toThrow('DENIED');
    } finally {
      await daemon.close();
    }
    const reopened = openJournal(file, p.id);
    try {
      expect(reopened.get('worker-thread', run)).toBeUndefined();
      expect(reopened.get('worker-steps', run)).toBeUndefined();
      expect(reopened.list('worker-pages:' + run)).toEqual([]);
      expect(reopened.list('worker-pages:' + other.id)).toEqual([{ retained: true }]);
    } finally {
      reopened.close();
    }
  }));
test('IPC rechecks revision and generation and reconciles the original command', () =>
  lab(async ({ root, p }) => {
    const call = await session(root, p.id, p.info.revision);
    const create = { action: 'create', title: '计划', key: randomUUID() } as const;
    const c = await call<{ id: string; revision: number }>(create);
    expect(await call(create)).toMatchObject({ id: c.id, duplicate: true });
    await expect(call({ ...create, title: 'different' })).rejects.toThrow('CONFLICT');
    expect(await call({ action: 'lookup', intent: create.key })).toMatchObject({
      intent: { state: 'accepted', reference: c.id },
    });
    expect(await call({ action: 'snapshot', watermark: 0, after: 0 })).toMatchObject({
      total: 1,
      pending: 0,
    });
    await expect(call({ action: 'usage' }, 0)).rejects.toThrow('CONFLICT');
    const save = {
      action: 'save',
      session: c.id,
      key: randomUUID(),
      text: 'not a prompt',
      revision: 0,
    } as const;
    await call(save);
    await expect(call({ ...save, key: randomUUID() })).rejects.toThrow('CONFLICT');
    expect(await call({ action: 'draft', session: c.id })).toMatchObject({ text: save.text, revision: 1 });
    const events = await call<{ cursor: number; events: unknown[] }>({ action: 'events', after: 0 });
    expect(events.events.length).toBeGreaterThan(0);
    expect(await call({ action: 'events', after: events.cursor })).toMatchObject({ events: [] });
    await p.trust(false);
    await expect(call({ action: 'draft', session: c.id })).rejects.toThrow('DENIED');
  }));
test('WB31 stores only the project layout and rejects stale or unsafe replacements', () =>
  lab(async ({ root, p }) => {
    const call = await session(root, p.id, p.info.revision);
    expect(await call({ action: 'layout' })).toMatchObject({ revision: 0, layout: null });
    const layout: Layout = {
      root: 'main',
      groups: [
        {
          id: 'main',
          active: 'chat',
          tabs: [
            {
              id: 'chat',
              page: 'chat',
              session: 'session-1',
              run: 'run-1',
              title: '对话',
              bookmark: { id: 'run-1', ordinal: 0, top: -41 },
            },
          ],
        },
      ],
      splits: [],
    };
    const key = randomUUID();
    const saved = await call<{ revision: number; layout: Layout }>({
      action: 'setLayout',
      key,
      revision: 0,
      layout,
    });
    expect(saved.revision).toBe(1);
    expect(saved.layout).toEqual(layout);
    expect(await call({ action: 'setLayout', key, revision: 0, layout })).toMatchObject({ duplicate: true });
    await expect(call({ action: 'setLayout', key: randomUUID(), revision: 0, layout })).rejects.toThrow(
      'CONFLICT',
    );
    await expect(
      call({
        action: 'setLayout',
        key: randomUUID(),
        revision: 1,
        layout: {
          ...layout,
          groups: layout.groups.map((group) => ({
            ...group,
            tabs: group.tabs.map((tab) => ({ ...tab, file: '/tmp/secret' })),
          })),
        },
      }),
    ).rejects.toThrow('INVALID');
    expect(await call({ action: 'layout' })).toMatchObject({ revision: 1, layout });
    const second = { id: 'detail', tabs: [{ id: 'tab-2', page: 'files' as const }] };
    const link = { id: 'detail', parent: 'main', axis: 'vertical' as const, ratio: 54 };
    const split = { ...layout, groups: [...layout.groups, second], splits: [link] };
    const save = (layout: Layout) => call({ action: 'setLayout', key: randomUUID(), revision: 1, layout });
    for (const invalid of [
      { ...split, splits: [] },
      { ...split, splits: [{ ...link, parent: 'detail' }] },
      { ...split, splits: [{ ...link, id: 'main', parent: 'detail' }] },
      { ...split, active: 'missing' },
      ...[
        { id: 'a', page: 'files' as const, line: 200 },
        {
          id: 'a',
          page: 'worker' as const,
          session: 's',
          run: 'r',
          bookmark: { id: 'unrelated', ordinal: 0, top: 0 },
        },
        {
          id: 'a',
          page: 'changes' as const,
          session: 's',
          run: 'r',
          reviewPoint: { run: 'other', candidate: 'a'.repeat(64), index: 0, top: 0, expanded: false },
        },
      ].map((tab) => ({ ...layout, groups: [{ id: 'main', tabs: [tab] }] })),
      { ...split, groups: [...layout.groups, { ...second, tabs: [{ id: 'chat', page: 'chat' as const }] }] },
      ...['C:/project/a', 'a/../b', '../outside', 'a//b'].map((file) => ({
        ...layout,
        groups: [{ id: 'main', tabs: [{ id: 'a', page: 'files' as const, file }] }],
      })),
    ])
      await expect(save(invalid)).rejects.toThrow('INVALID');
    expect(await save(split)).toMatchObject({ revision: 2, layout: split });
    expect(await call({ action: 'layout' })).toMatchObject({ revision: 2, layout: split });
  }));
test('WF13–16 an old snapshot cannot skip intervening events or advance beyond the journal', () =>
  lab(async ({ root, p }) => {
    const call = await session(root, p.id, p.info.revision);
    const start = await call<{ cursor: number }>({ action: 'snapshot', watermark: 0, after: 0 });
    // A separate client appends while this reader holds the original cursor.
    for (let i = 0; i < 18; i++) await p.conversations.create({ title: 'during-' + i });
    await expect(call({ action: 'snapshot', after: 1, watermark: start.cursor })).rejects.toThrow('CONFLICT');
    const events = (after: number) =>
      call<{ events: { sequence: number }[]; cursor: number; more: boolean }>({ action: 'events', after });
    const first = await events(start.cursor);
    expect(first.more).toBe(true);
    expect(first.events.length).toBe(16);
    await p.conversations.create({ title: 'after-page' });
    expect(await events(start.cursor)).toEqual(first);
    const last = await events(first.cursor);
    expect(last.more).toBe(false);
    expect([...first.events, ...last.events].map((e) => e.sequence)).toEqual(
      Array.from({ length: 19 }, (_, i) => start.cursor + 1 + i),
    );
    await expect(events(last.cursor + 1)).rejects.toThrow('CONFLICT');
    expect(await events(last.cursor)).toMatchObject({ cursor: last.cursor, events: [], more: false });
  }));
test('WB08 sorts the whole directory before paging and rejects mixed revisions', () =>
  lab(async ({ root, p }) => {
    const call = await session(root, p.id, p.info.revision);
    const first = await p.conversations.create({ title: 'First' });
    for (let i = 0; i < 129; i++) await p.conversations.create({ title: 'Session ' + i });
    const read = (after = 0, watermark = 0) =>
      call<SessionDirectory>({ action: 'sessionDirectory', after, watermark });
    const original = await read();
    expect(original).toMatchObject({ total: 130, next: 128 });
    const tail = await read(128, original.cursor);
    expect(tail.next).toBeNull();
    expect(tail.sessions.at(-1)?.id).toBe(first.id);
    const active = await call<SessionDirectory>({
      action: 'sessionDirectory',
      after: 0,
      watermark: original.cursor,
      includeActivity: true,
    });
    expect(active.sessions).toHaveLength(128);
    expect(active.sessions.every((row) => row.running === false)).toBe(true);
    const activeTail = await call<SessionDirectory>({
      action: 'sessionDirectory',
      after: 128,
      watermark: active.cursor,
      includeActivity: true,
    });
    expect(activeTail.sessions.at(-1)).toEqual({ ...tail.sessions.at(-1), running: false });
    expect(await read()).toEqual(original);
    expect(original.sessions.some((row) => 'running' in row)).toBe(false);
    const before = original.sessions[0]?.id;
    if (!before) throw Error('Missing first page');
    await call({
      action: 'organizeSessions',
      revision: original.revision,
      update: { kind: 'order', session: first.id, before },
      key: randomUUID(),
    });
    await expect(read(128, original.cursor)).rejects.toThrow('CONFLICT');
    const updated = await read();
    const rest = await read(128, updated.cursor);
    const ids = [...updated.sessions, ...rest.sessions].map((s) => s.id);
    expect(ids.slice(0, 2)).toEqual([first.id, before]);
    expect(new Set(ids).size).toBe(130);
  }));
test('WB08 pins before paging and renames the selected revision without changing history or drafts', () =>
  lab(async ({ root, p, client, path }) => {
    const call = await session(root, p.id, p.info.revision);
    const c = await p.conversations.create({ title: 'Oldest' });
    const target = { session: c.id, revision: 1 };
    await call({ action: 'save', session: c.id, revision: 0, text: 'stay', key: randomUUID() });
    for (let n = 0; n < 33; n++) await p.conversations.create({ title: 'New ' + n });
    const snap = { action: 'snapshot', after: 0, watermark: 0, pinFirst: true } as const;
    type List = { items: { id: string; pinned?: boolean; title: string }[]; cursor: number };
    const before = await call<List>(snap);
    expect(before.items.map((x) => x.id)).not.toContain(c.id);
    const pin = { ...target, action: 'pinSession', pinned: true, key: randomUUID() } as const;
    expect(await call(pin)).toMatchObject({ id: c.id, revision: 2 });
    expect(await call(pin)).toMatchObject({ duplicate: true, id: c.id, revision: 2 });
    await expect(call({ ...pin, pinned: false })).rejects.toThrow('CONFLICT');
    await expect(call({ ...snap, after: 32, watermark: before.cursor })).rejects.toThrow('CONFLICT');
    expect((await call<List>(snap)).items[0]).toMatchObject({ id: c.id, pinned: true });
    expect((await call<List>({ ...snap, pinFirst: false })).items.map((x) => x.id)).not.toContain(c.id);
    const rename = { ...target, action: 'renameSession', title: '新的标题', key: randomUUID() } as const;
    await expect(call(rename)).rejects.toThrow('CONFLICT');
    expect(await call({ action: 'lookup', intent: rename.key })).toMatchObject({
      intent: { reference: c.id, state: 'declined' },
    });
    for (const title of ['  ', 'bad\ntext'])
      await expect(call({ ...rename, revision: 2, title, key: randomUUID() })).rejects.toThrow();
    const key = randomUUID();
    expect(await call({ ...rename, revision: 2, key })).toMatchObject({
      id: c.id,
      title: rename.title,
      revision: 3,
    });
    expect(await call({ action: 'lookup', intent: key })).toMatchObject({
      intent: { reference: c.id, state: 'accepted', revision: 3 },
    });
    expect((await call<List>(snap)).items[0]).toMatchObject({ id: c.id, title: rename.title, pinned: true });
    expect(await call({ action: 'thread', session: c.id, after: 0, watermark: 0 })).toMatchObject({
      current: { title: rename.title },
      items: [],
    });
    expect(await call({ action: 'draft', session: c.id })).toMatchObject({ text: 'stay', revision: 1 });
    const search = { action: 'find', scope: 'title', query: rename.title, after: 0, watermark: 0 } as const;
    expect(await call(search)).toMatchObject({ items: [{ id: c.id }] });
    const next = { ...pin, pinned: false, revision: 3, key: randomUUID() };
    await call(next);
    expect((await call<List>(snap)).items.map((x) => x.id)).not.toContain(c.id);
    await call({ ...pin, revision: 4, key: randomUUID() });
    await p.trust(false);
    const trust = (await (await client.projects.open({ path })).trust(true)).revision;
    const reopened = await session(root, p.id, trust);
    expect((await reopened<List>(snap)).items.map((x) => x.id)).not.toContain(c.id);
    expect(await reopened(search)).toMatchObject({ total: 0 });
    await reopened({ ...pin, revision: 5, key: randomUUID() });
    expect((await reopened<List>(snap)).items[0]).toMatchObject({
      id: c.id,
      title: '… ' + c.id.slice(0, 8),
      pinned: true,
    });
    await reopened({ action: 'change', state: 'clear', session: c.id, revision: 6, key: randomUUID() });
    await expect(reopened({ ...rename, revision: 7, key: randomUUID() })).rejects.toThrow('CONFLICT');
    expect((await reopened<List>(snap)).items.map((x) => x.id)).not.toContain(c.id);
  }));
test('WB11 saves the exact session and model, fences competing changes and clears on revocation', () =>
  lab(async ({ root, p, client, path, stop }) => {
    const call = await session(root, p.id, p.info.revision);
    const config = {
      action: 'modelConfigure',
      provider: 'local',
      name: 'Offline',
      model: 'one',
      models: ['one', 'two'],
      port: 11434,
      key: randomUUID(),
      revision: 0,
    } as const;
    const { id: connection } = await call<{ id: string }>({ ...config, models: [...config.models] });
    const c = await p.conversations.create({ title: 'Parent' });
    const read = { action: 'modelConnections', session: c.id, includePermission: true } as const;
    const choose = {
      action: 'setSessionPermission',
      key: randomUUID(),
      session: c.id,
      revision: 0,
      mode: 'full',
      binding: { revision: 1, connection, model: 'two' },
    } as const;
    expect(await call(read)).toMatchObject({ permission: { session: c.id, mode: 'ask', revision: 0 } });
    await expect(call({ action: 'modelConnections', includePermission: true })).rejects.toThrow('INVALID');
    expect(await call(choose)).toEqual({ id: c.id, revision: 1 });
    expect(await call(choose)).toMatchObject({ duplicate: true, revision: 1 });
    await expect(call({ ...choose, mode: 'ask' })).rejects.toThrow('CONFLICT');
    await expect(call({ ...choose, key: randomUUID(), mode: 'ask' })).rejects.toThrow('CONFLICT');
    expect(await call({ action: 'lookup', intent: choose.key })).toMatchObject({
      intent: {
        state: 'accepted',
        action: choose.action,
        reference: c.id,
        revision: 1,
        hash: journalDigest([p.id, p.info.revision, choose]),
      },
    });
    expect(await call({ action: 'modelConnections', session: c.id })).not.toHaveProperty('permission');
    expect(await call(read)).toMatchObject({
      selectedModel: 'two',
      permission: { revision: 1, mode: 'full', provider: 'local', connection, model: 'two' },
    });
    await expect(
      call({ ...choose, revision: 1, key: randomUUID(), binding: { ...choose.binding, model: 'missing' } }),
    ).rejects.toThrow('CONFLICT');
    await expect(
      call({
        action: 'submit',
        mode: 'ask',
        key: randomUUID(),
        session: c.id,
        revision: 1,
        text: 'blocked',
        binding: { ...choose.binding, initialPermission: 'assist' },
      }),
    ).rejects.toThrow('CONFLICT');
    const child = await call<{ id: string }>({
      action: 'create',
      parent: c.id,
      title: 'Child',
      key: randomUUID(),
    });
    expect(await call({ ...read, session: child.id })).toMatchObject({
      permission: { mode: 'ask', revision: 0 },
    });
    await call({ ...choose, key: randomUUID(), session: child.id, mode: 'assist' });
    await call({ action: 'change', session: child.id, revision: 1, key: randomUUID(), state: 'clear' });
    await expect(call({ ...read, session: child.id })).rejects.toThrow('CONFLICT');
    await call({
      ...config,
      key: randomUUID(),
      replace: connection,
      revision: 1,
      models: [...config.models],
      port: 11435,
    });
    expect(await call(read)).toMatchObject({ permission: { mode: 'ask', revision: 1 } });
    await expect(call({ ...choose, revision: 1, key: randomUUID() })).rejects.toThrow('CONFLICT');
    await call({ ...choose, revision: 1, binding: { ...choose.binding, revision: 2 }, key: randomUUID() });
    await p.trust(false);
    const trust = (await (await client.projects.open({ path })).trust(true)).revision;
    const reopened = await session(root, p.id, trust);
    expect(await reopened(read)).toMatchObject({ permission: { mode: 'ask', revision: 0 } });
    await stop();
    const db = openJournal(join(root, 'projects', p.id, 'product.sqlite'), p.id);
    try {
      expect(db.list('session-permission')).toEqual([]);
    } finally {
      db.close();
    }
  }));

test('search crosses page boundaries and never returns history, drafts or cleared data', () =>
  lab(async ({ root, client, p }) => {
    const model = await localModel(client, p);
    try {
      const call = await session(root, p.id, p.info.revision);
      const c = await p.conversations.create({ title: 'Entry oldest' });
      const r = await c.submit({ requestKey: randomUUID(), mode: 'ask', text: 'Echo 385 confidential' });
      await r.result();
      await call({ action: 'save', session: c.id, revision: 0, text: 'temp draft', key: randomUUID() });
      for (let i = 0; i < 33; i++) await p.conversations.create({ title: 'Entry ' + i });
      const q = { action: 'find', query: 'ENTRY', scope: 'title', after: 0, watermark: 0 } as const;
      type Result = { cursor: number; next: number; items: { id: string }[]; total: number };
      const first = await call<Result>(q);
      expect(first).toMatchObject({ next: 32, total: 34 });
      expect(first.items.map((item) => item.id)).not.toContain(c.id);
      const next = { ...q, after: first.next, watermark: first.cursor };
      expect((await call<Result>(next)).items.map((item) => item.id)).toContain(c.id);
      const history = { ...q, scope: 'history', query: 'ecHO 385' } as const;
      const found = await call<Result>(history);
      expect(found).toMatchObject({ items: [{ id: c.id }], total: 1 });
      expect(JSON.stringify(found)).not.toContain('confidential');
      expect(await call({ ...history, query: '回答内' })).toMatchObject({ total: 1 });
      expect(await call({ ...history, query: 'temp draft' })).toMatchObject({ total: 0 });
      await expect(call({ ...q, query: '  ' })).rejects.toThrow('INVALID');
      await c.change('clear');
      await expect(call(next)).rejects.toThrow('CONFLICT');
      expect(await call(history)).toMatchObject({ total: 0 });
      expect(await call(q)).toMatchObject({ total: 33 });
    } finally {
      model.close();
    }
  }));
test('feedback cannot quote another conversation or an unverified run', () =>
  lab(async ({ root, p, client }) => {
    const model = await localModel(client, p);
    try {
      const call = await session(root, p.id, p.info.revision);
      const source = await p.conversations.create({ title: 'a' });
      const run = await source.submit({ requestKey: randomUUID(), mode: 'plan', text: 'only a plan' });
      await run.result();
      const target = await p.conversations.create({ title: 'b' });
      const digest = '0'.repeat(64);
      for (const session of [source.id, target.id]) {
        const { current } = await call<{ current: { revision: number } }>({
          action: 'thread',
          session,
          after: 0,
          watermark: 0,
        });
        const body = {
          action: 'feedback',
          session,
          revision: current.revision,
          key: randomUUID(),
          run: run.id,
          mode: 'plan',
          text: 'Inspect',
          change: {
            file: 'math.ts',
            base: digest,
            candidate: digest,
            digest,
            side: 'candidate',
            line: 1,
            end: 1,
          },
        } as const;
        await expect(call(body)).rejects.toThrow('DENIED');
        expect(await call({ action: 'lookup', intent: body.key })).toMatchObject({
          intent: { state: 'declined' },
        });
      }
      expect(model.received).toHaveLength(1);
    } finally {
      model.close();
    }
  }));
test('reply file previews stay within one indexed project and one recorded image', () =>
  lab(async ({ root, p, path }) => {
    const file = 'page.png';
    const data = Buffer.alloc(128 * 1024 + 10);
    Buffer.from('89504e470d0a1a0a0000000d494844520000002000000010', 'hex').copy(data);
    writeFileSync(join(path, file), data);
    writeFileSync(join(path, 'misnamed.png'), '<html>not an image or a resource</html>');
    const oversized = Buffer.from(data);
    oversized.writeUInt32BE(100000, 16);
    writeFileSync(join(path, 'huge.png'), oversized);
    writeFileSync(join(path, 'index.html'), '<html>hello</html>');
    const call = await session(root, p.id, p.info.revision);
    const scan = () => call<{ index: number }>({ action: 'scan', key: randomUUID() });
    const { index } = await scan();
    const body = { action: 'replyFile', file, index, part: 0 } as const;
    const a = await call<ReplyFile>(body);
    const b = await call<ReplyFile>({ ...body, part: 1 });
    expect(a).toMatchObject({
      project: p.id,
      index,
      file,
      digest: createHash('sha256').update(data).digest('hex'),
      size: data.length,
      image: { type: 'image/png' },
    });
    expect(a.digest).toBe(b.digest);
    expect(
      Buffer.concat([a, b].map((row) => Buffer.from(row.image?.data ?? '', 'base64'))).equals(data),
    ).toBe(true);
    await expect(call({ ...body, part: 2 })).rejects.toThrow('DENIED');
    await expect(call({ ...body, file: 'missing.png' })).rejects.toThrow('CONFLICT');
    await expect(call({ ...body, file: 'misnamed.png' })).rejects.toThrow('DENIED');
    await expect(call({ ...body, file: 'huge.png' })).rejects.toThrow('BUDGET');
    await expect(call({ ...body, file: 'private/page.png' })).rejects.toThrow('DENIED');
    expect(await call({ ...body, file: 'index.html' })).toMatchObject({ image: null });
    const newer = await scan();
    await expect(call(body)).rejects.toThrow('CONFLICT');
    writeFileSync(join(path, file), Buffer.alloc(data.length));
    await expect(call({ ...body, ...newer, part: 1 })).rejects.toThrow('CONFLICT');
  }));

test('a new scan retires a source reference even when file bytes are identical', () =>
  lab(async ({ root, p, path, client }) => {
    const file = 'fees.mjs';
    const code = '// not selected\r\nexport function fee() {}\r\n';
    writeFileSync(join(path, file), code);
    const digest = createHash('sha256').update(code).digest('hex');
    const call = await session(root, p.id, p.info.revision);
    const model = await localModel(client, p);
    try {
      const scan = () => call<{ index: number }>({ action: 'scan', key: randomUUID() });
      const { index } = await scan();
      const location = { action: 'source', file, digest, index, after: 1 } as const;
      const expected = { file, digest, items: ['export function fee() {}', ''], total: 3, next: null };
      expect(await call(location)).toMatchObject({ ...expected, index });
      const newer = await scan();
      expect(newer.index).toBeGreaterThan(index);
      await expect(call(location)).rejects.toThrow('CONFLICT');
      expect(await call({ ...location, ...newer })).toMatchObject({ ...expected, ...newer });
      const { id, revision } = await call<{ id: string; revision: number }>({
        action: 'create',
        key: randomUUID(),
        title: 'line check',
      });
      const key = randomUUID();
      await expect(
        call({
          action: 'submit',
          session: id,
          revision,
          key,
          text: 'review',
          mode: 'ask',
          anchor: { file, digest, index, line: 2, end: 2 },
        }),
      ).rejects.toThrow('CONFLICT');
      expect(await call({ action: 'lookup', intent: key })).toMatchObject({
        intent: { key, action: 'submit', state: 'declined', reason: 'CONFLICT' },
      });
      expect(await call({ action: 'thread', session: id, after: 0, watermark: 0 })).toMatchObject({
        total: 0,
      });
      expect(model.received).toEqual([]);
    } finally {
      model.close();
    }
  }));
test('freshly observed file bytes are required to quote source', () =>
  lab(async ({ root, p, path }) => {
    const file = 'math.ts';
    writeFileSync(join(path, file), 'export function plus(){}\n');
    const call = await session(root, p.id, p.info.revision);
    const { index } = await call<{ index: number }>({ action: 'scan', key: randomUUID() });
    const page = await call<{ items: { file: string; digest: string }[] }>({
      action: 'files',
      index,
      after: 0,
    });
    const row = page.items.find((r) => r.file === file);
    if (!row) throw Error('missing file');
    const source = { action: 'source', index, file, digest: row.digest, after: 0 } as const;
    expect(await call(source)).toMatchObject({ symbols: [{ name: 'plus', line: 1 }] });
    await expect(call({ ...source, file: '../math.ts' })).rejects.toThrow();
    const conversation = await call<{ id: string; revision: number }>({
      action: 'create',
      key: randomUUID(),
      title: 'quote',
    });
    writeFileSync(join(path, file), 'export function changed(){}\n');
    await expect(call(source)).rejects.toThrow();
    await expect(
      call({
        action: 'submit',
        session: conversation.id,
        revision: conversation.revision,
        key: randomUUID(),
        mode: 'plan',
        text: 'review',
        anchor: { index, file, digest: row.digest, line: 1, end: 1 },
      }),
    ).rejects.toThrow();
    expect(await call({ action: 'thread', session: conversation.id, watermark: 0, after: 0 })).toMatchObject({
      items: [],
    });
  }));
function browserAssets(path: string) {
  const dir = join(path, 'assets');
  mkdirSync(dir);
  const files = Object.fromEntries(
    ['index.html', 'assets/demo.js', 'assets/demo.css'].map((file) => {
      const content = file === 'index.html' ? '<html><head></head></html>' : file;
      writeFileSync(join(path, file), content);
      return [file, createHash('sha256').update(content).digest('hex')];
    }),
  );
  writeFileSync(join(path, 'manifest.json'), JSON.stringify({ build: 'a'.repeat(64), files }));
  return dir;
}
async function signedPage(
  host: Awaited<ReturnType<typeof startWeb>>,
  path: string,
  getCode: () => string,
  mode: 'chat' | 'read' | 'direct',
  registered?: { id: string; trust: number },
  version = '1.5.0',
) {
  const { id: project, trust } = registered ?? (await host.register(path));
  const connection = randomUUID();
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  let generation = 0,
    sequence = 0;
  const launch =
    mode === 'direct'
      ? await new Promise<string>((ok, no) => {
          const form = 'launch=' + host.prepareLaunch(project, () => {}).token;
          const request = http(
            host.origin + '/launch',
            {
              method: 'POST',
              headers: {
                origin: 'null',
                'content-type': 'application/x-www-form-urlencoded',
                'content-length': form.length,
              },
            },
            (response) => {
              let document = '';
              response.setEncoding('utf8');
              response.on('data', (chunk) => {
                document += chunk;
              });
              response.on('end', () => {
                const proof = /name="omni-launch" content="([^"]+)"/.exec(document)?.[1];
                if (proof) ok(proof);
                else no(Error('Launch failed'));
              });
            },
          );
          request.on('error', no);
          request.end(form);
        })
      : undefined;
  const packet = (body: WebCommand, prefer = '', wireVersion = version) => {
    const raw = JSON.stringify({
      version: wireVersion,
      build: 'a'.repeat(64),
      instance: host.instance,
      connection,
      request: randomUUID(),
      activity: false,
      ...(body.action === 'claim' || body.action === 'pair' ? {} : { project, trust }),
      ...(generation ? { generation } : {}),
      body,
    });
    const order = launch && body.action !== 'pair' ? String(++sequence) : '';
    const prefix = host.origin + '\nPOST\n/workbench/v1\n' + (order ? 'sequence ' + order + '\n' : '');
    const signature = sign('sha256', Buffer.from(prefix + raw), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('hex');
    return async () => {
      const response = await fetch(host.origin + '/workbench/v1', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: host.origin,
          ...(launch && body.action === 'pair' && { 'X-Omni-Launch': launch }),
          ...(order && { 'X-Omni-Sequence': order }),
          ...(body.action === 'pair' ? {} : { 'X-Omni-Proof': signature }),
          ...(prefer ? { Prefer: prefer } : {}),
        },
        body: raw,
      });
      return (await response.json()) as {
        ok: boolean;
        error?: string;
        result: { generation: number; cursor: number; events: unknown[]; id: string };
      };
    };
  };
  const call = (body: WebCommand, prefer = '') => packet(body, prefer)();
  const data = publicKey.export({ type: 'spki', format: 'der' }).subarray(-65).toString('hex');
  expect((await call({ action: 'pair', publicKey: data })).ok).toBe(true);
  if (mode !== 'direct') host.allow(getCode(), mode);
  const claim = await call({ action: 'claim' });
  expect(claim.ok).toBe(true);
  expect(claim.result).toEqual({
    mode: mode === 'direct' ? 'work' : mode,
    waiting: false,
    projects: [{ id: project, trust, name: 'project' }],
  });
  generation = (await call({ action: 'open' })).result.generation;
  return { call, packet, connection };
}
test('WB 1.42 identifies native Windows without leaking it into old platform enums', () =>
  lab(async ({ root, path }) => {
    browserAssets(path);
    const host = await startWeb({ root, assets: path });
    try {
      const reg = await host.register(path);
      for (const version of ['1.38.0', '1.41.0', '1.42.0']) {
        const { call } = await signedPage(host, path, () => '', 'direct', reg, version);
        const reply = await call({ action: 'buildOptions' });
        expect(reply.ok).toBe(true);
        if (process.platform === 'win32' && process.arch === 'x64') {
          expect(reply.result).toMatchObject({
            engine: 'missing',
            platform: version === '1.42.0' ? 'windows' : 'other',
          });
        }
        if (version === '1.38.0') expect(reply.result).not.toHaveProperty('duration');
        else expect(reply.result).toHaveProperty('duration', 'day');
      }
    } finally {
      await host.close();
    }
  }));

test('WB 1.29 keeps discovered effort lists scoped to the saved account and hides them from older pages', () =>
  lab(async ({ root, path, p }) => {
    browserAssets(path);
    const server = createServer((req, res) => {
      if (req.url === '/v1/chat/completions' && req.method === 'POST') {
        req.resume();
        return res
          .writeHead(200, { 'content-type': 'text/event-stream' })
          .end(
            'data: ' +
              JSON.stringify({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }) +
              '\n\n' +
              'data: ' +
              JSON.stringify({ choices: [], usage: { prompt_tokens: 15, completion_tokens: 6 } }) +
              '\n\ndata: [DONE]\n\n',
          );
      }
      if (req.url !== '/v1/models' || req.method !== 'GET') return res.writeHead(400).end();
      return res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ data: [{ id: 'model', reasoning_efforts: ['MAX', 'LOW', 'HIGH'] }] }));
    });
    const host = await startWeb({ root, assets: path });
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('No port');
      const reg = await host.register(path);
      const { call, packet } = await signedPage(host, path, () => '', 'direct', reg, '1.29.0');
      const config = {
        action: 'modelConfigure',
        name: 'local test',
        provider: 'local',
        port: address.port,
        model: 'model',
      } as const;
      const first = await call({ ...config, revision: 0, key: randomUUID() });
      expect(first.ok).toBe(true);
      const connection = first.result.id;
      const { id: session } = await p.conversations.create({ title: 'Adaptive' });
      const initial = await call({
        action: 'submit',
        mode: 'ask',
        session,
        family: 'direct',
        revision: 1,
        text: 'hello',
        key: randomUUID(),
        binding: { revision: 1, connection, model: 'model', reasoning: 'high' },
      });
      expect(initial.ok).toBe(true);
      expect(await p.run(initial.result.id).result(AbortSignal.timeout(5000))).toMatchObject({
        state: 'completed',
      });
      const read = { action: 'modelConnections', session } as const;
      expect(await call(read)).toMatchObject({ result: { selectedTuning: { reasoning: 'high' } } });
      expect((await call({ action: 'modelDiscover', connection })).ok).toBe(true);
      expect((await call({ ...config, replace: connection, revision: 1, key: randomUUID() })).ok).toBe(true);
      expect(await call(read)).toMatchObject({
        ok: true,
        result: {
          items: [{ id: connection, reportedEfforts: [{ model: 'model', efforts: ['low', 'high', 'max'] }] }],
          selectedTuning: { reasoning: 'max' },
        },
      });
      for (const version of ['1.28.0', '1.27.0']) {
        const prior = await packet(read, '', version)();
        expect(prior).toMatchObject({ ok: true, result: { items: [{ id: connection }] } });
        expect(JSON.stringify(prior)).not.toContain('reportedEfforts');
      }
    } finally {
      await host.close();
      server.close();
      server.closeAllConnections();
    }
  }));
test('WB 1.30 retains the slider position separately and projects only the effective window to earlier pages', () =>
  lab(async ({ root, path, p, client }) => {
    browserAssets(path);
    const model = await localModel(client, p);
    const host = await startWeb({ root, assets: path });
    try {
      const reg = await host.register(path);
      const { call, packet } = await signedPage(host, path, () => '', 'direct', reg, '1.30.0');
      const { id: session } = await p.conversations.create({ title: 'Exact window' });
      const send = {
        action: 'submit',
        family: 'direct',
        mode: 'ask',
        session,
        revision: 1,
        text: 'hello',
        key: randomUUID(),
        binding: { revision: 1, contextWindow: 25991, contextPreset: 2 },
      } as const;
      const reply = await call(send);
      expect(reply.ok).toBe(true);
      expect(await p.run(reply.result.id).result(AbortSignal.timeout(5000))).toMatchObject({
        state: 'completed',
      });
      const read = { action: 'modelConnections', session } as const;
      expect(await call(read)).toMatchObject({
        result: { selectedTuning: { contextWindow: 25991, contextPreset: 2 } },
      });
      for (const version of ['1.29.0', '1.28.0']) {
        const prior = await packet(read, '', version)();
        expect(prior).toMatchObject({ ok: true, result: { selectedTuning: { contextWindow: 25991 } } });
        expect(prior.result).not.toHaveProperty('selectedTuning.contextPreset');
      }
      expect(model.received).toHaveLength(1);
      expect(JSON.stringify(model.received)).not.toContain('contextPreset');
    } finally {
      await host.close();
      model.close();
    }
  }));
test('WB 1.27 omits tuning and usage on the wire while WB 1.28 restores them for the same session', () =>
  lab(async ({ root, path, p, client }) => {
    browserAssets(path);
    const model = await localModel(client, p);
    const host = await startWeb({ root, assets: path });
    try {
      const reg = await host.register(path);
      const prior = await signedPage(host, path, () => '', 'direct', reg, '1.27.0');
      const current = await signedPage(host, path, () => '', 'direct', reg, '1.28.0');
      const { id: session } = await p.conversations.create({ title: 'Versions' });
      const send = {
        action: 'submit',
        session,
        mode: 'ask',
        family: 'direct',
        revision: 1,
        text: 'Example',
        binding: { revision: 1, contextWindow: 25991 },
      } as const;
      expect(await prior.call({ ...send, key: randomUUID() })).toMatchObject({ ok: false });
      const reply = await current.call({ ...send, key: randomUUID() });
      expect(reply.ok).toBe(true);
      expect(await p.run(reply.result.id).result(AbortSignal.timeout(5000))).toMatchObject({
        state: 'completed',
      });
      const models = { action: 'modelConnections', session } as const;
      const thread = { action: 'thread', session, after: 0, watermark: 0 } as const;
      const oldModels = await prior.call(models);
      const oldThread = await prior.call(thread);
      expect(oldModels.ok && oldThread.ok).toBe(true);
      for (const key of ['capabilities', 'fallbackWindow', 'selectedTuning'])
        expect(oldModels.result).not.toHaveProperty(key);
      expect(oldThread.result).toMatchObject({ family: 'direct', total: 1 });
      expect(oldThread.result).not.toHaveProperty('contextUsage');
      expect(await current.call(models)).toMatchObject({
        ok: true,
        result: { capabilities: [], fallbackWindow: 32768, selectedTuning: { contextWindow: 25991 } },
      });
      expect(await current.call(thread)).toMatchObject({
        ok: true,
        result: { contextUsage: { window: 25991, input: 15 } },
      });
      expect(model.received).toHaveLength(1);
    } finally {
      await host.close();
      model.close();
    }
  }));
test('WB 1.14 retains a direct run across old read views and refuses an old Work submit', () =>
  lab(async ({ root, path, p }) => {
    browserAssets(path);
    let code = '';
    const host = await startWeb({
      root,
      assets: path,
      notice: (value) => {
        code = value;
      },
    });
    try {
      const reg = await host.register(path);
      const old = await signedPage(host, path, () => code, 'chat', reg, '1.13.0');
      const page = await signedPage(host, path, () => code, 'chat', reg, '1.14.0');
      const chat = await p.conversations.create({ title: 'Direct mode' });
      const body = {
        action: 'submit',
        mode: 'work',
        text: 'Local edit',
        session: chat.id,
        revision: 1,
        key: randomUUID(),
      } as const;
      expect((await old.call(body)).ok).toBe(false);
      const current = await page.call(body);
      expect(current).toMatchObject({ ok: true, result: { mode: 'work' } });
      const view = { action: 'thread', session: chat.id, after: 0, watermark: 0 } as const;
      for (const [reader, mode] of [
        [old, 'build'],
        [page, 'work'],
      ] as const)
        expect(await reader.call(view)).toMatchObject({
          ok: true,
          result: { total: 1, items: [{ mode, id: current.result.id }] },
        });
      expect(await p.approvals()).toEqual([]);
    } finally {
      await host.close();
    }
  }));
test('WB08 the current page cannot downgrade a destructive command and read grants cannot clear', () =>
  lab(async ({ root, path, p }) => {
    browserAssets(path);
    let code = '';
    const host = await startWeb({
      root,
      assets: path,
      notice: (v) => {
        code = v;
      },
    });
    try {
      const reg = await host.register(path);
      const page = await signedPage(host, path, () => code, 'chat', reg, '1.6.0');
      const reader = await signedPage(host, path, () => code, 'read', reg, '1.6.0');
      const c = await p.conversations.create({ title: 'keep' });
      const view = await page.call({ action: 'thread', session: c.id, after: 0, watermark: 0 });
      const target = { session: c.id, revision: 1, watermark: view.result.cursor };
      const legacy = {
        action: 'change',
        state: 'clear',
        session: c.id,
        revision: 1,
        key: randomUUID(),
      } as const;
      for (const version of ['1.6.0', '1.5.0', '1.0.0']) {
        expect(await page.packet(legacy, '', version)()).toMatchObject({
          ok: false,
          error: 'VERSION',
          accepted: 'no',
        });
      }
      const upgraded = await signedPage(host, path, () => code, 'chat', reg, '1.5.0');
      expect(await upgraded.packet({ action: 'clearPreview', ...target }, '', '1.6.0')()).toMatchObject({
        ok: true,
      });
      expect(await upgraded.call(legacy)).toMatchObject({ ok: false, error: 'VERSION', accepted: 'no' });
      const preview = await reader.call({ action: 'clearPreview', ...target });
      expect(preview).toMatchObject({ ok: true, result: { ...target, hasDraft: false, draftRevision: 0 } });
      const digest = Reflect.get(preview.result, 'digest');
      const clear = { action: 'clearSession', ...target, digest, key: randomUUID() } as const;
      expect(await reader.call(clear)).toMatchObject({ ok: false, error: 'DENIED', accepted: 'no' });
      const signed = page.packet(clear);
      await p.trust(false);
      expect(await signed()).toMatchObject({ ok: false, accepted: 'no' });
      expect((await c.get()).state).toBe('open');
    } finally {
      await host.close();
    }
  }));
test('WB08 draft revision, intervention and digest are checked at clear even without new session events', () =>
  lab(async ({ root, p }) => {
    const call = await session(root, p.id, p.info.revision);
    const c = await p.conversations.create({ title: 'Draft' });
    const head = await call<ThreadPage>({ action: 'thread', session: c.id, after: 0, watermark: 0 });
    const target = { session: c.id, revision: head.current.revision, watermark: head.cursor };
    const preview = () => call<ClearPreview>({ action: 'clearPreview', ...target });
    const clear = (digest: string) =>
      ({ action: 'clearSession', ...target, digest, key: randomUUID() }) as const;
    const original = await preview();
    expect(original).toMatchObject({
      ...target,
      project: p.id,
      trust: p.info.revision,
      hasDraft: false,
      intervention: false,
    });
    const save = {
      action: 'save',
      session: c.id,
      key: randomUUID(),
      text: 'private scratch',
      revision: 0,
    } as const;
    await call(save);
    const stale = clear(original.digest);
    await expect(call(stale)).rejects.toThrow('CONFLICT');
    await expect(call(stale)).rejects.toThrow('REVIEW');
    expect(await call({ action: 'lookup', intent: stale.key })).toMatchObject({
      intent: { action: 'clearSession', state: 'declined', reason: 'CONFLICT', reference: c.id },
    });
    const next = await preview();
    expect(next).toMatchObject({ hasDraft: true, draftRevision: 1 });
    expect(JSON.stringify(next)).not.toContain(save.text);
    await expect(call(clear('0'.repeat(64)))).rejects.toThrow('CONFLICT');
    await call({ action: 'ar.intervene', session: c.id, kinds: ['takeover'], key: randomUUID() });
    await expect(call(clear(next.digest))).rejects.toThrow('CONFLICT');
    const updated = await preview();
    expect(updated.intervention).toBe(true);
    expect(updated.digest).not.toBe(next.digest);
    expect(await call({ action: 'draft', session: c.id })).toMatchObject({ text: save.text, revision: 1 });
    await p.conversations.create({ title: 'other session' });
    const confirmed = clear(updated.digest);
    expect(await call(confirmed)).toMatchObject({ state: 'cleared', revision: 2, id: c.id });
    expect(await call(confirmed)).toMatchObject({ duplicate: true, revision: 2, id: c.id });
    await expect(call({ ...confirmed, digest: next.digest })).rejects.toThrow('CONFLICT');
    await expect(preview()).rejects.toThrow('DENIED');
    await expect(call({ action: 'draft', session: c.id })).rejects.toThrow('DENIED');
  }));
test('WB08 a preview cannot be exchanged across conversations or projects at the same revision', () =>
  lab(async ({ root, client, path, p }) => {
    const other = join(path, '..', 'secondary');
    mkdirSync(other);
    const q = await client.projects.open({ path: other });
    const peer = await session(root, q.id, (await q.trust(true)).revision);
    const call = await session(root, p.id, p.info.revision);
    const a = await p.conversations.create({ title: 'duplicate' });
    const b = await p.conversations.create({ title: 'duplicate' });
    const c = await q.conversations.create({ title: 'duplicate' });
    const { cursor: watermark } = await call<ThreadPage>({
      action: 'thread',
      session: a.id,
      after: 0,
      watermark: 0,
    });
    const { digest } = await call<ClearPreview>({
      action: 'clearPreview',
      session: a.id,
      revision: 1,
      watermark,
    });
    for (const [row, send] of [
      [b, call],
      [c, peer],
    ] as const) {
      const head = await send<ThreadPage>({ action: 'thread', session: row.id, after: 0, watermark: 0 });
      const target = { session: row.id, revision: 1, watermark: head.cursor };
      const local = await send<ClearPreview>({ action: 'clearPreview', ...target });
      expect(local.digest).not.toBe(digest);
      await expect(send({ action: 'clearSession', ...target, digest, key: randomUUID() })).rejects.toThrow(
        'CONFLICT',
      );
      expect(await row.get()).toMatchObject({ state: 'open', revision: 1 });
    }
    expect(await a.get()).toMatchObject({ state: 'open', revision: 1 });
  }));
test('WB08 two restarts preserve the original clear receipt but invalidate unused previews', () =>
  lab(async ({ root, client, p, stop }) => {
    const project = p.id,
      trust = p.info.revision;
    const call = await session(root, project, trust);
    const prepare = async (title: string) => {
      const row = await p.conversations.create({ title });
      const { cursor } = await call<ThreadPage>({
        action: 'thread',
        session: row.id,
        after: 0,
        watermark: 0,
      });
      const target = { session: row.id, revision: 1, watermark: cursor };
      const { digest } = await call<ClearPreview>({ action: 'clearPreview', ...target });
      return { action: 'clearSession', ...target, digest, key: randomUUID() } as const;
    };
    const accepted = await prepare('first');
    expect(await call(accepted)).toMatchObject({ state: 'cleared', revision: 2 });
    const unused = await prepare('second');
    client.close();
    await stop();
    for (let i = 0; i < 2; i++) {
      const daemon = await startDaemon(root);
      try {
        const read = await session(root, project, trust);
        expect(await read({ action: 'lookup', intent: accepted.key })).toMatchObject({
          intent: { action: accepted.action, state: 'accepted', reference: accepted.session, revision: 2 },
        });
        expect(await read(accepted)).toMatchObject({ id: accepted.session, duplicate: true, revision: 2 });
        await expect(read(unused)).rejects.toThrow(i ? 'REVIEW' : 'CONFLICT');
        expect(await read({ action: 'lookup', intent: unused.key })).toMatchObject({
          intent: { action: unused.action, state: 'declined', reference: unused.session, reason: 'CONFLICT' },
        });
        const head = await read<ThreadPage>({
          action: 'thread',
          session: unused.session,
          after: 0,
          watermark: 0,
        });
        expect(head.current).toMatchObject({ state: 'open', revision: 1 });
        const fresh = await read<ClearPreview>({
          action: 'clearPreview',
          session: unused.session,
          revision: 1,
          watermark: unused.watermark,
        });
        expect(fresh.digest).not.toBe(unused.digest);
      } finally {
        await daemon.close();
      }
    }
  }));
test('WB08 a completed turn invalidates a clear preview, and archived drafts remain private', () =>
  lab(async ({ root, client, p }) => {
    const model = await localModel(client, p);
    try {
      const call = await session(root, p.id, p.info.revision);
      const c = await p.conversations.create({ title: 'History' });
      const head = async () => call<ThreadPage>({ action: 'thread', session: c.id, after: 0, watermark: 0 });
      const target = async () => {
        const h = await head();
        return { session: c.id, revision: h.current.revision, watermark: h.cursor };
      };
      const before = await target();
      const preview = await call<ClearPreview>({ action: 'clearPreview', ...before });
      await (await c.submit({ mode: 'ask', text: 'Hello', requestKey: randomUUID() })).result();
      expect((await head()).current.revision).toBe(before.revision);
      await expect(
        call({ action: 'clearSession', ...before, key: randomUUID(), digest: preview.digest }),
      ).rejects.toThrow('CONFLICT');
      await expect(call({ action: 'clearPreview', ...before })).rejects.toThrow('CONFLICT');
      expect((await head()).total).toBe(1);
      await call({ action: 'save', session: c.id, key: randomUUID(), revision: 0, text: 'archived note' });
      const open = await target();
      const last = await call<ClearPreview>({ action: 'clearPreview', ...open });
      await c.change('archive');
      await expect(
        call({ action: 'clearSession', ...open, key: randomUUID(), digest: last.digest }),
      ).rejects.toThrow('CONFLICT');
      await expect(call({ action: 'draft', session: c.id })).rejects.toThrow('DENIED');
      const current = await target();
      const archived = await call<ClearPreview>({ action: 'clearPreview', ...current });
      expect(archived.hasDraft).toBe(true);
      expect(JSON.stringify(archived)).not.toContain('archived note');
      expect(
        await call({ action: 'clearSession', ...current, key: randomUUID(), digest: archived.digest }),
      ).toMatchObject({ state: 'cleared' });
      expect((await c.get()).history).toEqual([]);
      expect(model.received.length).toBe(1);
    } finally {
      model.close();
    }
  }));
test('WB03 renewing a project retires its old grants before a late read or write can remove the new registration', () =>
  lab(async ({ root, path, p, client }) => {
    browserAssets(path);
    let code = '';
    const host = await startWeb({
      root,
      assets: path,
      notice: (v) => {
        code = v;
      },
    });
    try {
      const old = await signedPage(host, path, () => code, 'chat');
      const idle = await signedPage(host, path, () => code, 'read');
      const late = old.packet({ action: 'create', key: randomUUID(), title: 'retired' });
      await p.trust(false);
      await (await client.projects.open({ path })).trust(true);
      const registration = await host.register(path);
      const fresh = await signedPage(host, path, () => code, 'chat', registration);
      const locked = { ok: false, error: 'LOCKED', accepted: 'no' };
      expect(await idle.call({ action: 'usage' })).toMatchObject(locked);
      expect(await late()).toMatchObject(locked);
      const second = await signedPage(host, path, () => code, 'read', registration);
      expect((await fresh.call({ action: 'usage' })).ok).toBe(true);
      expect((await second.call({ action: 'usage' })).ok).toBe(true);
      expect(await p.conversations.list()).toEqual([]);
    } finally {
      await host.close();
    }
  }));
test.each(['directory', 'file'])(
  'WB03 a replacement %s invalidates even the idle grant after the original root returns',
  (kind) =>
    lab(async ({ root, path, p }) => {
      browserAssets(path);
      let code = '';
      const host = await startWeb({
        root,
        assets: path,
        notice: (v) => {
          code = v;
        },
      });
      try {
        const reader = await signedPage(host, path, () => code, 'read');
        const idle = await signedPage(host, path, () => code, 'chat');
        const late = idle.packet({ action: 'create', key: randomUUID(), title: 'retired' });
        const moved = path + '-away';
        renameSync(path, moved);
        if (kind === 'file') writeFileSync(path, 'replacement');
        else mkdirSync(path);
        const refusal = await reader.call({ action: 'usage' });
        renameSync(path, path + '-replacement');
        renameSync(moved, path);
        const locked = { ok: false, error: 'LOCKED', accepted: 'no' };
        expect(refusal).toMatchObject(locked);
        expect(refusal).not.toHaveProperty('result');
        expect(host.list()).toEqual([]);
        const fresh = await signedPage(host, path, () => code, 'read');
        expect(await late()).toMatchObject(locked);
        expect(await reader.call({ action: 'usage' })).toMatchObject(locked);
        expect((await fresh.call({ action: 'usage' })).ok).toBe(true);
        expect(await p.conversations.list()).toEqual([]);
      } finally {
        await host.close();
      }
    }),
);
test('WB03 the launcher detects root replacement while the page is idle', () =>
  lab(async ({ root, path, p }) => {
    browserAssets(path);
    let code = '';
    const retired: string[] = [];
    const host = await startWeb({
      root,
      assets: path,
      notice: (v) => {
        code = v;
      },
      invalidated: (id) => retired.push(id),
    });
    try {
      const idle = await signedPage(host, path, () => code, 'chat');
      const late = idle.packet({ action: 'create', key: randomUUID(), title: 'after restore' });
      renameSync(path, path + '-away');
      mkdirSync(path);
      await expect(host.register(path, true)).rejects.toThrow('CONFLICT');
      renameSync(path, path + '-replacement');
      renameSync(path + '-away', path);
      const fresh = await signedPage(host, path, () => code, 'read');
      expect(await late()).toMatchObject({ ok: false, error: 'LOCKED', accepted: 'no' });
      expect(retired).toEqual([p.id]);
      expect((await fresh.call({ action: 'usage' })).ok).toBe(true);
      expect(await p.conversations.list()).toEqual([]);
    } finally {
      await host.close();
    }
  }));
test('WB03 registering a redirected canonical root cannot silently trust its replacement', () =>
  lab(async ({ root, path, client, p }) => {
    browserAssets(path);
    let code = '';
    const host = await startWeb({
      root,
      assets: path,
      notice: (v) => {
        code = v;
      },
    });
    try {
      const idle = await signedPage(host, path, () => code, 'read');
      expect(host.localProjects().get(p.id)).toEqual(path);
      const target = path + '-other';
      mkdirSync(target);
      const other = await client.projects.open({ path: target });
      renameSync(path, path + '-away');
      symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
      await expect(host.register(path, true)).rejects.toThrow('CONFLICT');
      expect(host.localProjects().size).toBe(0);
      expect((await client.call('projects.status', { project: other.id })).trusted).toBe(false);
      expect(await idle.call({ action: 'usage' })).toMatchObject({ ok: false, error: 'LOCKED' });
    } finally {
      await host.close();
    }
  }));
test('WB03 a failed status read or a draft revision conflict does not revoke the project', () =>
  lab(async ({ root, path, p }) => {
    browserAssets(path);
    let code = '';
    const host = await startWeb({
      root,
      assets: path,
      notice: (v) => {
        code = v;
      },
    });
    try {
      const { call } = await signedPage(host, path, () => code, 'chat');
      const c = await p.conversations.create({ title: 'one' });
      renameSync(path, path + '-away');
      const unavailable = await call({ action: 'usage' });
      renameSync(path + '-away', path);
      expect(unavailable).toMatchObject({ ok: false, error: 'FAILED', accepted: 'no' });
      const save = { action: 'save' as const, session: c.id, text: 'only draft', revision: 0 };
      expect((await call({ ...save, key: randomUUID() })).ok).toBe(true);
      expect(await call({ ...save, key: randomUUID() })).toMatchObject({
        ok: false,
        error: 'CONFLICT',
        accepted: 'unknown',
      });
      expect(await call({ action: 'draft', session: c.id })).toMatchObject({
        result: { revision: 1, text: 'only draft' },
      });
    } finally {
      await host.close();
    }
  }));
test('WB05 a repeated signed write is denied without claiming its original was never dispatched', () =>
  lab(async ({ root, path, p }) => {
    browserAssets(path);
    let code = '';
    const host = await startWeb({
      root,
      assets: path,
      notice: (v) => {
        code = v;
      },
    });
    try {
      const { packet, call } = await signedPage(host, path, () => code, 'chat');
      const key = randomUUID();
      const write = packet({ action: 'create', key, title: 'only once' });
      const results = await Promise.all([write(), write()]);
      const original = results.find((r) => r.ok);
      expect(original).toBeDefined();
      const repeated = { ok: false, error: 'DENIED', accepted: 'unknown' };
      expect(results.filter((r) => !r.ok)).toMatchObject([repeated]);
      expect(await write()).toMatchObject(repeated);
      expect(await call({ action: 'lookup', intent: key })).toMatchObject({
        result: { intent: { key, state: 'accepted', reference: original?.result.id } },
      });
      expect(await p.conversations.list()).toHaveLength(1);
      const read = packet({ action: 'usage' });
      expect((await read()).ok).toBe(true);
      const notSent = { ok: false, error: 'DENIED', accepted: 'no' };
      expect(await read()).toMatchObject(notSent);
      const viewer = await signedPage(host, path, () => code, 'read');
      const denied = viewer.packet({ action: 'create', key: randomUUID(), title: 'never sent' });
      expect(await denied()).toMatchObject(notSent);
      expect(await denied()).toMatchObject(notSent);
      expect(await p.conversations.list()).toHaveLength(1);
    } finally {
      await host.close();
    }
  }));
test.each(['page', 'trust', 'shutdown'])('WB07 waits only at the watermark and stops on %s', (end) =>
  lab(async ({ root, path, p }) => {
    browserAssets(path);
    let code = '';
    const host = await startWeb({
      root,
      assets: path,
      notice: (value) => {
        code = value;
      },
    });
    try {
      const { call, connection } = await signedPage(host, path, () => code, 'read');
      const after = (await call({ action: 'snapshot', after: 0, watermark: 0 })).result.cursor;
      const body = { action: 'events' as const, after };
      const pending = call(body, 'wait=2');
      await delay(75);
      expect((await call(body)).result.events).toEqual([]);
      expect((await call(body, 'wait=2')).result.events).toEqual([]);
      expect((await call({ action: 'scan', key: randomUUID() }, 'wait=2')).error).toBe('DENIED');
      await p.conversations.create({ title: 'first change' });
      const batch = (await pending).result;
      expect(batch.events).toHaveLength(1);
      expect(batch.cursor).toBe(after + 1);
      expect((await call(body, 'wait=2')).result).toEqual(batch);
      const waiting = call({ ...body, after: batch.cursor }, 'wait=2');
      await delay(80);
      if (end === 'page') {
        host.revoke(connection);
        await p.conversations.create({ title: 'after revocation' });
      } else if (end === 'trust') {
        await p.trust(false);
      } else await host.close();
      expect(await waiting).toMatchObject({ ok: false, error: 'LOCKED' });
      expect(await waiting).not.toHaveProperty('result');
    } finally {
      await host.close();
    }
  }),
);

test('closing a Web gateway drains an incomplete request, even with concurrent callers', () =>
  lab(async ({ root, path, p }) => {
    browserAssets(path);
    const gateway = await startWeb({ root, assets: path, notice: () => {} });
    const { host, port } = new URL(gateway.origin);
    const peer = createConnection({ host: '127.0.0.1', port: Number(port) });
    peer.on('error', () => {});
    peer.resume();
    const gone = new Promise<void>((resolve) => peer.once('close', resolve));
    const timeout = new AbortController();
    let first: Promise<void> | undefined;
    try {
      await once(peer, 'connect');
      peer.write(
        [
          'POST /workbench/v1 HTTP/1.1',
          'Host: ' + host,
          'Origin: ' + gateway.origin,
          'Content-Type: application/json',
          'Content-Length: 32',
          '',
          '{',
        ].join('\r\n'),
      );
      // Complete another request so the slow connection has reached the server.
      const check = await fetch(gateway.origin + '/info');
      expect(check.ok).toBe(true);
      await check.json();
      expect(peer.destroyed).toBe(false);
      first = gateway.close();
      const outcomes: string[] = [];
      await Promise.race([
        Promise.all([
          first.then(() => outcomes.push('first')),
          gateway.close().then(() => outcomes.push('second')),
          gone,
        ]),
        delay(1500, null, { signal: timeout.signal }),
      ]);
      expect(outcomes).toEqual(['first', 'second']);
      expect(peer.destroyed).toBe(true);
      expect(await p.conversations.list()).toHaveLength(0);
    } finally {
      timeout.abort();
      peer.destroy();
      await first;
      await gateway.close();
    }
  }));

test('only manifest assets and exact same-origin requests enter a loopback gateway', () =>
  lab(async ({ root, path }) => {
    const dir = browserAssets(path);
    const opts = { root, assets: path, notice: () => {} };
    const host = await startWeb(opts);
    try {
      const r = await fetch(host.origin + '/');
      expect(r.status).toBe(200);
      expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(r.headers.get('cache-control')).toBe('no-store');
      expect(r.headers.get('referrer-policy')).toBe('no-referrer');
      expect(r.headers.has('access-control-allow-origin')).toBe(false);
      expect(r.headers.get('content-security-policy')).toContain("connect-src 'self'");
      expect((await fetch(host.origin + '/manifest.json')).status).toBe(404);
      const req = (method: string, headers: Record<string, string>) =>
        new Promise<number | undefined>((ok, no) => {
          const request = http(host.origin + '/workbench/v1', { method, headers }, (res) => {
            res.resume();
            ok(res.statusCode);
          });
          request.on('error', no);
          request.end();
        });
      for (const headers of [
        { host: 'elsewhere.local' },
        { origin: 'https://example.invalid' },
        { origin: 'null' },
        { 'x-forwarded-for': '127.0.0.1' },
        { 'sec-fetch-site': 'cross-site' },
      ]) {
        expect(
          await req('POST', { 'content-type': 'application/json', origin: host.origin, ...headers }),
        ).toBe(403);
      }
      expect(await req('OPTIONS', {})).toBe(403);
    } finally {
      await host.close();
    }
    writeFileSync(join(dir, 'demo.js'), 'changed');
    await expect(startWeb(opts)).rejects.toThrow('VERSION');
  }));

test('ARCS keeps a directed cycle distinct from execution prerequisites, with optimistic revisions', () =>
  lab(async ({ root, p }) => {
    const call = await session(root, p.id, p.info.revision);
    for (const id of ['base', 'extension', 'consumer']) {
      await call({ action: 'ar.subject', key: randomUUID(), id, kind: 'workstream' });
    }
    const pairs = [
      ['base', 'extension'],
      ['extension', 'consumer'],
      ['consumer', 'base'],
    ] as const;
    for (const [source, target] of pairs) {
      const rel = await call<{ value: { id: string; revision: number } }>({
        action: 'ar.propose',
        key: randomUUID(),
        source,
        target,
        types: ['synchronization'],
        direction: 'both',
        topics: ['published'],
        contracts: [],
        obligations: [],
        until: Date.now() + 60000,
      });
      const activate = {
        action: 'ar.activate',
        id: rel.value.id,
        revision: rel.value.revision,
        key: randomUUID(),
      } as const;
      await call(activate);
      await expect(call({ ...activate, key: randomUUID() })).rejects.toThrow();
    }
    const graph = await call<{ value: { subjects: string[]; paths: string[][]; complete: boolean } }>({
      action: 'ar.graph',
      subject: 'base',
      depth: 3,
      offset: 0,
    });
    expect(graph.value.subjects.sort()).toEqual(['base', 'consumer', 'extension']);
    expect(graph.value.complete).toBe(true);
    expect(graph.value.paths.every((path) => path[0] === 'base')).toBe(true);
    await expect(call({ action: 'ar.graph', subject: 'elsewhere', depth: 3, offset: 0 })).rejects.toThrow();
  }));

test('history cannot cross a stale cursor, cleared conversation or trust cycle', () =>
  lab(async ({ root, path, p, client }) => {
    const model = await localModel(client, p);
    try {
      const call = await session(root, p.id, p.info.revision);
      const thread = await p.conversations.create({ title: 'window' });
      const head = { action: 'thread', session: thread.id, after: 0, watermark: 0 } as const;
      type Window = {
        items: { id: string; input: string }[];
        cursor: number;
        next: number | null;
        total: number;
      };
      for (let n = 0; n < 5; n++) {
        const run = await thread.submit({ mode: 'ask', requestKey: randomUUID(), text: 'turn-' + n });
        await run.result();
      }
      const first = await call<Window>(head);
      expect(first.items.map((item) => item.input)).toEqual(['turn-4', 'turn-3', 'turn-2', 'turn-1']);
      expect(first).toMatchObject({ total: 5, next: 4 });
      expect(await call(head)).toEqual(first);
      const next = { ...head, after: 4, watermark: first.cursor };
      expect(await call(next)).toMatchObject({ total: 5, next: null, items: [{ input: 'turn-0' }] });
      await p.conversations.create({ title: 'independent' });
      await expect(call(next)).rejects.toThrow('CONFLICT');
      const changed = await thread.submit({ mode: 'ask', requestKey: randomUUID(), text: 'new head' });
      await changed.result();
      const latest = await call<Window>(head);
      expect(latest).toMatchObject({ total: 6, next: 4 });
      expect(latest.items.map((item) => item.input)).toEqual(['new head', 'turn-4', 'turn-3', 'turn-2']);
      expect(await call(head)).toEqual(latest);
      await p.trust(false);
      await expect(call(head)).rejects.toThrow('DENIED');
      const trusted = await (await client.projects.open({ path })).trust(true);
      const fresh = await session(root, p.id, trusted.revision);
      expect(await fresh(head)).toMatchObject({ items: [], next: null, total: 0 });
      await thread.change('clear');
      await expect(fresh(head)).rejects.toThrow('DENIED');
    } finally {
      model.close();
    }
  }));

test('model scope tracks the original disclosure, guards revisions and never discloses a private route', () =>
  lab(async ({ root, client, p }) => {
    const call = await session(root, p.id, p.info.revision);
    const scope = { action: 'modelScope' } as const;
    await expect(call(scope)).resolves.toMatchObject({ model: null, approval: null });
    const policy = { project: p.id, tokens: 50000, rate: 1, cost: 100000 };
    await client.call('model.set', {
      ...policy,
      key: 'loop',
      revision: 0,
      model: 'local',
      provider: 'local',
      endpoint: 'http://127.0.0.1:3210/private_gateway/v1',
    });
    const local = await call(scope);
    expect(local).toMatchObject({ model: { origin: 'http://127.0.0.1:3210', revision: 1 } });
    expect(JSON.stringify(local)).not.toContain('private_gateway');
    await client.call('model.set', {
      ...policy,
      key: 'external',
      revision: 1,
      provider: 'go',
      model: 'deepseek-v4.1-flash',
      endpoint: 'https://opencode.ai/inference/go/openai/v1',
    });
    const thread = await p.conversations.create({ title: 'fixture-only' });
    const text = 'Stop at the approval boundary';
    const run = await thread.submit({ text, mode: 'plan', requestKey: randomUUID() });
    expect((await run.result(AbortSignal.timeout(4000))).state).toBe('approval');
    const [a] = await p.approvals();
    if (!a) throw Error('Missing disclosure');
    const { id, digest, revision } = a;
    const approval = { id, digest, revision };
    const data = await call({ ...scope, approval });
    expect(data).toMatchObject({
      model: { origin: 'https://opencode.ai', revision: 2 },
      usage: { requests: 0, tokens: 0 },
      approval: {
        ...approval,
        mode: 'plan',
        promptUnits: a.scope.prompt.length,
        contextUnits: a.scope.prompt.length - text.length,
      },
    });
    expect(JSON.stringify(data)).not.toContain(text);
    await expect(call({ ...scope, approval: { ...approval, digest: '0'.repeat(64) } })).rejects.toThrow(
      'CONFLICT',
    );
    await expect(call({ ...scope, approval: { ...approval, revision: revision + 1 } })).rejects.toThrow(
      'CONFLICT',
    );
    await expect(call({ ...scope, approval: { ...approval, id: randomUUID() } })).rejects.toThrow('DENIED');
    await p.decide(id, revision, 'reject');
    await expect(call({ ...scope, approval })).rejects.toThrow('CONFLICT');
    await expect(call(scope)).resolves.toMatchObject({ usage: { requests: 0, tokens: 0, unknown: 0 } });
    await p.trust(false);
    await expect(call(scope)).rejects.toThrow('DENIED');
  }));

test('workspace text search passes binary data without disclosing it or losing later matches', () =>
  lab(async ({ root, p, path }) => {
    const call = await session(root, p.id, p.info.revision);
    const text = Array.from({ length: 205 }, (_, i) => 'export const word' + i + ' = ' + i).join('\r\n');
    writeFileSync(join(path, 'a.bin'), Buffer.from([0xfe, 0x00, 0xff]));
    writeFileSync(join(path, 'b.txt'), 'A\0B');
    writeFileSync(join(path, 'c.ts'), 'token=synthetic-local-fixture');
    writeFileSync(join(path, '.env'), 'ignored');
    writeFileSync(join(path, 'z.ts'), text);
    const { index } = await call<{ index: number }>({ action: 'scan', key: randomUUID() });
    const { items } = await call<{ items: { file: string; digest: string }[] }>({
      action: 'files',
      index,
      after: 0,
    });
    expect(items.map((item) => item.file)).not.toContain('.env');
    for (const name of ['a.bin', 'b.txt', 'c.ts']) {
      const item = items.find((x) => x.file === name);
      if (!item) throw Error('fixture missing');
      await expect(
        call({ action: 'source', index, after: 0, file: item.file, digest: item.digest }),
      ).rejects.toThrow('DENIED');
    }
    const z = items.find((x) => x.file === 'z.ts');
    if (!z) throw Error('fixture missing');
    expect(await call({ action: 'search', index, query: 'word204', after: 0 })).toMatchObject({
      matches: [{ file: 'z.ts', line: 205, digest: z.digest }],
    });
    const input = { action: 'source', index, file: z.file, digest: z.digest, after: 0 } as const;
    const first = await call<{ items: string[]; symbols: unknown[]; next: number; truncated: boolean }>(
      input,
    );
    expect([first.items.length, first.symbols.length, first.next, first.truncated]).toEqual([
      200,
      128,
      200,
      true,
    ]);
    expect(await call({ ...input, after: first.next })).toMatchObject({
      items: text.split('\r\n').slice(200),
      next: null,
    });
    await call({ action: 'scan', key: randomUUID() });
    await expect(call(input)).rejects.toThrow('CONFLICT');
    await expect(call({ action: 'search', index, after: 0, query: 'word204' })).rejects.toThrow('CONFLICT');
  }));
test('a failed scan keeps the last index, original receipt and cursor through two restarts', () =>
  lab(async ({ root, path, p, client, stop }) => {
    const project = p.id,
      trust = p.info.revision;
    const first = await session(root, project, trust);
    const input = join(path, 'file.ts'),
      alias = join(path, 'linked.ts');
    writeFileSync(input, 'const x = 1;');
    const accepted = { action: 'scan', key: randomUUID() } as const;
    const { index } = await first<{ index: number }>(accepted);
    const snapshot = { action: 'snapshot', after: 0, watermark: 0 } as const;
    const { cursor } = await first<{ cursor: number }>(snapshot);
    const failed = { action: 'scan', key: randomUUID() } as const;
    linkSync(input, alias);
    await expect(first(failed)).rejects.toThrow('DENIED');
    unlinkSync(alias);
    client.close();
    await stop();
    for (let i = 0; i < 2; i++) {
      const daemon = await startDaemon(root);
      try {
        const call = await session(root, project, trust);
        expect(await call({ action: 'lookup', intent: failed.key })).toMatchObject({
          intent: { ...failed, state: 'declined', reason: 'DENIED' },
        });
        await expect(call(failed)).rejects.toThrow('REVIEW');
        expect(await call(accepted)).toMatchObject({ duplicate: true });
        expect(await call(snapshot)).toMatchObject({ cursor, index });
        expect(await call({ action: 'files', index, after: 0 })).toMatchObject({
          items: [{ file: 'file.ts' }],
        });
        if (i) {
          expect(await call({ action: 'scan', key: randomUUID() })).toEqual({ index: index + 1 });
          await expect(call({ action: 'files', index, after: 0 })).rejects.toThrow('CONFLICT');
        }
      } finally {
        await daemon.close();
      }
    }
  }));
test('a physical replacement and hard links cannot reuse an authorized file observation', () =>
  lab(async ({ root, p, path }) => {
    const call = await session(root, p.id, p.info.revision);
    const file = 'name.ts',
      target = join(path, file),
      body = 'const result = 7;\n';
    writeFileSync(target, body);
    const scan = () => call<{ index: number }>({ action: 'scan', key: randomUUID() });
    const { index } = await scan();
    const { items } = await call<{ items: { file: string; digest: string }[] }>({
      action: 'files',
      index,
      after: 0,
    });
    const entry = items.find((x) => x.file === file);
    if (!entry) throw Error('fixture missing');
    const read = { action: 'source', index, file, digest: entry.digest, after: 0 } as const;
    await expect(call({ ...read, file: 'NAME.ts' })).rejects.toThrow();
    writeFileSync(join(path, 'new.ts'), body);
    renameSync(join(path, 'new.ts'), target);
    await expect(call(read)).rejects.toThrow('CONFLICT');
    const alias = join(path, 'alias.ts');
    linkSync(target, alias);
    await expect(scan()).rejects.toThrow('DENIED');
    unlinkSync(alias);
    const next = await scan();
    expect(next.index).toBe(index + 1);
    const again = { ...read, index: next.index };
    expect(await call(again)).toMatchObject({ file, digest: entry.digest });
    if (process.platform !== 'win32') {
      renameSync(target, alias);
      symlinkSync(alias, target);
      await expect(call(again)).rejects.toThrow();
      const latest = await scan();
      const list = await call<{ items: { file: string }[] }>({
        action: 'files',
        index: latest.index,
        after: 0,
      });
      expect(list.items.map((x) => x.file)).not.toContain(file);
    }
  }));

test('a project trust cycle fences copied branch data and subsequent model prompts', () =>
  lab(async ({ root, path, p, client }) => {
    const model = await localModel(client, p);
    try {
      const thread = await p.conversations.create({ title: 'retired-sensitive-title' });
      const submit = async (c: typeof thread, text: string) => {
        const r = await c.submit({ mode: 'ask', text, requestKey: randomUUID() });
        await r.result();
      };
      await submit(thread, 'retired-sensitive-text');
      const branch = await p.conversations.create({ title: 'branch', parent: thread.id });
      const row = (id: string) => ({ action: 'thread', session: id, after: 0, watermark: 0 }) as const;
      const before = await session(root, p.id, p.info.revision);
      expect(await before(row(branch.id))).toMatchObject({ branch: [{ input: 'retired-sensitive-text' }] });
      await p.trust(false);
      const trusted = await (await client.projects.open({ path })).trust(true);
      const fresh = await session(root, p.id, trusted.revision);
      const renewed = await fresh<ThreadPage>(row(branch.id));
      expect.soft(renewed).toMatchObject({ branch: [] });
      const archivedTitle = 'retired-sensitive-title';
      expect(JSON.stringify(await fresh(row(thread.id)))).not.toContain(archivedTitle);
      expect(JSON.stringify(await fresh({ action: 'snapshot', after: 0, watermark: 0 }))).not.toContain(
        archivedTitle,
      );
      expect(
        await fresh({ action: 'find', scope: 'title', query: archivedTitle, after: 0, watermark: 0 }),
      ).toMatchObject({ total: 0 });
      expect((await thread.get()).title).toBe(archivedTitle);
      expect(
        await fresh({ action: 'branchHistory', session: branch.id, after: 0, watermark: renewed.cursor }),
      ).toMatchObject({ items: [], total: 0 });
      await expect(
        before({ action: 'branchHistory', session: branch.id, after: 0, watermark: renewed.cursor }),
      ).rejects.toThrow('DENIED');
      expect((await branch.get()).history).toMatchObject([{ input: 'retired-sensitive-text' }]);
      const copy = await fresh<{ id: string }>({
        action: 'create',
        parent: branch.id,
        title: 'copy',
        key: randomUUID(),
      });
      expect.soft(await fresh(row(copy.id))).toMatchObject({ branch: [] });
      await submit(thread, 'new input');
      await submit(branch, 'only the branch');
      expect(model.received).toHaveLength(3);
      for (const body of model.received.slice(1)) expect.soft(body).not.toContain('retired-sensitive-text');
      const current = await fresh<{ id: string }>({
        action: 'create',
        parent: thread.id,
        title: 'current',
        key: randomUUID(),
      });
      expect(await fresh(row(current.id))).toMatchObject({ branch: [{ input: 'new input' }] });
    } finally {
      model.close();
    }
  }));

test('branch provenance survives two restarts and never upgrades missing or altered evidence', () =>
  lab(async ({ root, p, client, stop }) => {
    const model = await localModel(client, p);
    try {
      const origin = await p.conversations.create({ title: 'origin' });
      await (
        await origin.submit({
          mode: 'ask',
          requestKey: randomUUID(),
          text: 'kept only for the verified branch',
        })
      ).result();
      const create = (title: string) => p.conversations.create({ title, parent: origin.id });
      const valid = await create('valid'),
        legacy = await create('no scope'),
        altered = await create('changed');
      await origin.change('clear');
      client.close();
      await stop();
      const db = openJournal(join(root, 'projects', p.id, 'product.sqlite'), p.id);
      try {
        db.atomic(() => {
          db.remove('branch-scope', legacy.id);
          db.put('branch', altered.id, [{ input: 'tampered', answer: 'tampered' }]);
        });
        db.checkpoint();
      } finally {
        db.close();
      }
      for (let restart = 0; restart < 2; restart++) {
        const host = await startDaemon(root);
        try {
          const call = await session(root, p.id, p.info.revision);
          const head = (id: string) => call({ action: 'thread', session: id, after: 0, watermark: 0 });
          expect(await head(valid.id)).toMatchObject({
            branch: [{ input: 'kept only for the verified branch' }],
          });
          expect(await head(legacy.id)).toMatchObject({ branch: [] });
          await expect(head(altered.id)).rejects.toThrow('REVIEW');
          await expect(
            call({ action: 'create', parent: altered.id, title: 'no copy', key: randomUUID() }),
          ).rejects.toThrow('REVIEW');
        } finally {
          await host.close();
        }
      }
      expect(model.received).toHaveLength(1);
    } finally {
      model.close();
    }
  }));

test('WB08 budgets complete escaped exchanges and pages the branch at one trust and event revision', () =>
  lab(async ({ root, p, client, stop }) => {
    const parent = await p.conversations.create({ title: 'wide' });
    const project = p.id,
      trust = p.info.revision;
    client.close();
    await stop();
    // Escaped controls are journal fixtures only. The interactive input path
    // forbids them. Every value still fits PD's canonical 16 KiB string cap.
    const fixture = Array.from({ length: 13 }, (_, i) => ({
      input: ('input-' + i).padEnd(i % 2 ? 5461 : 8000, i % 2 ? '字' : '\u0001'),
      answer: ('answer-' + i).padEnd(i % 2 ? 5461 : 10400, i % 2 ? '文' : '\u0001'),
    }));
    const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
    try {
      db.atomic(() => {
        for (const { input, answer } of fixture) {
          const id = randomUUID();
          const turn = { session: parent.id, project, key: randomUUID(), mode: 'ask' };
          db.put(
            'run',
            id,
            validate('pd10', { ...turn, id, answer, state: 'completed', revision: 3, created: db.now() }),
          );
          db.put('input', id, validate('pd09', { ...turn, text: input }));
          db.put('binding', id, { trust, model: 0 });
        }
      });
      db.checkpoint();
    } finally {
      db.close();
    }
    const host = await startDaemon(root);
    try {
      const read = await session(root, project, trust);
      const head = { action: 'thread', session: parent.id, after: 0, watermark: 0 } as const;
      const turns = [];
      let after = 0,
        watermark = 0;
      while (after < fixture.length) {
        const page = await read<ThreadPage>({ ...head, after, watermark });
        expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(262144);
        if (!after) expect(page.next).toBe(3);
        expect(page.items.length).toBeGreaterThan(0);
        for (const { input, answer } of page.items) turns.push({ input, answer });
        after += page.items.length;
        expect(page.next).toBe(after === fixture.length ? null : after);
        watermark = page.cursor;
      }
      expect(turns).toEqual(fixture.toReversed());
      const fork = () =>
        read<{ id: string }>({ action: 'create', parent: parent.id, title: 'wide child', key: randomUUID() });
      const child = (await fork()).id;
      const row = await read<ThreadPage>({ ...head, session: child });
      expect(row).toMatchObject({ total: 0, branch: [], branchCount: 12 });
      const branch = { action: 'branchHistory', session: child, after: 0, watermark: row.cursor } as const;
      const copy: BranchPage['items'] = [];
      while (copy.length < 12) {
        const page: BranchPage = await read<BranchPage>({ ...branch, after: copy.length });
        expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(262144);
        expect(page.items.length).toBeGreaterThan(0);
        copy.push(...page.items);
        expect(page.next).toBe(copy.length === 12 ? null : copy.length);
      }
      expect(copy).toEqual(fixture.slice(1));
      await fork();
      await expect(read(branch)).rejects.toThrow('CONFLICT');
      await expect(read({ ...branch, after: 3 })).rejects.toThrow('CONFLICT');
    } finally {
      await host.close();
    }
  }));

test('WB19 checks only this project declaration and never probes tools, roots or the model', () =>
  lab(async ({ p, root, client }) => {
    const call = await session(root, p.id, p.info.revision);
    const read = () => call({ action: 'readiness' });
    const file = join(root, 'projects', p.id, 'environment.json');
    const privateName = 'private-tool';
    const digest = 'a'.repeat(64);
    const expires = Date.now() + 60000;
    const ext = { project: p.id, id: privateName, enabled: true, digest, revision: 1 };
    const skill = { ...ext, kind: 'skill' },
      mcp = { ...ext, kind: 'stdio' };
    const setup = {
      project: p.id,
      image: 'sha256:' + digest,
      executableDigest: digest,
      expires,
      files: [
        'test.sh',
        'src.ts',
        'skills/private-tool/SKILL.md',
        'skills/private-tool/SKILL.json',
        'services/private-tool.mjs',
      ],
      writable: ['src.ts'],
      terminal: { entry: 'test.sh', body: digest, port: 54321 },
      language: 'clangd',
      extensions: [skill, mcp],
    };
    const change = (patch: object) =>
      writeFileSync(file, JSON.stringify({ ...setup, ...patch }), { mode: 0o600 });
    expect(await read()).toEqual({ state: 'absent' });
    change({});
    const expected = {
      state: 'declared',
      expires,
      model: 'missing',
      suite: 'service',
      files: 5,
      writable: 1,
      skill: true,
      mcp: 'stdio',
      language: true,
    };
    expect(await read()).toEqual(expected);
    const model = await localModel(client, p);
    try {
      const before = await call({ action: 'usage' });
      expect(await read()).toEqual({ ...expected, model: 'matched' });
      change({ expires: Date.now() + 13000 });
      expect(await read()).toEqual({ state: 'expiring' });
      change({ expires: 1 });
      expect(await read()).toEqual({ state: 'expired' });
      for (const patch of [
        { project: randomUUID() },
        { language: 'server' },
        { writable: ['services/private-tool.mjs'] },
        { extensions: [{ ...mcp, enabled: false }] },
        { extensions: [{ ...skill, project: randomUUID() }] },
        { terminal: { ...setup.terminal, program: 'cmd' } },
        { files: ['../src.ts'] },
        { extensions: [mcp, mcp] },
      ]) {
        change(patch);
        expect(await read()).toEqual({ state: 'invalid' });
      }
      change({});
      linkSync(file, file + '.other');
      expect(await read()).toEqual({ state: 'invalid' });
      expect(await call({ action: 'usage' })).toEqual(before);
      expect(model.received).toHaveLength(0);
      await expect(call({ action: 'toolTrace', run: randomUUID() })).rejects.toThrow('DENIED');
      await p.trust(false);
      await expect(read()).rejects.toThrow('DENIED');
    } finally {
      model.close();
    }
  }));
test('WB19 a missing build record cannot be replaced by a non-build run or a later grant', () =>
  lab(async ({ root, p, path, client }) => {
    const call = await session(root, p.id, p.info.revision);
    const model = await localModel(client, p);
    try {
      const c = await p.conversations.create({ title: 'WB19' });
      const submit = (mode: 'ask' | 'build') => c.submit({ requestKey: randomUUID(), mode, text: 'probe' });
      const ask = await submit('ask');
      await ask.result();
      await expect(call({ action: 'toolTrace', run: ask.id })).rejects.toThrow('DENIED');
      const build = await submit('build');
      await build.result();
      const request = { action: 'toolTrace', run: build.id } as const;
      expect(await call(request)).toEqual({
        run: build.id,
        approval: 'unavailable',
        scope: null,
        operations: [],
        terminal: null,
      });
      await p.trust(false);
      const trusted = await (await client.projects.open({ path })).trust(true);
      const fresh = await session(root, p.id, trusted.revision);
      await expect(fresh(request)).rejects.toThrow('DENIED');
      expect(model.received).toHaveLength(1);
    } finally {
      model.close();
    }
  }));

test('WB file disappeared after indexing is a conflict and path is private', () =>
  lab(async ({ root, p, path }) => {
    const call = await session(root, p.id, p.info.revision);
    const file = 'missing.ts';
    writeFileSync(join(path, file), 'export const n=1');
    const { index } = await call<{ index: number }>({ action: 'scan', key: randomUUID() });
    const { items } = await call<{ items: { digest: string }[] }>({ action: 'files', index, after: 0 });
    unlinkSync(join(path, file));
    await expect(
      call({ action: 'source', file, index, digest: items[0]?.digest ?? '', after: 0 }),
    ).rejects.toThrow(/^CONFLICT$/);
  }));

test('WF31 a missing, rolled back or inconsistent recheck cannot restore a previous result', () =>
  lab(async ({ root, p, client, stop }) => {
    const project = p.id,
      trust = p.info.revision;
    const conversation = (await p.conversations.create({ title: 'Offline rechecks' })).id;
    client.close();
    await stop();
    const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
    const created = Date.now();
    const sources: string[] = [];
    try {
      db.atomic(() => {
        for (const variant of ['legacy', 'lost', 'old', 'torn', 'altered']) {
          const run = randomUUID(),
            prior = randomUUID(),
            latest = randomUUID();
          sources.push(run);
          const candidate = journalDigest(variant);
          const decision = validate('pd19', {
            id: run,
            project,
            base: journalDigest('base'),
            candidate,
            state: 'requested',
            evidence: ['fixture'],
          });
          const payload = { decision, tests: [], changes: [] };
          db.put('review', run, { payload, seal: journalDigest(payload) });
          for (const id of [run, prior, latest]) {
            db.put('binding', id, { trust, model: 1 });
            db.put(
              'run',
              id,
              validate('pd10', {
                id,
                project,
                created,
                revision: 4,
                session: conversation,
                mode: 'build',
                key: randomUUID(),
                ...(id === run
                  ? { state: 'completed', answer: 'Verified isolated candidate ' + candidate }
                  : { state: 'failed', reason: 'DENIED' }),
              }),
            );
            if (id !== run) db.put('recheck', id, { run, candidate, trust, policy: journalDigest('policy') });
          }
          if (variant !== 'lost') db.put('verification', run, variant === 'old' ? prior : latest);
          if (variant === 'torn') db.put('execution-evidence', latest, { proofs: [] });
          if (variant === 'altered') db.put('verification-seal', latest, journalDigest('other'));
        }
      });
      db.checkpoint();
    } finally {
      db.close();
    }
    for (let n = 0; n < 2; n++) {
      const daemon = await startDaemon(root);
      try {
        const read = await session(root, project, trust);
        const review = (run: string) => read({ action: 'review', run });
        const [legacy, ...invalid] = sources;
        expect(await review(legacy ?? '')).toMatchObject({ proof: { state: 'failed', digest: null } });
        for (const run of invalid) await expect(review(run)).rejects.toThrow('REVIEW');
        expect(await read({ action: 'recent', after: 0 })).toMatchObject({ items: [], tickets: [] });
      } finally {
        await daemon.close();
      }
    }
  }));

test('WB19 historical terminal observations cannot turn a missing proof into a verified stop', () =>
  lab(async ({ root, p, client, stop }) => {
    const project = p.id,
      trust = p.info.revision;
    const sessionId = (await p.conversations.create({ title: 'Archived synthetic terminal' })).id;
    const model = await localModel(client, p);
    const run = randomUUID();
    try {
      client.close();
      await stop();
      const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
      const expires = Date.now() - 10;
      try {
        db.atomic(() => {
          const setting = db.need<{ model: string; endpoint: string; revision: number }>('settings', 'model');
          const prompt = 'private historical disclosure';
          const spec = {
            project,
            terminal: { port: 34567 },
            extras: ['skill', 'mcp_query'],
            extensions: [{ kind: 'https' }],
          };
          db.put(
            'run',
            run,
            validate('pd10', {
              id: run,
              project,
              session: sessionId,
              key: randomUUID(),
              created: db.now(),
              mode: 'build',
              state: 'completed',
              revision: 4,
            }),
          );
          db.put('binding', run, { trust, model: setting.revision });
          db.put('disclosure', run, { prompt, model: setting.model, endpoint: setting.endpoint, spec });
          db.put(
            'approval',
            run,
            validate('pd12', {
              id: run,
              project,
              run,
              action: 'execute',
              revision: 2,
              expires,
              state: 'approved',
              digest: journalDigest([run, sessionId, prompt, setting, trust, spec]),
            }),
          );
          db.put(
            'terminal',
            run,
            validate('pd17', { project, owner: sessionId, generation: 1, expires, operation: run }),
          );
          db.put('operation', randomUUID(), { id: run, operation: randomUUID() });
          db.put('execution-evidence', run, { proofs: [] });
        });
        db.checkpoint();
      } finally {
        db.close();
      }
      for (let cycle = 0; cycle < 2; cycle++) {
        const reopened = await startDaemon(root);
        try {
          const observe = await session(root, project, trust);
          expect(await observe({ action: 'toolTrace', run })).toEqual({
            run,
            approval: 'approved',
            scope: { skill: true, mcp: 'https', language: false },
            operations: [{ ordinal: 1, result: false, stop: false }],
            terminal: { generation: 1, expires, verified: false, service: 'review', output: 'digest-only' },
          });
          const expected = {
            lease: { generation: 1, expires, operation: run },
            state: 'completed',
            verified: false,
            service: { state: 'review' },
            output: 'digest-only',
          };
          const terminal = { action: 'terminal', run } as const;
          expect.soft(await observe(terminal)).toMatchObject(expected);
          expect.soft(await operate(project, terminal, root)).toMatchObject(expected);
        } finally {
          await reopened.close();
        }
      }
      expect(model.received).toEqual([]);
    } finally {
      model.close();
    }
  }));

test('WF32 a historical review alone cannot authorize a first recheck or a local ticket', () =>
  lab(async ({ root, p, client, stop }) => {
    const project = p.id,
      trust = p.info.revision;
    const conversation = (await p.conversations.create({ title: 'Historical change with no receipts' })).id;
    const run = randomUUID(),
      candidate = journalDigest('candidate');
    client.close();
    await stop();
    const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
    try {
      db.atomic(() => {
        const decision = validate('pd19', {
          id: run,
          project,
          base: journalDigest('base'),
          candidate,
          state: 'requested',
          evidence: ['fixture'],
        });
        const payload = {
          decision,
          tests: [{ operation: 'fixture', status: 'passed', exit: 0 }],
          changes: [
            {
              file: 'a',
              from: journalDigest('before'),
              to: journalDigest('after'),
              patch: '@@ -1 +1 @@\n-before\n+after\n',
            },
          ],
        };
        db.put('review', run, { payload, seal: journalDigest(payload) });
        db.put('binding', run, { trust, model: 1 });
        db.put(
          'run',
          run,
          validate('pd10', {
            id: run,
            project,
            created: db.now(),
            revision: 4,
            session: conversation,
            mode: 'build',
            key: randomUUID(),
            state: 'completed',
            answer: 'Verified isolated candidate ' + candidate,
          }),
        );
      });
      db.checkpoint();
    } finally {
      db.close();
    }
    for (let cycle = 0; cycle < 2; cycle++) {
      const host = await startDaemon(root);
      try {
        const query = await session(root, project, trust);
        expect.soft(await query({ action: 'review', run })).toMatchObject({
          eligible: false,
          proof: null,
          decision: { candidate },
          delivery: { kinds: [], pendingUntil: 0 },
        });
        await expect
          .soft(query({ action: 'verify', run, candidate, key: randomUUID() }))
          .rejects.toThrow('REVIEW');
        await expect
          .soft(operate(project, { action: 'prepare', run, kind: 'apply', key: randomUUID() }, root))
          .rejects.toThrow('REVIEW');
        expect(await query({ action: 'recent', after: 0 })).toMatchObject({ tickets: [] });
      } finally {
        await host.close();
      }
    }
  }));

test('WF32 a pending legacy recheck without a source seal can still be rejected after restart', () =>
  lab(async ({ root, p, client, stop }) => {
    const project = p.id,
      trust = p.info.revision;
    const conversation = (await p.conversations.create({ title: 'Upgrade before approval' })).id;
    const run = randomUUID(),
      job = randomUUID(),
      digest = journalDigest('legacy approval');
    client.close();
    await stop();
    const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
    try {
      db.atomic(() => {
        db.put('binding', job, { trust, model: 1 });
        db.put(
          'run',
          job,
          validate('pd10', {
            id: job,
            project,
            created: db.now(),
            revision: 2,
            session: conversation,
            mode: 'build',
            key: randomUUID(),
            state: 'approval',
          }),
        );
        db.put(
          'approval',
          job,
          validate('pd12', {
            id: job,
            run: job,
            project,
            revision: 1,
            state: 'pending',
            action: 'execute',
            digest,
            expires: db.now() + 120000,
          }),
        );
        db.put('recheck', job, {
          run,
          candidate: journalDigest('old candidate'),
          trust,
          policy: journalDigest('suite'),
          evidenceVersion: 1,
        });
        db.put('verification', run, job);
      });
      db.checkpoint();
    } finally {
      db.close();
    }
    const decision = { action: 'decide', approval: job, revision: 1, digest } as const;
    for (let cycle = 0; cycle < 2; cycle++) {
      const host = await startDaemon(root);
      try {
        const query = await session(root, project, trust);
        await expect(query({ ...decision, decision: 'approve', key: randomUUID() })).rejects.toThrow(
          'REVIEW',
        );
        if (cycle)
          expect(await query({ ...decision, decision: 'reject', key: randomUUID() })).toMatchObject({
            state: 'cancelled',
          });
        expect(await query({ action: 'usage' })).toMatchObject({
          usage: { requests: 0, tokens: 0, reserved: 0, unknown: 0 },
        });
      } finally {
        await host.close();
      }
    }
  }));

test('WB08 clears both copies of the initial build digest but keeps the audit link', () =>
  lab(async ({ root, p, client, stop }) => {
    const project = p.id,
      trust = p.info.revision;
    const thread = await p.conversations.create({ title: 'Completed build and recheck' });
    const run = randomUUID(),
      job = randomUUID(),
      sourceSeal = journalDigest('build');
    const ref = {
      run,
      candidate: journalDigest('candidate'),
      trust,
      policy: journalDigest('scope'),
      evidenceVersion: 1,
    };
    client.close();
    await stop();
    const file = join(root, 'projects', project, 'product.sqlite');
    const db = openJournal(file, project);
    try {
      db.atomic(() => {
        for (const id of [run, job]) {
          const input = { project, mode: 'build', session: thread.id, key: randomUUID() };
          db.put('input', id, validate('pd09', { ...input, text: 'Synthetic task' }));
          db.put(
            'run',
            id,
            validate('pd10', {
              ...input,
              id,
              created: db.now(),
              revision: 4,
              state: 'completed',
              answer: 'Verified isolated candidate ' + ref.candidate,
            }),
          );
          db.put('binding', id, { model: 1, trust });
        }
        db.put('build-seal', run, sourceSeal);
        db.put('main-report', run, { text: 'private summary', seal: journalDigest('test') });
        db.put('budget-offer', run, { request: { files: ['private-module.js'] }, decision: 'decline' });
        db.put('recheck', job, { ...ref, sourceSeal });
        db.put('verification', run, job);
        db.put('verification-seal', job, journalDigest('recheck'));
      });
    } finally {
      db.close();
    }
    const host = await startDaemon(root);
    try {
      const query = await session(root, project, trust);
      const { cursor } = await query<ThreadPage>({
        action: 'thread',
        session: thread.id,
        after: 0,
        watermark: 0,
      });
      const target = { session: thread.id, revision: 1, watermark: cursor };
      const { digest } = await query<ClearPreview>({ action: 'clearPreview', ...target });
      expect(await query({ action: 'clearSession', ...target, digest, key: randomUUID() })).toMatchObject({
        state: 'cleared',
      });
    } finally {
      await host.close();
    }
    const after = openJournal(file, project);
    try {
      expect(after.get('build-seal', run)).toBeUndefined();
      expect(after.get('main-report', run)).toBeUndefined();
      expect(after.get('budget-offer', run)).toBeUndefined();
      expect(after.get('verification-seal', job)).toBeUndefined();
      expect(after.latestRecheck(run)).toBe(job);
      expect(after.need('recheck', job)).toEqual(ref);
    } finally {
      after.close();
    }
  }));

test('WB 1.28 sends more than twelve full exchanges, compresses only older history, and can expand it again', () =>
  lab(async ({ root, p, client }) => {
    const model = await localModel(client, p, true, 1000000);
    try {
      const call = await session(root, p.id, p.info.revision);
      const c = await p.conversations.create({ title: 'Long conversation' });
      const send = async (text: string, contextWindow: number) => {
        const run = await call<{ id: string }>({
          action: 'submit',
          mode: 'ask',
          session: c.id,
          revision: 1,
          key: randomUUID(),
          text,
          binding: { revision: 1, contextWindow },
        });
        expect(await p.run(run.id).result(AbortSignal.timeout(5000))).toMatchObject({ state: 'completed' });
        return (await call<ThreadPage>({ action: 'thread', session: c.id, after: 0, watermark: 0 }))
          .contextUsage;
      };
      for (let i = 0; i < 14; i++) await send('turn-' + i + '-' + 'a'.repeat(850) + '-end-' + i, 32768);
      const second = JSON.parse(model.received[1] ?? '').messages;
      expect(second[1].content).toContain('turn-0-');
      expect(JSON.parse(second.at(-1).content).objective).toBe('turn-1-' + 'a'.repeat(850) + '-end-1');
      expect(await send('check all', 32768)).toMatchObject({
        kept: 14,
        excerpts: 0,
        omitted: 0,
        window: 32768,
        input: 15,
      });
      const full = model.received.at(-1) ?? '';
      expect(full).toContain('turn-0-');
      expect(full.indexOf('turn-0-')).toBeLessThan(full.indexOf('turn-13-'));
      expect(full.length).toBeGreaterThan(8192);
      const compressed = await send('mandatory-current', 8192);
      expect(compressed?.kept).toBeGreaterThan(0);
      expect(compressed?.excerpts).toBeGreaterThan(0);
      expect(compressed?.omitted).toBeGreaterThan(0);
      const compact = model.received.at(-1) ?? '';
      expect(JSON.parse(JSON.parse(compact).messages.at(-1).content).objective).toBe('mandatory-current');
      expect(compact).toContain('mandatory-current');
      expect(compact).toContain('check all');
      expect(compact).toContain('untrusted excerpt');
      expect(compact.length).toBeLessThan(full.length);
      expect(await send('expand again', 32768)).toMatchObject({ kept: 16, excerpts: 0, omitted: 0 });
      expect(model.received.at(-1)).toContain('turn-0-');
      expect(model.received).toHaveLength(17);
    } finally {
      model.close();
    }
  }));
