import { createHash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { startDaemon } from '@omnioperator/product-daemon';
import { projectHost } from '@omnioperator/product-host';
import { connect } from '@omnioperator/product-sdk';
import { local, open, syntheticEngine } from './settings-fixture.js';
import { openJournal } from '@omnioperator/product-store';
import type {
  BuildOptions,
  ModelScope,
  Preferences,
  ThreadPage,
  WebCommand,
} from '@omnioperator/wb-contracts';
import { workbenchRequest } from '@omnioperator/wb-contracts';
import { startWeb } from '@omnioperator/web-gateway';
import { expect, test, vi } from 'vitest';
import { lab, localModel } from '../product/fixture.js';

const assets = resolve('interfaces/cli/dist/web');
const sha = (data: string) => createHash('sha256').update(data).digest('hex');

test('first accepted web message binds a family across pages and competing clients', () =>
  lab(async ({ root, p }) => {
    const call = await open(root, p.id, p.info.revision);
    const peer = await open(root, p.id, p.info.revision);
    const create = () => call<{ id: string }>({ action: 'create', key: randomUUID(), title: 'Mode test' });
    const thread = (session: string) =>
      peer<ThreadPage>({ action: 'thread', session, after: 0, watermark: 0 });
    const message = (session: string) =>
      ({ action: 'submit', mode: 'ask', text: 'Hello', session, revision: 1, key: randomUUID() }) as const;
    const { id } = await create();
    await expect(call({ ...message(id), family: 'super', mode: 'work' })).rejects.toThrow('DENIED');
    expect((await thread(id)).family).toBeUndefined();
    const initial = { ...message(id), family: 'super' } as const;
    await call(initial);
    await expect(peer({ ...initial, family: 'direct' })).rejects.toThrow('CONFLICT');
    await expect(peer({ ...message(id), family: 'direct' })).rejects.toThrow('CONFLICT');
    await expect(peer({ ...message(id), mode: 'work' })).rejects.toThrow('DENIED');
    for (let n = 0; n < 6; n++) await peer({ ...message(id), family: 'super' });
    expect(await thread(id)).toMatchObject({ family: 'super', total: 7 });
    const race = await create();
    const outcomes = await Promise.allSettled([
      peer({ ...message(race.id), family: 'super' }),
      call({ ...message(race.id), family: 'direct' }),
    ]);
    expect(outcomes.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
    expect(await thread(race.id)).toMatchObject({
      family: outcomes[0]?.status === 'fulfilled' ? 'super' : 'direct',
      total: 1,
    });
    const legacy = await create();
    await call({ ...message(legacy.id), mode: 'build' });
    for (let n = 0; n < 5; n++) await call(message(legacy.id));
    expect(await thread(legacy.id)).toMatchObject({ family: 'super', total: 6 });
    await expect(peer({ ...message(legacy.id), family: 'direct' })).rejects.toThrow('CONFLICT');
    const chat = await create();
    await call({ ...message(chat.id), family: 'direct' });
    await expect(peer({ ...message(chat.id), family: 'super', mode: 'build' })).rejects.toThrow('CONFLICT');
    await peer({ ...message(chat.id), family: 'direct', mode: 'work' });
    expect(await thread(chat.id)).toMatchObject({ family: 'direct', total: 2 });
  }));

test('direct launch restores only trusted, unchanged directories without waking dormant projects', () =>
  lab(async ({ path, root, client, p, stop }) => {
    const add = async (name: string, trust = true) => {
      const next = path + name;
      mkdirSync(next);
      const peer = await client.projects.open({ path: next });
      if (trust) await peer.trust(true);
      return peer;
    };
    const peer = await add('-peer');
    await add('-pending', false);
    await add('-removed');
    const revoked = await client.projects.open({ path: path + '-removed' });
    await revoked.trust(false);
    await add('-replaced');
    await stop();
    renameSync(path + '-replaced', path + '-old');
    mkdirSync(path + '-replaced');
    const daemon = await startDaemon(root);
    const reader = await connect({ root, start: false });
    try {
      for (let i = 0; i < 2; i++) {
        const web = await startWeb({ root, assets });
        try {
          expect(web.localProjects()).toEqual(
            new Map([
              [p.id, path],
              [peer.id, path + '-peer'],
            ]),
          );
          expect((await reader.call('daemon.status', {})).hosts).toBe(0);
          const grant = web.prepareLaunch(p.id, () => {});
          grant.cancel();
          web.forget(peer.id);
          expect(web.localProjects().size).toBe(1);
        } finally {
          await web.close();
        }
      }
      const manual = await startWeb({ root, assets, notice: () => {} });
      try {
        expect(manual.localProjects().size).toBe(0);
      } finally {
        await manual.close();
      }
    } finally {
      reader.close();
      await daemon.close();
    }
  }));

test('an old trust generation cannot leave automatic setup in review', () =>
  lab(async ({ root, path, p, stop }) => {
    const call = await open(root, p.id, p.info.revision);
    writeFileSync(join(path, 'stale-intent.js'), 'export const ready = true;');
    await call({ action: 'scan', key: randomUUID() });
    await stop();
    const db = openJournal(join(root, 'projects', p.id, 'product.sqlite'), p.id);
    try {
      const key = randomUUID();
      db.atomic(() =>
        db.put('web-intent', key, {
          action: 'prepareBuild',
          key,
          trust: p.info.revision + 1,
          hash: 'a'.repeat(64),
          at: Date.now(),
          state: 'checking',
        }),
      );
    } finally {
      db.close();
    }
    const daemon = await startDaemon(root);
    try {
      const reopened = await open(root, p.id, p.info.revision);
      expect((await reopened<{ state: string }>({ action: 'buildDefaults' })).state).not.toBe('review');
    } finally {
      await daemon.close();
    }
  }));

test('personal profile is private, revisioned and shared across trusted projects after restart', () =>
  lab(async ({ root, path, p, client, stop }) => {
    const first = await open(root, p.id, p.info.revision);
    const read = { action: 'personalProfile' } as const;
    expect(await first(read)).toEqual({ revision: 0, nickname: 'OmniCode', avatar: 'initials', photo: '' });
    const profile = { nickname: 'Local painter', avatar: 'green', photo: 'Ab3+'.repeat(12288) } as const;
    const save = { ...profile, action: 'setPersonalProfile', key: randomUUID(), revision: 0 } as const;
    expect(await first(save)).toEqual({ revision: 1 });
    const receipt = await first({ action: 'lookup', intent: save.key });
    expect(receipt).toMatchObject({ intent: { state: 'accepted', revision: 1 } });
    expect(JSON.stringify(receipt)).not.toContain(profile.nickname);
    expect(JSON.stringify(receipt)).not.toContain(profile.photo.slice(0, 24));
    const file = join(root, 'personal-profile.json');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...profile, revision: 1 });
    mkdirSync(path + '-other');
    const other = await client.projects.open({ path: path + '-other' });
    const trust = (await other.trust(true)).revision;
    await stop();
    const daemon = await startDaemon(root);
    try {
      const second = await open(root, other.id, trust);
      await expect(second({ ...save, key: randomUUID(), photo: '' })).rejects.toThrow('CONFLICT');
      expect(await second(read)).toEqual({ ...profile, revision: 1 });
      await second({ ...save, key: randomUUID(), revision: 1, photo: '' });
      expect(await second(read)).toEqual({ ...profile, revision: 2, photo: '' });
    } finally {
      await daemon.close();
    }
  }));

test('legacy preferences preserve explicit Chat and missing permissions never grant approval', () =>
  lab(async ({ root, p }) => {
    const call = await open(root, p.id, p.info.revision);
    const file = join(root, 'preferences.json');
    for (const revision of [0, 2]) {
      const prior = { revision, mode: 'ask', send: 'modifier', theme: 'dark', language: 'zh', compact: true };
      const original = JSON.stringify(prior);
      writeFileSync(file, original, { mode: 0o600 });
      expect(await call({ action: 'preferences' })).toEqual({
        ...prior,
        mode: revision === 0 ? 'build' : 'ask',
        permission: 'ask',
        followUp: 'queue',
      });
      expect(readFileSync(file, 'utf8')).toBe(original);
    }
  }));

test('profile preferences and connections survive a restart, stale writes fail and budgets stay local', () =>
  lab(async ({ root, path, p, client, stop }) => {
    const first = await open(root, p.id, p.info.revision);
    const center = { action: 'budgetCenter' } as const;
    const limits = {
      action: 'setBudgetPolicy',
      revision: 0,
      workers: 2,
      subagents: 0,
      requests: 15,
      ask: false,
      key: randomUUID(),
    } as const;
    expect(await first(center)).toMatchObject({
      policy: { revision: 0, workers: 5, subagents: 5, requests: 12, ask: true },
    });
    await first(limits);
    expect(await first(limits)).toMatchObject({ duplicate: true, revision: 1 });
    await expect(first({ ...limits, key: randomUUID() })).rejects.toThrow('CONFLICT');
    const defaults = await first<Preferences>({ action: 'preferences' });
    expect(defaults).toEqual({
      revision: 0,
      mode: 'build',
      send: 'enter',
      language: 'zh',
      theme: 'system',
      compact: false,
      permission: 'ask',
      followUp: 'queue',
    });
    const next = {
      ...defaults,
      mode: 'plan',
      send: 'modifier',
      theme: 'dark',
      compact: true,
      permission: 'full',
      followUp: 'steer',
      action: 'setPreferences',
      key: randomUUID(),
    } as const;
    await first(next);
    expect(await first({ action: 'lookup', intent: next.key })).toMatchObject({
      intent: { state: 'accepted', revision: 1 },
    });
    await first(local());
    mkdirSync(path + '2');
    const other = await client.projects.open({ path: path + '2' });
    expect(await client.call('model.get', { project: other.id })).toBeNull();
    const trust = (await other.trust(true)).revision;
    const second = await open(root, other.id, trust);
    expect(await second(center)).toMatchObject({ policy: { workers: 5, subagents: 5, revision: 0 } });
    await expect(second({ ...next, key: randomUUID() })).rejects.toThrow('CONFLICT');
    const budget = {
      action: 'setBudget',
      key: randomUUID(),
      revision: 1,
      tokens: 550000,
      cost: 2350000,
      rate: 1120000,
      previous: { tokens: 0, cost: 0, rate: 1000000 },
    } as const;
    await first(budget);
    await expect(first({ ...budget, key: randomUUID() })).rejects.toThrow('CONFLICT');
    await expect(second(local())).rejects.toThrow('CONFLICT');
    expect((await second<ModelScope>({ action: 'modelScope' })).model).toMatchObject({
      ...budget.previous,
      model: 'offline',
    });
    await stop();
    const daemon = await startDaemon(root);
    try {
      const reopened = await open(root, other.id, trust);
      expect(await reopened({ action: 'preferences' })).toEqual({
        ...defaults,
        revision: 1,
        mode: 'plan',
        send: 'modifier',
        theme: 'dark',
        compact: true,
        permission: 'full',
        followUp: 'steer',
      });
      expect(await reopened({ action: 'modelConnections' })).toMatchObject({
        ready: true,
        items: [{ model: 'offline' }],
      });
      const original = await open(root, p.id, p.info.revision);
      expect(await original(center)).toMatchObject({
        policy: { revision: 1, workers: 2, subagents: 0, requests: 15, ask: false },
      });
      expect((await original<ModelScope>({ action: 'modelScope' })).model).toMatchObject({
        tokens: 550000,
        cost: 2350000,
        rate: 1120000,
      });
      for (const file of ['model-connections.json', 'preferences.json']) {
        if (process.platform !== 'win32') expect(statSync(join(root, file)).mode & 0o077).toBe(0);
        expect(readFileSync(join(root, file), 'utf8')).not.toContain(path);
      }
    } finally {
      await daemon.close();
    }
  }));

