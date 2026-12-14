import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { request as http } from 'node:http';
import { join } from 'node:path';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import type { WorkbenchRequest } from '@omnioperator/wb-contracts';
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
test('only manifest assets and exact same-origin requests enter a loopback gateway', () =>
  lab(async ({ root, path }) => {
    const dir = join(path, 'assets');
    mkdirSync(dir);
    const files = Object.fromEntries(
      ['index.html', 'assets/demo.js', 'assets/demo.css'].map((file) => {
        writeFileSync(join(path, file), file);
        return [file, createHash('sha256').update(file).digest('hex')];
      }),
    );
    writeFileSync(join(path, 'manifest.json'), JSON.stringify({ build: 'a'.repeat(64), files }));
    const opts = { root, assets: path, notice: () => {} };
    const host = await startWeb(opts);
    try {
      const r = await fetch(host.origin + '/');
      expect(r.status).toBe(200);
      expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
      expect(r.headers.get('cache-control')).toBe('no-store');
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
      const next = { ...head, after: 4, watermark: first.cursor };
      expect(await call(next)).toMatchObject({ total: 5, next: null, items: [{ input: 'turn-0' }] });
      await p.conversations.create({ title: 'independent' });
      await expect(call(next)).rejects.toThrow('CONFLICT');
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
