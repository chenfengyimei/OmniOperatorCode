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
import { startDaemon } from '@omnioperator/product-daemon';
import { connect } from '@omnioperator/product-sdk';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { openJournal } from '@omnioperator/product-store';
import type {
  BuildOptions,
  ModelScope,
  Preferences,
  WebCommand,
  WorkbenchRequest,
} from '@omnioperator/wb-contracts';
import { startWeb } from '@omnioperator/web-gateway';
import { expect, test, vi } from 'vitest';
import { lab } from '../product/fixture.js';

const assets = resolve('interfaces/cli/dist/web');
async function open(root: string, project: string, trust: number) {
  const { generation } = (await workbench(
    { project, trust, generation: 0, body: { action: 'open' } },
    root,
  )) as { generation: number };
  return <T = unknown>(body: WorkbenchRequest['params']['body']) =>
    workbench({ project, trust, generation, body }, root) as Promise<T>;
}
const local = () =>
  ({
    action: 'modelConfigure',
    provider: 'local',
    port: 11434,
    name: 'Local',
    model: 'offline',
    key: randomUUID(),
    revision: 0,
  }) as const;
const sha = (data: string) => createHash('sha256').update(data).digest('hex');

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

test('profile preferences and connections survive a restart, stale writes fail and budgets stay local', () =>
  lab(async ({ root, path, p, client, stop }) => {
    const first = await open(root, p.id, p.info.revision);
    const defaults = await first<Preferences>({ action: 'preferences' });
    expect(defaults).toEqual({
      revision: 0,
      mode: 'ask',
      send: 'enter',
      language: 'zh',
      theme: 'system',
      compact: false,
    });
    const next = {
      ...defaults,
      mode: 'plan',
      send: 'modifier',
      theme: 'dark',
      compact: true,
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
    await expect(second({ ...next, key: randomUUID() })).rejects.toThrow('CONFLICT');
    const budget = {
      action: 'setBudget',
      key: randomUUID(),
      revision: 1,
      tokens: 550000,
      cost: 2350000,
      rate: 1120000,
      previous: { tokens: 1000000, cost: 1000000, rate: 1000000 },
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
      });
      expect(await reopened({ action: 'modelConnections' })).toMatchObject({
        ready: true,
        items: [{ model: 'offline' }],
      });
      const original = await open(root, p.id, p.info.revision);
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
    write(file, JSON.stringify({ ...cfg, independentReview: true }));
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
    await save(refreshed.stamp);
    const next = { ...direct, key: randomUUID() };
    const work = await call<{ id: string }>(next);
    expect(work).toMatchObject({ mode: 'work' });
    expect(await call(next)).toMatchObject({ id: work.id, duplicate: true });
    await expect(call({ ...next, mode: 'build' })).rejects.toThrow('CONFLICT');
    expect((await p.run(work.id).result(AbortSignal.timeout(5000))).state).toBe('approval');
    const [approval] = await p.approvals();
    expect(approval).toMatchObject({ id: work.id, scope: { spec: { direct: true } } });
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
          model: { model: 'local-1', tokens: 1000000 },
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

function syntheticEngine(root: string, guest: string) {
  const write = (file: string, value: string) => writeFileSync(file, value, { mode: 0o600 });
  // Private metadata only. The fixture cannot run a tool or contact a guest.
  const hash = 'a'.repeat(64);
  const manifest = JSON.stringify({ image: 'sha256:' + hash, executableDigest: hash });
  const bridge = JSON.stringify({
    instance: 'omnicode-123456789012',
    boot: randomUUID(),
    machine: hash,
    packageDigest: hash,
    launcher: hash,
    program: join(guest, 'unavailable'),
  });
  write(join(guest, 'fixture.json'), manifest);
  write(join(guest, 'bridge.json'), bridge);
  write(join(guest, 'bridge.key'), 'b'.repeat(32));
  write(
    join(root, 'build-engine.json'),
    JSON.stringify({ path: guest, manifest: sha(manifest), bridge: sha(bridge), automatic: hash }),
  );
}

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
    expect(await p.approvals()).toEqual([]);
    await call({ action: 'scan', key: randomUUID() });
    const refreshed = await status();
    expect(refreshed.state).toBe('prepare');
    await call({ ...change, stamp: refreshed.stamp, key: randomUUID() });
    expect(read()).toMatchObject({ index: 2, files: ['src/index.js'], writable: ['src/index.js'] });
    write(file, JSON.stringify({ ...read(), expires: 123 }));
    const manual = await status();
    expect(manual.state).toBe('manual');
    await expect(call({ ...change, stamp: manual.stamp, key: randomUUID() })).rejects.toThrow('CONFLICT');
    expect(read().expires).toBe(123);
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
        ['用 Rust 写一个小程序', 'main.rs', 'rustc'],
        ['用 Go 写一个小程序', 'main.go', 'python'],
        ['使用 TypeScript 做一个倒计时', 'index.ts', 'node'],
        ['写入 ../../nested/app.js', 'app.js', 'node'],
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
      unlinkSync(target);
      await scan();
      expect((await status()).state).toBe('manual');
    }),
);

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