test('build setup binds a private installation, current index, file scope and a fixed test before approval', () =>
  lab(async ({ root, path, p, client }) => {
    const call = await open(root, p.id, p.info.revision);
    await call(local());
    writeFileSync(join(path, 'main.js'), 'export const greeting = 1;');
    writeFileSync(join(path, 'check.mjs'), 'import "./main.js";');
    expect(await call({ action: 'readiness' })).toEqual({ state: 'absent' });
    const first = await call<BuildOptions>({ action: 'buildOptions' });
    if (first.platform === 'other') {
      expect(first.engine).toBe('unsupported');
      return;
    }
    expect(first).toMatchObject({ engine: 'missing', index: 0, source: 'none' });
    const config = {
      action: 'configureBuild',
      duration: 'day',
      key: randomUUID(),
      stamp: first.stamp,
      files: [0, 1],
      writable: [1],
      check: 0,
    } as const;
    await call({ action: 'scan', key: randomUUID() });
    const options = () => call<BuildOptions>({ action: 'buildOptions' });
    const save = (stamp: string, extra: Partial<Extract<WebCommand, { action: 'configureBuild' }>> = {}) =>
      call({ ...config, files: [0, 1], writable: [1], key: randomUUID(), stamp, ...extra });
    await expect(save(first.stamp)).rejects.toThrow('CONFLICT');
    await expect(save((await options()).stamp)).rejects.toThrow('DENIED');
    // Only test registration and disclosure. This is not an executable environment.
    const guest = path + '-installation';
    mkdirSync(guest, { mode: 0o700 });
    const testDigest = 'a'.repeat(64);
    const manifest = JSON.stringify({ image: 'sha256:' + testDigest, executableDigest: testDigest });
    const bridge = JSON.stringify({
      instance: 'omnicode-123456789012',
      boot: randomUUID(),
      machine: testDigest,
      packageDigest: testDigest,
      launcher: testDigest,
      program: join(guest, 'unavailable'),
    });
    const write = (file: string, raw: string) => writeFileSync(file, raw, { mode: 0o600 });
    write(join(guest, 'fixture.json'), manifest);
    write(join(guest, 'bridge.json'), bridge);
    write(join(guest, 'bridge.key'), 'b'.repeat(32));
    write(
      join(root, 'build-engine.json'),
      JSON.stringify({ path: guest, manifest: sha(manifest), bridge: sha(bridge) }),
    );
    const view = await options();
    await expect(client.projects.open({ path: guest })).rejects.toThrow('DENIED');
    expect(view.engine).toBe('registered');
    expect(JSON.stringify(view)).not.toContain(guest);
    const list = await call<{ items: { file: string }[] }>({ action: 'files', index: view.index, after: 0 });
    expect(list.items.map((f) => f.file)).toEqual(['check.mjs', 'main.js']);
    await expect(save(view.stamp, { writable: [0] })).rejects.toThrow('DENIED');
    await expect(save(view.stamp, { writable: [0], check: 1 })).rejects.toThrow('DENIED');
    expect(() => save(view.stamp, { writable: [1, 1] })).toThrow('INVALID');
    const key = randomUUID();
    await save(view.stamp, { key });
    expect(await call({ action: 'lookup', intent: key })).toMatchObject({
      intent: { state: 'accepted', revision: view.index },
    });
    await expect(save(view.stamp)).rejects.toThrow('CONFLICT');
    const file = join(root, 'projects', p.id, 'environment.json');
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    expect(cfg).toMatchObject({
      managed: 'wb-1',
      files: ['check.mjs', 'main.js'],
      writable: ['main.js'],
      suite: { program: 'node', args: ['./check.mjs'], shell: false },
    });
    expect(await call({ action: 'readiness' })).toMatchObject({
      state: 'declared',
      model: 'matched',
      files: 2,
      writable: 1,
    });
    // A damaged bridge cannot expose the registered shell in a readiness projection.
    for (const bridge of ['bad', process.platform === 'linux' ? 'b'.repeat(64) : undefined]) {
      write(file, JSON.stringify({ ...cfg, bridge }));
      expect(await call({ action: 'readiness' })).toEqual({ state: 'invalid' });
    }
    const unsupported = JSON.stringify({ ...JSON.parse(manifest), kind: 'unknown-v2' });
    const registration = join(root, 'build-engine.json');
    const original = readFileSync(registration, 'utf8');
    write(join(guest, 'fixture.json'), unsupported);
    write(registration, JSON.stringify({ ...JSON.parse(original), manifest: sha(unsupported) }));
    expect((await options()).engine).toBe('invalid');
    write(join(guest, 'fixture.json'), manifest);
    write(registration, original);
    write(file, JSON.stringify({ ...cfg, independentReview: true }));
    const preview = { action: 'turnPreview', text: 'Repair a local edit' } as const;
    expect(await call({ ...preview, mode: 'work' })).toMatchObject({
      issue: 'superRequired',
      requests: 0,
      tools: 0,
      writable: [],
    });
    expect(await call({ ...preview, mode: 'build' })).toMatchObject({ issue: 'none' });
    expect(await p.approvals()).toEqual([]);
    const conversation = await call<{ id: string; revision: number }>({
      action: 'create',
      title: 'Direct work',
      key: randomUUID(),
    });
    const direct = {
      action: 'submit',
      mode: 'work',
      session: conversation.id,
      revision: conversation.revision,
      text: 'Repair a local edit',
      key: randomUUID(),
    } as const;
    const blocked = await call<{ id: string }>(direct);
    expect(await p.run(blocked.id).result(AbortSignal.timeout(5000))).toMatchObject({
      state: 'failed',
      reason: 'SUPER_REQUIRED',
    });
    expect(await p.approvals()).toEqual([]);
    const custom = await options();
    expect(custom.source).toBe('external');
    await expect(save(custom.stamp)).rejects.toThrow('DENIED');
    write(file, JSON.stringify(cfg));
    await call({ action: 'scan', key: randomUUID() });
    const refreshed = await options();
    expect(refreshed.changed).toBe(true);
    expect(await call({ action: 'readiness' })).toEqual({ state: 'invalid' });
    await save(refreshed.stamp, { duration: 'hour' });
    expect((await options()).duration).toBe('hour');
    const short = JSON.parse(readFileSync(file, 'utf8'));
    expect(short.expires - Date.now()).toBeLessThanOrEqual(3600000);
    await save((await options()).stamp, { duration: 'hourTask' });
    expect((await options()).duration).toBe('hourTask');
    const window = JSON.parse(readFileSync(file, 'utf8'));
    expect(window.expires - Date.now()).toBeLessThanOrEqual(3600000);
    const next = { ...direct, key: randomUUID() };
    const work = await call<{ id: string }>(next);
    expect(work).toMatchObject({ mode: 'work' });
    expect(await call(next)).toMatchObject({ id: work.id, duplicate: true });
    await expect(call({ ...next, mode: 'build' })).rejects.toThrow('CONFLICT');
    expect((await p.run(work.id).result(AbortSignal.timeout(5000))).state).toBe('approval');
    const [approval] = await p.approvals();
    expect(approval).toMatchObject({
      id: work.id,
      expires: window.expires,
      scope: { spec: { direct: true, startBefore: window.expires, expires: window.expires + 23 * 3600000 } },
    });
    if (!approval) throw Error('missing approval');
    await p.decide(work.id, approval.revision, 'reject');
    const chat = await p.conversations.create({ title: 'Build only through approval' });
    const run = await chat.submit({ requestKey: randomUUID(), mode: 'build', text: 'Prepare a local edit' });
    await vi.waitFor(async () => expect((await p.approvals()).length).toBe(1), { timeout: 4000 });
    expect((await run.result(AbortSignal.timeout(5000))).state).toBe('approval');
    const held = await options();
    expect(held.busy).toBe(true);
    await expect(save(held.stamp)).rejects.toThrow('CONFLICT');
    write(join(guest, 'fixture.json'), manifest + ' ');
    expect(await options()).toMatchObject({ engine: 'invalid', changed: true });
    expect(await call({ action: 'readiness' })).toEqual({ state: 'invalid' });
    write(join(guest, 'fixture.json'), manifest);
    write(file, JSON.stringify({ ...cfg, managed: undefined }));
    expect((await options()).source).toBe('external');
  }));

test('a new project can see legacy accounts before their old hosts open, without importing a stale trust revision', () =>
  lab(async ({ root, client, path, p, stop }) => {
    const add = async (suffix: string) => {
      const dir = path + suffix;
      mkdirSync(dir);
      const other = await client.projects.open({ path: dir });
      return other.trust(true);
    };
    const second = await add('-old');
    const third = await add('-stale');
    const current = await add('-new');
    await stop();
    const ids: string[] = [];
    for (const project of [p.info, second, third]) {
      const db = openJournal(join(root, 'projects', project.id, 'product.sqlite'), project.id);
      try {
        const id = randomUUID();
        const model = 'local-' + ids.length;
        const port = 11434 + ids.length;
        const endpoint = 'http://127.0.0.1:' + port + '/v1';
        ids.push(id);
        db.atomic(() => {
          db.put('settings', 'model', {
            project: project.id,
            provider: 'local',
            model,
            endpoint,
            revision: 2,
            tokens: 12345,
            rate: 123456,
            cost: 98765,
          });
          db.put('settings', 'connection', id);
          db.put('model-connection', id, {
            id,
            model,
            endpoint,
            port,
            provider: 'local',
            slot: randomUUID(),
            storage: 'local',
            name: 'Account',
            trust: project.revision - Number(project === third),
          });
        });
      } finally {
        db.close();
      }
    }
    for (let i = 0; i < 2; i++) {
      const daemon = await startDaemon(root);
      try {
        const call = await open(root, current.id, current.revision);
        const result = await call<{ items: { id: string; name: string }[] }>({ action: 'modelConnections' });
        expect(result.items.map((item) => item.name)).toEqual(['Account', 'Account (2)']);
        expect(result.items.map((item) => item.id)).toEqual([ids[1], ids[0]]);
        expect(JSON.stringify(result)).not.toContain('legacyProject');
        expect(await call({ action: 'modelScope' })).toMatchObject({
          model: { model: 'local-1', tokens: 0 },
        });
        const other = await open(root, p.id, p.info.revision);
        expect(await other({ action: 'modelScope' })).toMatchObject({
          model: { model: 'local-1', tokens: 12345 },
        });
      } finally {
        await daemon.close();
      }
    }
  }));

test('manual shell consent binds only the saved scope and does not authorize automatic renewal', () =>
  lab(async ({ root, path, p }) => {
    const call = await open(root, p.id, p.info.revision);
    const options = () => call<BuildOptions>({ action: 'buildOptions', includeTerminal: true });
    if ((await options()).engine === 'unsupported') return;
    const guest = path + '-guest';
    mkdirSync(guest, { mode: 0o700 });
    syntheticEngine(root, guest);
    writeFileSync(join(path, 'main.js'), 'export default 42;');
    writeFileSync(join(path, 'other.js'), 'export default 7;');
    await call(local());
    await call({ action: 'scan', key: randomUUID() });
    const before = await options();
    expect(before.terminal).toBe(false);
    const config = {
      action: 'configureBuild',
      files: [0],
      writable: [0],
      check: 0,
      duration: 'hour',
      stamp: before.stamp,
      key: randomUUID(),
      terminal: true,
    } as const;
    const save: Extract<WebCommand, { action: 'configureBuild' }> = { ...config, files: [0], writable: [0] };
    await call(save);
    expect(await options()).toMatchObject({ terminal: true, files: [0], writable: [0], duration: 'hour' });
    for (const text of ['/run node other.js', '/shell bash verify.sh', '修改 main.js 并运行 npm test'])
      expect(await call({ action: 'turnPreview', mode: 'build', text })).toMatchObject({
        issue: 'none',
        files: ['main.js'],
        writable: text.startsWith('/') ? [] : ['main.js'],
      });
    expect(await call({ action: 'buildOptions' })).not.toHaveProperty('terminal');
    expect(await call({ action: 'buildDefaults' })).toMatchObject({ state: 'manual' });
    expect(await call(save)).toMatchObject({ duplicate: true });
    const file = join(root, 'projects', p.id, 'environment.json');
    const raw = readFileSync(file, 'utf8');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(raw), expires: 1 }));
    expect((await options()).terminal).toBe(false);
    writeFileSync(file, raw);
    const { terminal: _, ...legacy } = save;
    await call({ ...legacy, stamp: (await options()).stamp, key: randomUUID() });
    expect((await options()).terminal).toBe(false);
    await expect(call({ ...save, key: randomUUID() })).rejects.toThrow('CONFLICT');
  }));

test.runIf(process.platform === 'win32')(
  'a failed NTFS read settles both setup intents before writing a declaration',
  () =>
    lab(async ({ root, path, p, stop }) => {
      const guest = path + '-private';
      mkdirSync(guest);
      syntheticEngine(root, guest);
      writeFileSync(join(path, 'main.js'), 'export const value = 42;');
      const directory = join(root, 'projects', p.id);
      const client = await open(root, p.id, p.info.revision);
      await client(local());
      await stop();
      let host = projectHost(root, directory, p.info);
      let generation = 0;
      const call = async <T = unknown>(body: WebCommand) =>
        (await host.handle(
          workbenchRequest({
            method: 'workbench.v1',
            id: randomUUID(),
            jsonrpc: '2.0',
            params: { project: p.id, trust: p.info.revision, generation, body },
          }),
        )) as T;
      try {
        for (const action of ['prepareBuild', 'configureBuild'] as const) {
          generation = (await call<{ generation: number }>({ action: 'open' })).generation;
          if (action === 'configureBuild') await call({ action: 'scan', key: randomUUID() });
          const { stamp } = await call<BuildOptions>({ action: 'buildOptions' });
          const key = randomUUID();
          const command: WebCommand =
            action === 'prepareBuild'
              ? { action, stamp, key }
              : { action, stamp, key, files: [0], writable: [0], check: 0, duration: 'day' };
          const original = Worker.prototype.postMessage;
          const deadlines: number[] = [];
          const fault = vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(function (
            this: Worker,
            message,
            transfer,
          ) {
            if (message?.kind === (action === 'prepareBuild' ? 'directory' : 'file')) {
              deadlines.push(message.timeout);
              throw Error('isolated NTFS helper unavailable');
            }
            original.call(this, message, transfer);
          });
          try {
            await expect(call(command)).rejects.toThrow('UNAVAILABLE');
          } finally {
            fault.mockRestore();
          }
          expect(deadlines).toEqual([action === 'prepareBuild' ? 25000 : 6000]);
          await host.close();
          host = projectHost(root, directory, p.info);
          generation = 0;
          generation = (await call<{ generation: number }>({ action: 'open' })).generation;
          expect(await call({ action: 'lookup', intent: key })).toMatchObject({
            intent: { key, action, state: 'declined', reason: 'UNAVAILABLE' },
          });
          expect(await call({ action: 'buildDefaults' })).toMatchObject({ state: 'prepare' });
          expect(await call({ action: 'readiness' })).toMatchObject({ state: 'absent' });
          await expect(call(command)).rejects.toThrow('REVIEW');
          generation = 0;
        }
      } finally {
        await host.close();
      }
    }),
);

test('automatic build setup scans once, binds a source check and renews only its own scope', () =>
  lab(async ({ root, path, p, client }) => {
    const call = await open(root, p.id, p.info.revision);
    const status = () => call<{ state: string; stamp: string }>({ action: 'buildDefaults' });
    const initial = await status();
    if (initial.state === 'unsupported') return;
    expect(initial.state).toBe('missing');
    const guest = path + '-dedicated';
    mkdirSync(guest, { mode: 0o700 });
    const write = (file: string, value: string) => writeFileSync(file, value, { mode: 0o600 });
    const progress = (state: string) =>
      write(join(root, 'build-default.json'), JSON.stringify({ state, path: guest, at: Date.now() }));
    progress('installing');
    expect((await status()).state).toBe('installing');
    await expect(client.projects.open({ path: guest })).rejects.toThrow('DENIED');
    await expect(call({ action: 'prepareBuild', stamp: initial.stamp, key: randomUUID() })).rejects.toThrow(
      'CONFLICT',
    );
    expect(await call({ action: 'buildOptions' })).toMatchObject({ index: 0 });
    syntheticEngine(root, guest);
    // An automatic repair is in progress. The old registration can be
    // unreadable until the verified replacement is published.
    write(join(guest, 'fixture.json'), 'damaged');
    progress('checking');
    expect((await status()).state).toBe('checking');
    progress('ready');
    expect((await status()).state).toBe('invalid');
    syntheticEngine(root, guest);
    progress('failed');
    expect((await status()).state).toBe('failed');
    progress('ready');
    expect((await status()).state).toBe('model');
    await call(local());
    const selected = await status();
    expect(selected.state).toBe('prepare');
    expect(JSON.stringify(selected)).not.toContain(guest);
    mkdirSync(join(path, 'src'));
    write(join(path, 'check.mjs'), 'throw Error("unrelated")');
    write(join(path, 'a.js'), 'export const a=1;');
    write(join(path, 'lib.py'), '# ' + '分页'.repeat(5000) + '\nvalue = 1\n');
    write(join(path, 'empty.js'), '');
    write(join(path, 'data.json'), '{}');
    write(join(path, 'a.js与lib.js'), 'export const literal = true;');
    write(join(path, 'src', 'index.js'), 'export const index=1;');
    write(join(path, 'src', 'index.test.js'), 'throw Error("test")');
    const change = { action: 'prepareBuild', stamp: selected.stamp, key: randomUUID() } as const;
    await call(change);
    expect(await call(change)).toMatchObject({ duplicate: true, revision: 1 });
    await expect(call({ ...change, key: randomUUID() })).rejects.toThrow('CONFLICT');
    expect(await call({ action: 'lookup', intent: change.key })).toMatchObject({
      intent: { state: 'accepted', revision: 1 },
    });
    expect((await status()).state).toBe('ready');
    const file = join(root, 'projects', p.id, 'environment.json');
    const read = () => JSON.parse(readFileSync(file, 'utf8'));
    expect(read()).toMatchObject({
      index: 1,
      files: ['src/index.js'],
      writable: ['src/index.js'],
      suite: { program: 'node', args: ['--check', './src/index.js'], shell: false },
    });
    expect(await call({ action: 'readiness' })).toMatchObject({ state: 'declared', model: 'matched' });
    const group = { action: 'turnPreview', mode: 'build', text: '修改 a.js 和 src/index.js' } as const;
    expect(await call(group)).toMatchObject({
      issue: 'none',
      files: ['a.js', 'src/index.js'],
      writable: ['a.js', 'src/index.js'],
      covered: ['a.js', 'src/index.js'],
      tools: 5,
    });
    expect(await call({ action: 'turnPreview', mode: 'build', text: '运行 npm test' })).toMatchObject({
      issue: 'none',
      files: ['src/index.js', 'a.js', 'a.js与lib.js', 'check.mjs', 'lib.py', 'src/index.test.js'],
      writable: [],
      required: [],
      covered: [],
      check: 'terminal',
      // Linux runs the managed fixture in the local container provider.
      // macOS/VZ and the Windows WSL2 fixture use the authenticated bridge.
      environment: process.platform === 'linux' ? 'container' : 'bridge',
    });
    for (const mode of ['build', 'work'] as const) {
      for (const name of ['a.js', 'lib.py', 'empty.js']) {
        const text = '修改 ' + name;
        expect(await call({ ...group, mode, text })).toMatchObject({
          issue: 'none',
          files: [name],
          required: [name],
          writable: [name],
          covered: [name],
          tools: 3,
        });
        const chat = await call<{ id: string; revision: number }>({
          action: 'create',
          key: randomUUID(),
          title: 'Explicit target',
        });
        const { id } = await call<{ id: string }>({
          action: 'submit',
          session: chat.id,
          revision: chat.revision,
          key: randomUUID(),
          mode,
          text,
        });
        expect((await p.run(id).result(AbortSignal.timeout(5000))).state).toBe('approval');
        const [approval] = await p.approvals();
        expect(approval).toMatchObject({
          id,
          scope: {
            spec: {
              files: [name],
              writable: [name],
              suite: {
                program: name === 'lib.py' ? 'python' : 'node',
                args: expect.arrayContaining(['./' + name]),
                shell: false,
              },
            },
          },
        });
        if (!approval) throw Error('missing approval');
        await p.decide(id, approval.revision, 'reject');
      }
    }
    expect(await call({ ...group, text: '修改a.js和src/index.js' })).toMatchObject({
      issue: 'none',
      writable: ['a.js', 'src/index.js'],
      covered: ['a.js', 'src/index.js'],
    });
    expect(await call({ ...group, text: '修改a.js与lib.js' })).toMatchObject({ issue: 'ambiguous' });
    expect(await call({ ...group, text: '修改“a.js与lib.js”' })).toMatchObject({
      issue: 'none',
      writable: ['a.js与lib.js'],
    });
    for (const other of ['src/index.test.js', 'missing.js', 'check.mjs', 'data.json', '../a.js']) {
      expect(await call({ ...group, text: '修改 ' + other })).toMatchObject({ issue: 'scope' });
    }
    for (const other of ['src/index.test.js', 'missing.js', 'check.mjs']) {
      expect(await call({ ...group, text: '修改 a.js 和 ' + other })).toMatchObject({ issue: 'scope' });
    }
    expect(read().files).toEqual(['src/index.js']);
    expect(await p.approvals()).toEqual([]);
    write(join(path, 'src', 'index.spec.js'), '');
    write(join(path, 'blank.test.js'), '');
    write(join(path, 'src', 'index.test.mjs'), '\uFEFF \t\r\n');
    write(join(path, 'src', 'index.spec.cjs'), "const { test } = require('node:test');");
    write(join(path, 'src', 'other.test.mjs'), "import test from 'node:test';");
    await call({ action: 'scan', key: randomUUID() });
    const refreshed = await status();
    expect(refreshed.state).toBe('prepare');
    await call({ ...change, stamp: refreshed.stamp, key: randomUUID() });
    expect(read()).toMatchObject({ index: 2, files: ['src/index.js'], writable: ['src/index.js'] });
    for (const mode of ['build', 'work'] as const) {
      for (const text of ['新建 Lib/a.js 和 lib/b.js', '新建 first.js 和 first.js/child.js']) {
        expect.soft(await call({ ...group, mode, text }), text).toMatchObject({ issue: 'ambiguous' });
      }
      expect(await call({ ...group, mode, text: '新建 Src/util.js' })).toMatchObject({ issue: 'exists' });
      expect.soft(await call({ ...group, mode, text: '修改 src/index.js' })).toMatchObject({
        issue: 'none',
        files: ['src/index.js', 'src/index.spec.cjs'],
        writable: ['src/index.js'],
        covered: ['src/index.js', 'src/index.spec.cjs'],
      });
      expect(await call({ ...group, mode, text: '修改 src/index.spec.cjs' })).toMatchObject({
        issue: 'scope',
      });
      expect(await call({ ...group, mode, text: '新建 src/index.test.cjs' })).toMatchObject({
        issue: 'none',
        required: ['src/index.test.cjs'],
      });
    }
    // A blank companion is ignored only after observing the indexed file.
    write(join(path, 'src', 'index.spec.js'), "import test from 'node:test';");
    expect(await call({ ...group, text: '修改 src/index.js' })).toMatchObject({ issue: 'stale' });
    const automatic = readFileSync(file, 'utf8');
    write(file, JSON.stringify({ ...read(), expires: 123 }));
    const manual = await status();
    expect(manual.state).toBe('manual');
    await expect(call({ ...change, stamp: manual.stamp, key: randomUUID() })).rejects.toThrow('CONFLICT');
    expect(read().expires).toBe(123);
    write(file, automatic);
    const manualOptions = await call<BuildOptions>({ action: 'buildOptions' });
    const check = manualOptions.check;
    if (check === null) throw Error('missing default check');
    await call({
      action: 'configureBuild',
      key: randomUUID(),
      stamp: manualOptions.stamp,
      duration: 'day',
      files: [check],
      writable: [check],
      check,
    });
    expect(await call({ ...group, text: '修改 a.js' })).toMatchObject({ issue: 'scope' });
    expect(await call(group)).toMatchObject({ issue: 'scope' });
    const listed = await call<{ items: { file: string }[] }>({
      action: 'files',
      index: manualOptions.index,
      after: 0,
    });
    const empty = listed.items.findIndex((item) => item.file === 'empty.js');
    expect(empty).toBeGreaterThanOrEqual(0);
    const emptyConfig = await call<BuildOptions>({ action: 'buildOptions' });
    const blankTest = listed.items.findIndex((item) => item.file === 'blank.test.js');
    expect(blankTest).toBeGreaterThanOrEqual(0);
    await expect(
      call({
        action: 'configureBuild',
        key: randomUUID(),
        stamp: emptyConfig.stamp,
        duration: 'day',
        files: [empty, blankTest],
        writable: [empty],
        check: blankTest,
      }),
    ).rejects.toThrow('DENIED');
    await call({
      action: 'configureBuild',
      key: randomUUID(),
      stamp: emptyConfig.stamp,
      duration: 'day',
      files: [empty],
      writable: [empty],
      check: empty,
    });
    expect(await call({ ...group, text: '修改 empty.js' })).toMatchObject({
      issue: 'none',
      files: ['empty.js'],
      writable: ['empty.js'],
    });
    expect(await call({ ...group, text: '修改 a.js' })).toMatchObject({ issue: 'scope' });
    expect(await call(group)).toMatchObject({ issue: 'scope' });
  }));

test('an existing empty source is a writable fallback, never a starter or a creation', () =>
  lab(async ({ root, path, p }) => {
    const call = await open(root, p.id, p.info.revision);
    const status = () => call<{ state: string; stamp: string }>({ action: 'buildDefaults' });
    if ((await status()).state === 'unsupported') return;
    const guest = path + '-dedicated';
    mkdirSync(guest, { mode: 0o700 });
    syntheticEngine(root, guest);
    await call(local());
    writeFileSync(join(path, 'main.js'), '');
    await call({ action: 'prepareBuild', stamp: (await status()).stamp, key: randomUUID() });
    expect((await status()).state).toBe('ready');
    expect(await call({ action: 'buildOptions' })).toMatchObject({ files: [0], writable: [0], check: 0 });
    for (const mode of ['build', 'work'] as const) {
      expect(await call({ action: 'turnPreview', mode, text: '修改 main.js' })).toMatchObject({
        issue: 'none',
        files: ['main.js'],
        writable: ['main.js'],
        required: ['main.js'],
      });
      expect(await call({ action: 'turnPreview', mode, text: '新建 main.js' })).toMatchObject({
        issue: 'exists',
      });
    }
    expect(readFileSync(join(path, 'main.js'), 'utf8')).toBe('');
  }));

test.each(['fresh', 'indexed', 'README'])(
  'first build in a %s project reserves just one file in isolation',
  (kind) =>
    lab(async ({ root, path, p }) => {
      const call = await open(root, p.id, p.info.revision);
      const status = () => call<{ state: string; stamp: string }>({ action: 'buildDefaults' });
      if ((await status()).state === 'unsupported') return;
      const guest = path + '-dedicated';
      mkdirSync(guest, { mode: 0o700 });
      syntheticEngine(root, guest);
      await call(local());
      if (kind === 'README') writeFileSync(join(path, 'README.md'), '# Local notes');
      const before = readdirSync(path);
      const scan = () => call({ action: 'scan', key: randomUUID() });
      if (kind !== 'fresh') {
        await scan();
        await scan();
      }
      const prepare = async () => {
        const defaults = await status();
        expect(defaults.state).toBe('prepare');
        await call({ action: 'prepareBuild', stamp: defaults.stamp, key: randomUUID() });
        expect((await status()).state).toBe('ready');
      };
      await prepare();
      expect(await call({ action: 'buildOptions' })).toMatchObject({
        index: kind === 'fresh' ? 1 : 2,
        source: 'managed',
        files: [],
        writable: [],
        check: null,
        changed: false,
      });
      expect(await call({ action: 'readiness' })).toMatchObject({
        state: 'declared',
        model: 'matched',
        files: 1,
        writable: 1,
        suite: 'fixed',
      });
      expect(readdirSync(path)).toEqual(before);
      const chat = await p.conversations.create({ title: 'A first file' });
      const submit = (text: string) => chat.submit({ requestKey: randomUUID(), mode: 'build', text });
      for (const [text, file, program] of [
        ['创建一个个人主页', 'index.html', 'node'],
        ['用 Python 写脚本', 'main.py', 'python'],
        ['写一个计算器', 'index.js', 'node'],
        ['用 C++ 写一个小程序', 'main.cpp', 'gcc'],
        // Fresh engineering runs use behavior-v3 for native sources. The
        // fixed host invokes the Rust behavior runner through its Python
        // launcher, which compiles the candidate inside the guest.
        ['用 Rust 写一个小程序', 'main.rs', 'python'],
        ['用 Go 写一个小程序', 'main.go', 'python'],
        ['使用 TypeScript 做一个倒计时', 'index.ts', 'node'],
        ['用 TSX 写一个计数组件', 'index.tsx', 'node'],
        ['用 JSX 写一个计数组件', 'index.jsx', 'node'],
        ['写一个 Bash 脚本', 'main.sh', 'node'],
        ['写一个 Zsh 脚本', 'main.zsh', 'node'],
      ] as const) {
        const run = await submit(text);
        expect((await run.result(AbortSignal.timeout(5000))).state).toBe('approval');
        const held = (await p.approvals()).find((a) => a.id === run.id);
        expect(held).toMatchObject({
          action: 'execute',
          scope: {
            spec: {
              create: file,
              files: [file],
              writable: [file],
              suite: { program, cwd: '.', shell: false },
            },
          },
        });
        expect(JSON.stringify(held?.scope)).not.toContain('Local notes');
        expect((await status()).state).toBe('busy');
        expect(readdirSync(path)).toEqual(before);
        if (!held) throw Error('missing approval');
        await p.decide(run.id, held.revision, 'reject');
      }
      const multiple = await submit('创建 index.js 和 main.js');
      expect((await multiple.result(AbortSignal.timeout(5000))).state).toBe('approval');
      const multipleApproval = (await p.approvals()).find((a) => a.id === multiple.id);
      expect(multipleApproval).toMatchObject({
        action: 'execute',
        scope: {
          spec: {
            create: 'index.js',
            createFiles: ['index.js', 'main.js'],
            files: ['index.js', 'main.js'],
            writable: ['index.js', 'main.js'],
          },
        },
      });
      if (!multipleApproval) throw Error('missing multi-file approval');
      await p.decide(multiple.id, multipleApproval.revision, 'reject');
      const webMultiple = await submit('创建 index.html、style.css 和 app.js');
      expect((await webMultiple.result(AbortSignal.timeout(5000))).state).toBe('approval');
      const webApproval = (await p.approvals()).find((a) => a.id === webMultiple.id);
      expect(webApproval).toMatchObject({
        scope: {
          spec: {
            createFiles: ['index.html', 'style.css', 'app.js'],
            files: ['index.html', 'style.css', 'app.js'],
            writable: ['index.html', 'style.css', 'app.js'],
            suite: { program: 'node', cwd: '.', shell: false },
          },
        },
      });
      if (!webApproval) throw Error('missing web multi-file approval');
      await p.decide(webMultiple.id, webApproval.revision, 'reject');
      expect(readdirSync(path)).toEqual(before);
      async function refused(text: string, reason: string) {
        const run = await submit(text);
        expect(await run.result(AbortSignal.timeout(5000))).toMatchObject({ state: 'failed', reason });
        expect(await p.approvals()).toEqual([]);
      }
      await refused('写入 ../../nested/app.js', 'TARGET_SCOPE');
      await refused('创建 ../qwq.txt 文件', 'TARGET_SCOPE');
      await refused('创建 qwq.txt 和 note.txt', 'TARGET_AMBIGUOUS');
      await refused('创建 src/Widget.test.tsx', 'TARGET_SCOPE');
      await refused('新建 scripts/test.sh', 'TARGET_SCOPE');
      const longText = await submit('创建 qwq.txt 写 10000 行');
      expect((await longText.result(AbortSignal.timeout(5000))).state).toBe('approval');
      const longApproval = (await p.approvals()).find((a) => a.id === longText.id);
      if (!longApproval) throw Error('missing long-text approval');
      await p.decide(longText.id, longApproval.revision, 'reject');
      await refused('创建 qwq.txt 写 1000001 行', 'TARGET_LIMIT');
      await refused('修改 index.js', 'TARGET_SCOPE');
      const request = '创建一个qwq.txt文件，然后写10行文本，随意内容';
      const named = async () => {
        const task = await submit(request);
        expect(await task.result(AbortSignal.timeout(5000))).toMatchObject({ state: 'approval' });
        const [held] = await p.approvals();
        expect(held).toMatchObject({
          id: task.id,
          action: 'execute',
          scope: {
            prompt: request,
            spec: {
              files: ['qwq.txt'],
              writable: ['qwq.txt'],
              target: { file: 'qwq.txt', create: true, lines: 10 },
              suite: {
                program: 'node',
                args: ['-e', expect.stringContaining('TextDecoder'), './qwq.txt', '10'],
                shell: false,
              },
            },
          },
        });
        if (!held) throw Error('missing approval');
        expect(JSON.stringify(held.scope)).not.toContain('index.html');
        expect(JSON.stringify(held.scope)).not.toContain('mainReport'); // A native run has no Web recipient.
        expect(await call({ action: 'inbox', after: 0, watermark: 0 })).toMatchObject({
          items: [{ scope: { create: 'qwq.txt', lines: 10 } }],
        });
        await p.decide(task.id, held.revision, 'reject');
      };
      await named();
      expect(readdirSync(path)).toEqual(before);
      if (kind !== 'indexed') return;
      const target = join(path, 'index.html');
      const blocked = async () => {
        const run = await submit('创建网页');
        expect((await run.result(AbortSignal.timeout(5000))).state).toBe('failed');
        expect(await p.approvals()).toEqual([]);
      };
      if (process.platform !== 'win32') {
        symlinkSync(path + '-missing', target);
        await blocked();
        unlinkSync(target);
      }
      writeFileSync(target, '<html><body>Already here</body></html>');
      await blocked();
      await scan();
      await prepare();
      const options = await call<BuildOptions>({ action: 'buildOptions' });
      expect(options).toMatchObject({ files: [0], writable: [0], check: 0, changed: false });
      await named();
      const newText = join(path, 'qwq.txt');
      if (process.platform !== 'win32') {
        symlinkSync(path + '-missing', newText);
        await refused(request, 'TARGET_EXISTS');
        unlinkSync(newText);
      }
      writeFileSync(newText, 'user text');
      await refused(request, 'TARGET_EXISTS');
      expect(readFileSync(newText, 'utf8')).toBe('user text');
      unlinkSync(newText);
      expect(readFileSync(target, 'utf8')).toContain('Already here');
      await call({
        action: 'configureBuild',
        key: randomUUID(),
        stamp: options.stamp,
        files: [0],
        writable: [0],
        check: 0,
        duration: 'day',
      });
      await refused(request, 'TARGET_SCOPE');
      unlinkSync(target);
      await scan();
      expect((await status()).state).toBe('manual');
    }),
);

test('script commands include project dependencies but never widen writable files', () =>
  lab(async ({ root, path, p }) => {
    const call = await open(root, p.id, p.info.revision);
    const status = () => call<{ state: string; stamp: string }>({ action: 'buildDefaults' });
    if ((await status()).state === 'unsupported') return;
    const guest = path + '-guest';
    mkdirSync(guest, { mode: 0o700 });
    syntheticEngine(root, guest);
    await call(local());
    mkdirSync(join(path, 'scripts'));
    mkdirSync(join(path, 'vendor'));
    const scripts = [
      'check.sh',
      'lib.bash',
      'check.cmd',
      'check.ps1',
      'lib.psm1',
      'check.cjs',
      'check.py',
      'update.sh',
      '更新.ps1',
    ];
    for (const file of scripts) writeFileSync(join(path, 'scripts', file), 'echo ok');
    writeFileSync(join(path, 'index.js'), 'module.exports = 42;');
    writeFileSync(join(path, 'package.json'), '{"scripts":{"check":"bash scripts/check.sh"}}');
    const manifests = [
      'yarn.lock',
      'npm-shrinkwrap.json',
      'pnpm-lock.yaml',
      'tsconfig.app.json',
      'jsconfig.json',
    ];
    for (const file of manifests) writeFileSync(join(path, file), '{}');
    writeFileSync(join(path, 'gradle.properties'), 'local-only');
    writeFileSync(join(path, 'vendor', 'other.js'), 'ignored');
    writeFileSync(join(path, 'unknown.dat'), 'ignored');
    await call({ action: 'scan', key: randomUUID() });
    await call({ action: 'prepareBuild', stamp: (await status()).stamp, key: randomUUID() });
    const preview = (text: string) =>
      call<{ files: string[] }>({ action: 'turnPreview', mode: 'build', text });
    const inputs = [
      'index.js',
      'package.json',
      ...manifests,
      ...scripts.map((file) => 'scripts/' + file),
    ].sort();
    for (const text of [
      'omni-tools',
      'corepack --version',
      'clangd-18 --version',
      'patch --version',
      'tree --version',
      'findstr.exe --version',
      'cmd.exe /d /c ver',
      '$PSVersionTable.PSVersion',
    ]) {
      expect(await preview(text), text).toMatchObject({
        issue: 'none',
        files: [],
        writable: [],
        required: [],
        check: 'terminal',
      });
    }
    for (const text of [
      'tree -L 2',
      'findstr.exe /s echo scripts\\*.sh',
      '/run bash scripts/check.sh',
      '/shell sh ./scripts/check.sh',
      '/bash source scripts/lib.bash',
      '/powershell & .\\scripts\\check.ps1',
      '/run cmd.exe /d /c scripts\\check.cmd',
      '/run node scripts/check.cjs',
      '/run node --run check -- "前端 App" --mode=dev',
      '/run yarn run check',
      '/run python3 scripts/check.py',
      '/run powershell.exe -File ".\\scripts\\check.ps1"',
      '/shell bash -eu "scripts/check.sh"',
      '运行 bash scripts/update.sh',
      '运行脚本 scripts/更新.ps1',
      'run ./scripts/update.sh',
      '执行 .\\scripts\\更新.ps1',
      'execute script "./scripts/update.sh"',
      '运行 npm run lint:fix',
    ]) {
      const view = await preview(text);
      expect(view, text).toMatchObject({ issue: 'none', writable: [], required: [], check: 'terminal' });
      expect(view.files.slice().sort(), text).toEqual(inputs);
    }
    for (const text of [
      '/run echo ok\n\n[Source reference {}]\nbash scripts/check.sh',
      '/run pwd',
      '修改 index.js',
      '修改 index.js 不要运行 bash scripts/check.sh',
      '修改 index.js\n\n[Diff reference {}]\n运行 bash scripts/check.sh',
    ])
      expect(await preview(text), text).toMatchObject({ files: ['index.js'] });
    for (const text of ['/run cat ./scripts/check.sh', '/run Get-Content .\\scripts\\check.sh'])
      expect(await preview(text), text).toMatchObject({ files: ['index.js', 'scripts/check.sh'] });
    for (const text of ['在 scripts 子目录运行 node --version', 'In scripts run node --version']) {
      const view = await preview(text);
      expect(view, text).toMatchObject({ issue: 'none', writable: [], required: [], check: 'terminal' });
      expect(view.files.slice().sort()).toEqual(
        ['index.js', ...scripts.map((name) => 'scripts/' + name)].sort(),
      );
    }
    for (const text of [
      '修改 index.js 并运行 bash scripts/check.sh',
      '修改 index.js 后运行 node --run check',
      '修改 index.js 后运行 pnpm run check',
    ]) {
      const view = await preview(text);
      expect(view, text).toMatchObject({ issue: 'none', writable: ['index.js'], required: ['index.js'] });
      expect(view.files, text).toEqual(
        expect.arrayContaining(['scripts/check.sh', 'scripts/lib.bash', 'scripts/check.cjs', 'package.json']),
      );
      expect(view.files).not.toContain('vendor/other.js');
      expect(view.files).not.toContain('gradle.properties');
      expect(view.files).toEqual(expect.arrayContaining(manifests));
    }
  }));

test('a script, manifest or test can start a terminal before the project has a source entry', () =>
  lab(async ({ root, path, p }) => {
    const call = await open(root, p.id, p.info.revision);
    const status = () => call<{ state: string; stamp: string }>({ action: 'buildDefaults' });
    if ((await status()).state === 'unsupported') return;
    const guest = path + '-dedicated';
    mkdirSync(guest, { mode: 0o700 });
    syntheticEngine(root, guest);
    await call(local());
    const preview = (text: string) => call({ action: 'turnPreview', mode: 'build', text });
    const prepare = async () => {
      const before = await status();
      expect(before.state).toBe('prepare');
      await call({ action: 'prepareBuild', stamp: before.stamp, key: randomUUID() });
      expect((await status()).state).toBe('ready');
    };
    const inputs = [
      ['package.json', '{"scripts":{"check":"node --version"}}', '/run node --run check'],
      ['check.test.cjs', 'require("node:test").test("ok", () => {});', '/run node --test'],
      ['check.sh', 'echo ok', '/run bash check.sh'],
      ['check.ps1', 'Write-Output ok', '/run ./check.ps1'],
      ['pom.xml', '<project/>', '/run cat pom.xml'],
      ['build.gradle.kts', 'plugins { java }', '/run cat build.gradle.kts'],
      ['build.ninja', 'build demo: phony', '/run ninja -n'],
    ] as const;
    for (const [file, content, text] of inputs) {
      writeFileSync(join(path, file), content);
      await call({ action: 'scan', key: randomUUID() });
      await prepare();
      expect(await preview(text)).toMatchObject({
        issue: 'none',
        files: [file],
        writable: [],
        required: [],
        check: 'terminal',
      });
      expect(await preview('/tools')).toMatchObject({ issue: 'none', writable: [], check: 'terminal' });
      expect(await preview('/test')).toMatchObject({ issue: 'scope' });
      expect(await preview('修改 ' + file)).not.toMatchObject({ issue: 'none' });
      expect(await preview('新建 src/index.js')).toMatchObject({ issue: 'none', writable: ['src/index.js'] });
      unlinkSync(join(path, file));
    }
    writeFileSync(join(path, 'main.js'), 'console.log(42)');
    writeFileSync(join(path, 'orders.sh'), 'echo 12');
    writeFileSync(join(path, 'orders.ps1'), 'Write-Output 12');
    await call({ action: 'scan', key: randomUUID() });
    await prepare();
    expect(await preview('修改 main.js')).toMatchObject({ issue: 'none', writable: ['main.js'] });
    expect(await preview('修改 orders.sh')).toMatchObject({ issue: 'none', writable: ['orders.sh'] });
    expect(await preview('修改 orders.ps1')).not.toMatchObject({ issue: 'none' });
    expect(await preview('修改 main.js 和 orders.ps1')).not.toMatchObject({ issue: 'none' });
    expect(await preview('/run bash orders.sh')).toMatchObject({
      issue: 'none',
      writable: [],
      check: 'terminal',
    });
  }));

test('automatic setup does not treat unsupported existing files as a new project', () =>
  lab(async ({ root, path, p }) => {
    const call = await open(root, p.id, p.info.revision);
    const status = () => call<{ state: string; stamp: string }>({ action: 'buildDefaults' });
    if ((await status()).state === 'unsupported') return;
    const guest = path + '-dedicated';
    mkdirSync(guest, { mode: 0o700 });
    syntheticEngine(root, guest);
    await call(local());
    writeFileSync(join(path, 'image.dat'), 'unrelated');
    await call({ action: 'prepareBuild', stamp: (await status()).stamp, key: randomUUID() });
    expect((await status()).state).toBe('empty');
    expect(await call({ action: 'readiness' })).toEqual({ state: 'absent' });
    expect(readdirSync(path)).toEqual(['image.dat']);
  }));

test('read-only Super selects all named files, never starts engineering and reopens twice without replay', () =>
  lab(async ({ root, path, p, client, stop }) => {
    const model = await localModel(client, p);
    try {
      const call = await open(root, p.id, p.info.revision);
      const a = 'throw Error("never execute this input");\n';
      const b = 'export const second = 42;\n';
      writeFileSync(join(path, 'a.js'), a);
      writeFileSync(join(path, 'b.js'), b);
      writeFileSync(join(path, 'c.js'), 'throw Error("unselected");');
      const extra = Array.from({ length: 7 }, (_, i) => 'extra-' + i + '.js');
      for (const file of extra) writeFileSync(join(path, file), 'export const extra = true;\n');
      const text = '只读分析 a.js、b.js 比较行为';
      const query = { action: 'turnPreview', mode: 'build', text, binding: { revision: 1 } } as const;
      await call({ action: 'scan', key: randomUUID() });
      const snapshot = { action: 'snapshot', watermark: 0, after: 0 } as const;
      const before = await call(snapshot);
      expect(before).toMatchObject({ total: 0, usage: { requests: 0, tokens: 0 } });
      for (const prompt of [
        text,
        '/inspect a.js, b.js explain',
        '只读分析 a.js，b.js，解释区别',
        '请只读查看 a.js 和 b.js',
      ]) {
        const preview = await call({ ...query, text: prompt });
        expect(preview).toMatchObject({
          kind: 'inspect',
          environment: 'snapshot',
          issue: 'none',
          files: ['a.js', 'b.js'],
          writable: [],
          check: 'none',
          requests: 1,
          tools: 0,
          tokens: 16384,
        });
        expect(JSON.stringify(preview)).not.toContain('never execute');
      }
      const many = await call({
        ...query,
        text: '只读分析 ' + ['a.js', 'b.js', ...extra].join('、') + ' 比较这些模块',
      });
      expect(many).toMatchObject({
        kind: 'inspect',
        issue: 'none',
        files: ['a.js', 'b.js', ...extra],
        writable: [],
      });
      const submittedText = '只读分析 ' + ['a.js', 'b.js', ...extra].join('、') + ' 比较这些模块';
      for (const prompt of [
        'a.js、absent.js',
        'a.js， ../b.js',
        'a.js,b.js,',
        'a.js、a.js',
        'a.js b.js',
        '/a.js',
        'https://test/a.js',
        '"a.js"',
        'a.js\n\n[Source reference {}]\nb.js',
      ]) {
        expect(await call({ ...query, text: '只读分析 ' + prompt })).toMatchObject({
          kind: 'inspect',
          issue: 'scope',
          files: [],
        });
      }
      expect(await call({ ...query, binding: { revision: 2 } })).toMatchObject({ issue: 'stale' });
      expect(await call(snapshot)).toEqual(before);
      expect(model.received).toHaveLength(0);
      const c = await call<{ id: string; revision: number }>({
        action: 'create',
        title: 'Inspect',
        key: randomUUID(),
      });
      const submit = {
        ...query,
        action: 'submit',
        session: c.id,
        revision: c.revision,
        key: randomUUID(),
        text: submittedText,
      } as const;
      const { id } = await call<{ id: string }>(submit);
      const run = p.run(id);
      expect(await run.result(AbortSignal.timeout(5000))).toMatchObject({ state: 'approval' });
      const [ticket] = await p.approvals();
      if (!ticket) throw Error('missing investigation approval');
      const { revision, digest } = ticket;
      const approval = { id, revision, digest };
      expect(await call({ action: 'modelScope', approval })).toMatchObject({
        approval: { ...approval, mode: 'build' },
      });
      expect(await call({ action: 'inbox', after: 0, watermark: 0 })).toMatchObject({
        items: [{ id, scope: { inspect: true, files: ['a.js', 'b.js', ...extra], writable: [] } }],
      });
      expect(model.received).toHaveLength(0);
      await call({
        action: 'decide',
        approval: id,
        revision,
        digest,
        decision: 'approve',
        key: randomUUID(),
      });
      const result = await run.result(AbortSignal.timeout(5000));
      expect(result).toMatchObject({
        state: 'completed',
        answer: '回答内容\n\n只读分析了 a.js、b.js、' + extra.join('、') + '。未运行项目程序或写入文件。',
      });
      const transmitted = model.received[0] ?? '';
      expect(transmitted).toContain('never execute');
      expect(transmitted).toContain('second = 42');
      expect(transmitted).not.toContain('unselected');
      expect(JSON.parse(transmitted).tools ?? []).toEqual([]);
      const thread = { action: 'thread', session: c.id, after: 0, watermark: 0 } as const;
      const expected = {
        items: [
          {
            id,
            state: 'completed',
            review: false,
            terminal: false,
            input: submittedText,
            answer: result.answer,
          },
        ],
      };
      expect(await call(thread)).toMatchObject(expected);
      await expect(call({ action: 'workerThread', session: c.id, run: id })).rejects.toThrow('DENIED');
      const usage = await call({ action: 'usage' });
      expect(usage).toMatchObject({ usage: { tokens: 21, requests: 1, reserved: 0, unknown: 0 } });
      await stop();
      for (let i = 0; i < 2; i++) {
        const daemon = await startDaemon(root);
        try {
          const reopened = await open(root, p.id, p.info.revision);
          expect(await reopened(thread)).toMatchObject(expected);
          expect(await reopened(submit)).toMatchObject({ id, duplicate: true });
          expect(await reopened({ action: 'usage' })).toEqual(usage);
        } finally {
          await daemon.close();
        }
      }
      expect(model.received).toHaveLength(1);
      for (const file of extra) unlinkSync(join(path, file));
      const db = openJournal(join(root, 'projects', p.id, 'product.sqlite'), p.id);
      try {
        for (const name of [
          'execution-ref',
          'execution-evidence',
          'bridge-intent',
          'task-view',
          'worker-view',
          'review',
          'candidate',
          'terminal',
          'delivery-intent',
          'ticket',
        ])
          expect(db.list(name)).toEqual([]);
      } finally {
        db.close();
      }
      expect(readdirSync(path).sort()).toEqual(['a.js', 'b.js', 'c.js']);
      expect(readFileSync(join(path, 'a.js'), 'utf8')).toBe(a);
      expect(readFileSync(join(path, 'b.js'), 'utf8')).toBe(b);
    } finally {
      model.close();
    }
  }));

test('a narrow read-only turn preserves both ends of a large file, the small file and the full question', () =>
  lab(async ({ root, path, p, client }) => {
    const model = await localModel(client, p);
    try {
      const call = await open(root, p.id, p.info.revision);
      const long =
        'const first = 1;\n' +
        '/*树🌳*/\n'.repeat(5000) +
        'const omitted = 5;\n' +
        '/*树🌳*/\n'.repeat(5000) +
        'const last = 2;';
      writeFileSync(join(path, 'large.js'), long);
      writeFileSync(join(path, 'small.js'), 'const second = 3;');
      writeFileSync(join(path, 'hidden.js'), 'const hidden = 4;');
      await call({ action: 'scan', key: randomUUID() });
      const text = '只读分析 large.js、small.js 比较两份源码';
      const query = { mode: 'work', text } as const;
      expect(await call({ ...query, action: 'turnPreview' })).toMatchObject({
        issue: 'none',
        files: ['large.js', 'small.js'],
        requests: 1,
        tools: 0,
      });
      const c = await call<{ id: string; revision: number }>({
        action: 'create',
        title: 'Long inspection',
        key: randomUUID(),
      });
      const { id } = await call<{ id: string }>({
        ...query,
        action: 'submit',
        binding: { revision: 1, contextWindow: 8192 },
        session: c.id,
        revision: c.revision,
        key: randomUUID(),
      });
      const run = p.run(id);
      expect(await run.result(AbortSignal.timeout(5000))).toMatchObject({ state: 'approval' });
      const [ticket] = await p.approvals();
      if (!ticket) throw Error('missing investigation approval');
      expect(model.received).toEqual([]);
      await p.decide(id, ticket.revision, 'approve');
      expect(await run.result(AbortSignal.timeout(5000))).toMatchObject({
        state: 'completed',
        answer: expect.stringContaining('未检查省略的内容'),
      });
      expect(model.received).toHaveLength(1);
      const wire = JSON.parse(model.received[0] ?? '{}');
      expect(wire.tools ?? []).toEqual([]);
      const prompt = wire.messages.at(-1).content;
      for (const part of ['const first', 'const last', 'const second', 'tailStartLine', 'incomplete', text])
        expect(prompt).toContain(part);
      expect(prompt).not.toMatch(/const (hidden|omitted)|\\ud[89a-f][0-9a-f]{2}/i);
      expect(prompt.length).toBeLessThanOrEqual(8000);
      expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(16384);
      expect(readFileSync(join(path, 'large.js'), 'utf8')).toBe(long);
    } finally {
      model.close();
    }
  }));

test('a changed Work inspection input invalidates approval without contacting the model', () =>
  lab(async ({ root, path, p, client }) => {
    const model = await localModel(client, p);
    try {
      const call = await open(root, p.id, p.info.revision);
      const edge = 'a'.repeat(18000);
      writeFileSync(join(path, 'a.js'), edge + 'before' + edge);
      await call({ action: 'scan', key: randomUUID() });
      const c = await call<{ id: string; revision: number }>({
        action: 'create',
        title: 'Read',
        key: randomUUID(),
      });
      const text = '/inspect a.js explain';
      const { id } = await call<{ id: string }>({
        action: 'submit',
        mode: 'work',
        session: c.id,
        revision: c.revision,
        text,
        key: randomUUID(),
      });
      const run = p.run(id);
      expect((await run.result(AbortSignal.timeout(5000))).state).toBe('approval');
      const [ticket] = await p.approvals();
      if (!ticket) throw Error('missing investigation approval');
      const { revision, digest } = ticket;
      expect(await call({ action: 'modelScope', approval: { id, revision, digest } })).toMatchObject({
        approval: { mode: 'work' },
      });
      writeFileSync(join(path, 'a.js'), edge + 'update' + edge);
      expect(await call({ action: 'turnPreview', mode: 'work', text })).toMatchObject({ issue: 'stale' });
      await p.decide(id, revision, 'approve');
      expect(await run.result(AbortSignal.timeout(5000))).toMatchObject({
        state: 'failed',
        reason: 'CONFLICT',
      });
      expect(model.received).toEqual([]);
      expect(readFileSync(join(path, 'a.js'), 'utf8')).toBe(edge + 'update' + edge);
    } finally {
      model.close();
    }
  }));

test('preview and admission both reject insufficient product allowance before disclosure', () =>
  lab(async ({ root, path, p, client }) => {
    const model = await localModel(client, p, true, 10000);
    try {
      const call = await open(root, p.id, p.info.revision);
      writeFileSync(join(path, 'a.js'), 'example');
      await call({ action: 'scan', key: randomUUID() });
      const query = { action: 'turnPreview', mode: 'build', text: '只读分析 a.js' } as const;
      expect(await call(query)).toMatchObject({ kind: 'inspect', tokens: 16384, issue: 'budget' });
      const long = { ...query, text: query.text + ' 解释' + '原文'.repeat(2500) };
      expect(await call(long)).toMatchObject({ issue: 'budget' });
      const c = await call<{ id: string; revision: number }>({
        action: 'create',
        title: 'Budget',
        key: randomUUID(),
      });
      for (const request of [query, long]) {
        const { id } = await call<{ id: string }>({
          ...request,
          action: 'submit',
          session: c.id,
          revision: c.revision,
          key: randomUUID(),
        });
        expect(await p.run(id).result(AbortSignal.timeout(5000))).toMatchObject({
          state: 'failed',
          reason: 'BUDGET',
        });
      }
      expect(await p.approvals()).toEqual([]);
      expect(model.received).toEqual([]);
    } finally {
      model.close();
    }
  }));

test('Super and Work check the complete engineering instruction before approval or charging', () =>
  lab(async ({ root, path, p }) => {
    const call = await open(root, p.id, p.info.revision);
    const state = () => call<{ state: string; stamp: string }>({ action: 'buildDefaults' });
    if ((await state()).state === 'unsupported') return;
    const guest = path + '-dedicated';
    mkdirSync(guest, { mode: 0o700 });
    syntheticEngine(root, guest);
    await call(local());
    writeFileSync(join(path, 'main.js'), 'export const greeting = 1;');
    await call({ action: 'prepareBuild', stamp: (await state()).stamp, key: randomUUID() });
    const before = await call({ action: 'usage' });
    for (const mode of ['build', 'work'] as const) {
      const { id: session } = await call<{ id: string }>({
        action: 'create',
        title: 'Engineering window',
        key: randomUUID(),
      });
      const turn = (text: string, contextWindow: number) => ({
        mode,
        text,
        binding: { revision: 1, contextWindow },
      });
      for (const detail of ['要求'.repeat(1000), '"'.repeat(1350)]) {
        const text = '修改 main.js，' + detail + ' 保留结尾';
        const narrow = turn(text, 8192);
        expect(await call({ action: 'turnPreview', ...narrow })).toMatchObject({
          issue: 'limit',
          kind: 'change',
        });
        const { id } = await call<{ id: string }>({
          action: 'submit',
          ...narrow,
          key: randomUUID(),
          revision: 1,
          session,
        });
        expect(await p.run(id).result(AbortSignal.timeout(5000))).toMatchObject({
          state: 'failed',
          reason: 'MODEL_CONTEXT',
        });
        expect(await p.approvals()).toEqual([]);
        const full = turn(text, 32768);
        expect(await call({ action: 'turnPreview', ...full })).toMatchObject({ issue: 'none' });
        const next = await call<{ id: string }>({
          action: 'submit',
          ...full,
          key: randomUUID(),
          revision: 1,
          session,
        });
        expect(await p.run(next.id).result(AbortSignal.timeout(5000))).toMatchObject({ state: 'approval' });
        const [ticket] = await p.approvals();
        expect(ticket).toMatchObject({ id: next.id, scope: { prompt: text } });
        if (!ticket) throw Error('missing approval');
        await p.decide(next.id, ticket.revision, 'reject');
      }
    }
    expect(await call({ action: 'usage' })).toEqual(before);
    expect(readdirSync(path)).toEqual(['main.js']);
  }));

test('large single-module Super and Work requests reach approval across execution windows', () =>
  lab(async ({ root, path, p }) => {
    const call = await open(root, p.id, p.info.revision);
    await call(local());
    const guest = path + '-dedicated';
    mkdirSync(guest, { mode: 0o700 });
    syntheticEngine(root, guest);
    const state = await call<{ state: string; stamp: string }>({ action: 'buildDefaults' });
    if (state.state === 'unsupported') return;
    expect(state.state).toBe('prepare');
    await call({ action: 'prepareBuild', stamp: state.stamp, key: randomUUID() });
    for (const [mode, count] of [
      ['build', 255],
      ['build', 256],
      ['work', 256],
    ] as const) {
      const dir = count === 255 ? 'backend' : 'src';
      const files = Array.from({ length: count }, (_, i) => dir + '/part' + i + '.js');
      const text = '创建 ' + files.join('、');
      const preview = await call<{
        available: number;
        tools: number;
        requests: number;
        required: string[];
        issue: string;
      }>({
        action: 'turnPreview',
        mode,
        text,
      });
      expect(preview.issue).toBe('none');
      expect(preview.required).toEqual(files);
      expect(preview.tools).toBe(2 * count + 1);
      expect(preview.requests).toBe(2 * count + (mode === 'build' ? 4 : 2));
      expect(preview.available).toBeGreaterThanOrEqual(preview.tools);
      const chat = await call<{ id: string; revision: number }>({
        action: 'create',
        title: mode,
        key: randomUUID(),
      });
      const { id } = await call<{ id: string }>({
        action: 'submit',
        mode,
        text,
        key: randomUUID(),
        session: chat.id,
        revision: chat.revision,
      });
      expect(await p.run(id).result(AbortSignal.timeout(5000))).toMatchObject({ state: 'approval' });
      const [approval] = await p.approvals();
      if (!approval) throw Error('missing approval');
      expect(approval).toMatchObject({ id, scope: { spec: { files, writable: files, createFiles: files } } });
      await p.decide(id, approval.revision, 'reject');
    }
    expect(await call({ action: 'usage' })).toMatchObject({ usage: { tokens: 0, requests: 0, reserved: 0 } });
    expect(readdirSync(path)).toEqual([]);
  }));

test('a file check cannot cover a second target and a four-file plan keeps running capacity', () =>
  lab(async ({ root, path, p }) => {
    const call = await open(root, p.id, p.info.revision);
    await call(local());
    const files = ['a.js', 'b.js', 'c.js', 'd.js', 'test.js'];
    // Each source and the combined scope exceed the former admission caps.
    for (const file of files)
      writeFileSync(join(path, file), '// ' + '大'.repeat(5500) + '\nthrow Error("not run");');
    const guest = path + '-dedicated';
    mkdirSync(guest, { mode: 0o700 });
    syntheticEngine(root, guest);
    await call({ action: 'scan', key: randomUUID() });
    const options = () => call<BuildOptions>({ action: 'buildOptions' });
    if ((await options()).platform === 'other') return;
    const c = await call<{ id: string; revision: number }>({
      action: 'create',
      title: 'Scope',
      key: randomUUID(),
    });
    await call({
      action: 'setBudgetPolicy',
      revision: 0,
      workers: 5,
      subagents: 5,
      requests: 6,
      ask: true,
      key: randomUUID(),
    });
    for (const [check, text, issue, reason, tools] of [
      [0, '修改 a.js 和 b.js', 'coverage', 'TARGET_COVERAGE', 5],
      [4, '修改 a.js、b.js、c.js、d.js', 'budget', 'TARGET_BUDGET', 9],
    ] as const) {
      await call({
        action: 'configureBuild',
        duration: 'hour',
        key: randomUUID(),
        stamp: (await options()).stamp,
        files: [0, 1, 2, 3, 4],
        writable: [0, 1, 2, 3],
        check,
      });
      const query = { action: 'turnPreview', text, mode: 'build' } as const;
      expect(await call({ ...query, text: '创建 a.js' })).toMatchObject({ issue: 'exists' });
      const preview = await call(query);
      expect(preview).toMatchObject({
        kind: 'change',
        files,
        issue: check === 0 ? issue : 'none',
        tools,
        // A Worker receives a reusable execution segment. Exhausting this
        // segment continues the same durable run instead of imposing a model
        // request ceiling.
        available: 512,
        covered: check === 0 ? ['a.js'] : [],
        required: files.slice(0, check === 0 ? 2 : 4),
      });
      const { id } = await call<{ id: string }>({
        ...query,
        action: 'submit',
        session: c.id,
        revision: c.revision,
        key: randomUUID(),
      });
      if (check === 0) {
        expect(await p.run(id).result(AbortSignal.timeout(5000))).toMatchObject({ state: 'failed', reason });
        expect(await p.approvals()).toEqual([]);
      } else {
        expect(await p.run(id).result(AbortSignal.timeout(5000))).toMatchObject({ state: 'approval' });
        const [approval] = await p.approvals();
        if (!approval) throw Error('missing approval');
        await p.decide(id, approval.revision, 'reject');
      }
    }
    await call({
      action: 'setBudgetPolicy',
      revision: 1,
      workers: 5,
      subagents: 5,
      requests: 10,
      ask: true,
      key: randomUUID(),
    });
    for (const mode of ['work', 'build'] as const) {
      expect(await call({ action: 'turnPreview', text: '修改 a.js、b.js、c.js、d.js', mode })).toMatchObject({
        issue: 'none',
        requests: 10,
        tools: 9,
        available: 512,
      });
    }
    expect(await call({ action: 'usage' })).toMatchObject({ usage: { tokens: 0, requests: 0, reserved: 0 } });
  }));

test('an interrupted inspection preserves usage and recovery without inventing a project write', () =>
  lab(async ({ root, path, p, client, stop }) => {
    const model = await localModel(client, p, false);
    try {
      const call = await open(root, p.id, p.info.revision);
      writeFileSync(join(path, 'a.js'), 'example');
      await call({ action: 'scan', key: randomUUID() });
      const c = await call<{ id: string; revision: number }>({
        action: 'create',
        title: 'Read interruption',
        key: randomUUID(),
      });
      const { id } = await call<{ id: string }>({
        action: 'submit',
        mode: 'build',
        text: '只读分析 a.js',
        session: c.id,
        revision: c.revision,
        key: randomUUID(),
      });
      const run = p.run(id);
      expect((await run.result(AbortSignal.timeout(5000))).state).toBe('approval');
      await p.decide(id, 1, 'approve');
      expect((await run.result(AbortSignal.timeout(5000))).state).toBe('review');
      const check = async (read: typeof call, busy: boolean) => {
        expect(await read({ action: 'usage' })).toMatchObject({
          usage: { requests: 1, unknown: 16384, reserved: 0 },
        });
        expect(await read({ action: 'buildOptions' })).toMatchObject({ busy });
        expect(await p.checkpoint()).toMatchObject({ unresolved: [id] });
        expect(model.received).toHaveLength(1);
      };
      await check(call, false);
      await stop();
      for (const damaged of [false, true]) {
        if (damaged) {
          const db = openJournal(join(root, 'projects', p.id, 'product.sqlite'), p.id);
          try {
            db.atomic(() => db.put('execution-evidence', id, { proofs: [] }));
          } finally {
            db.close();
          }
        }
        const daemon = await startDaemon(root);
        try {
          await check(await open(root, p.id, p.info.revision), damaged);
        } finally {
          await daemon.close();
        }
      }
    } finally {
      model.close();
    }
  }));

test('WB long drafts, repeated submissions and conversation history reach one metered Main call', () =>
  lab(async ({ root, p, client }) => {
    const model = await localModel(client, p);
    try {
      const call = await open(root, p.id, p.info.revision);
      const { id: session } = await call<{ id: string }>({
        action: 'create',
        title: 'Long turn',
        key: randomUUID(),
      });
      const draft = '🌐'.repeat(32768);
      await call({ action: 'save', key: randomUUID(), session, revision: 0, text: draft });
      expect(await call({ action: 'draft', session })).toMatchObject({ text: draft, revision: 1 });
      const text = '开始 ' + '长消息🌳'.repeat(1150) + 'a'.repeat(13000) + ' 完整结尾';
      const submit = {
        action: 'submit',
        session,
        revision: 1,
        key: randomUUID(),
        family: 'super',
        mode: 'ask',
        text,
        binding: { revision: 1 },
      } as const;
      const { id } = await call<{ id: string }>(submit);
      expect(await call(submit)).toMatchObject({ id });
      const run = p.run(id);
      if ((await run.result(AbortSignal.timeout(5000))).state === 'approval')
        await p.decide(id, 1, 'approve');
      expect(await run.result(AbortSignal.timeout(5000))).toMatchObject({
        state: 'completed',
        answer: '回答内容',
      });
      expect(model.received).toHaveLength(1);
      const wire = JSON.parse(model.received[0] ?? '{}');
      expect(wire.messages.at(-1)).toMatchObject({ role: 'user', content: text });
      expect(wire.messages[0].content).not.toContain('完整结尾');
      expect(await call({ action: 'thread', session, after: 0, watermark: 0 })).toMatchObject({
        total: 1,
        items: [{ input: text, answer: '回答内容' }],
      });
      const narrow = await call<{ id: string }>({
        ...submit,
        key: randomUUID(),
        binding: { revision: 1, contextWindow: 8192 },
      });
      expect(await p.run(narrow.id).result(AbortSignal.timeout(5000))).toMatchObject({
        state: 'failed',
        reason: 'MODEL_CONTEXT',
      });
      expect(await p.approvals()).toEqual([]);
      expect(model.received).toHaveLength(1);
      expect(await call({ action: 'usage' })).toMatchObject({
        usage: { requests: 1, tokens: 21, unknown: 0, reserved: 0 },
      });
    } finally {
      model.close();
    }
  }));

test('a narrow discussion includes its system instructions and avoids wrapping escaped text twice', () =>
  lab(async ({ root, p, client }) => {
    const model = await localModel(client, p);
    try {
      const call = await open(root, p.id, p.info.revision);
      const send = async (text: string) => {
        const { id: session } = await call<{ id: string }>({
          action: 'create',
          title: 'Small window',
          key: randomUUID(),
        });
        const { id } = await call<{ id: string }>({
          action: 'submit',
          mode: 'ask',
          family: 'super',
          binding: { revision: 1, contextWindow: 8192 },
          revision: 1,
          session,
          text,
          key: randomUUID(),
        });
        return p.run(id).result(AbortSignal.timeout(5000));
      };
      const before = await call({ action: 'usage' });
      expect(await send('a'.repeat(4800))).toMatchObject({ state: 'failed', reason: 'MODEL_CONTEXT' });
      expect(model.received).toEqual([]);
      expect(await call({ action: 'usage' })).toEqual(before);
      const escaped = '解释这段数据 ' + '"'.repeat(1800) + ' 保留结尾';
      expect(await send(escaped)).toMatchObject({ state: 'completed', answer: '回答内容' });
      expect(model.received).toHaveLength(1);
      const messages = JSON.parse(model.received[0] ?? '{}').messages;
      expect(messages[0].content).toContain('Main in Super mode');
      expect(messages.at(-1)).toMatchObject({ role: 'user', content: escaped });
      expect(await call({ action: 'usage' })).toMatchObject({
        usage: { requests: 1, tokens: 21, unknown: 0, reserved: 0 },
      });
    } finally {
      model.close();
    }
  }));

test('read-only Super reserves the selected window and passes the entire approved question', () =>
  lab(async ({ root, path, p, client }) => {
    const model = await localModel(client, p);
    try {
      const call = await open(root, p.id, p.info.revision);
      writeFileSync(join(path, 'source.js'), '//first\n' + 'x'.repeat(35000) + '\n//last');
      await call({ action: 'scan', key: randomUUID() });
      const text = '只读分析 source.js ' + '核实'.repeat(2450) + ' 保留最后的问题';
      const mode = 'build';
      const binding = { revision: 1, contextWindow: 32768 };
      const preview = await call<{ tokens: number; issue: string }>({
        action: 'turnPreview',
        binding,
        text,
        mode,
      });
      expect(preview.issue).toBe('none');
      expect(preview.tokens).toBeGreaterThan(16384);
      expect(preview.tokens).toBeLessThanOrEqual(32768);
      expect(
        await call({ action: 'turnPreview', binding: { ...binding, contextWindow: 8192 }, text, mode }),
      ).toMatchObject({ issue: 'limit' });
      const { id: session } = await call<{ id: string }>({
        action: 'create',
        title: 'Read long turn',
        key: randomUUID(),
      });
      const narrow = await call<{ id: string }>({
        action: 'submit',
        key: randomUUID(),
        session,
        revision: 1,
        text,
        mode,
        binding: { ...binding, contextWindow: 8192 },
      });
      expect(await p.run(narrow.id).result(AbortSignal.timeout(5000))).toMatchObject({
        state: 'failed',
        reason: 'MODEL_CONTEXT',
      });
      expect(await p.approvals()).toEqual([]);
      expect(model.received).toHaveLength(0);
      const { id } = await call<{ id: string }>({
        action: 'submit',
        key: randomUUID(),
        session,
        revision: 1,
        text,
        mode,
        binding,
      });
      const run = p.run(id);
      expect(await run.result(AbortSignal.timeout(5000))).toMatchObject({ state: 'approval' });
      const [ticket] = await p.approvals();
      if (!ticket) throw Error('missing approval');
      expect(model.received).toHaveLength(0);
      await p.decide(id, ticket.revision, 'approve');
      expect(await run.result(AbortSignal.timeout(5000))).toMatchObject({ state: 'completed' });
      expect(model.received).toHaveLength(1);
      const wire = JSON.parse(model.received[0] ?? '{}');
      const content = wire.messages.at(-1).content;
      expect(content.endsWith(text)).toBe(true);
      expect(content).toContain('//first');
      expect(content).toContain('//last');
      expect(content).toContain('incomplete');
    } finally {
      model.close();
    }
  }));
