import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import type { Envelope, WebCommand } from '@omnioperator/wb-contracts';
import { pairing } from '@omnioperator/web-gateway';
import { expect, test } from 'vitest';

const build = 'f'.repeat(64),
  origin = 'http://127.0.0.1:53129';
const project = { id: randomUUID(), name: 'project', trust: 3 };
const scope = { project: project.id, trust: project.trust };
function fixture(manual = false) {
  let time = 100;
  let cleaned = 0;
  const notices: string[] = [];
  const host = pairing(build, () => time, manual ? (code) => notices.push(code) : undefined);
  function page() {
    const connection = randomUUID();
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const publicKey = keys.publicKey.export({ type: 'spki', format: 'der' }).subarray(-65).toString('hex');
    function send(
      body: WebCommand,
      fields: Partial<Envelope> = {},
      reload?: string,
      signed = reload,
      sequence?: string,
      signedSequence = sequence,
    ) {
      const e: Envelope = {
        version: '1.6.0',
        instance: host.instance,
        build,
        connection,
        request: randomUUID(),
        activity: false,
        body,
        ...fields,
      };
      const raw = Buffer.from(JSON.stringify(e));
      const prefix =
        origin +
        '\nPOST\n/workbench/v1\n' +
        (signed ? 'reload ' + signed + '\n' : signedSequence ? 'sequence ' + signedSequence + '\n' : '');
      const proof = sign('sha256', Buffer.concat([Buffer.from(prefix), raw]), {
        key: keys.privateKey,
        dsaEncoding: 'ieee-p1363',
      }).toString('hex');
      return host.accept(e, origin, proof, raw, {
        ...(reload ? { reload } : {}),
        ...(sequence ? { sequence } : {}),
      });
    }
    function pair(entry: { launch?: string; reload?: string } = {}, fields: Partial<Envelope> = {}) {
      const e: Envelope = {
        version: '1.6.0',
        instance: host.instance,
        build,
        connection,
        request: randomUUID(),
        activity: false,
        body: { action: 'pair', publicKey },
        ...fields,
      };
      return host.accept(e, origin, undefined, Buffer.from(JSON.stringify(e)), entry);
    }
    function ordered(sequence: number, body: WebCommand, fields: Partial<Envelope> = {}, signed = sequence) {
      return send(
        body,
        { version: '1.8.0', ...fields },
        undefined,
        undefined,
        String(sequence),
        String(signed),
      );
    }
    return { connection, send, pair, ordered, claim: () => send({ action: 'claim' }) };
  }
  const prepare = () => host.prepareLaunch(project, () => cleaned++);
  function open() {
    const tab = page();
    const grant = prepare();
    tab.pair({ launch: host.redeem(grant.token) });
    expect(tab.claim()).toMatchObject({ response: { mode: 'work', projects: [project], waiting: false } });
    return tab;
  }
  return {
    host,
    page,
    notices,
    prepare,
    open,
    cleaned: () => cleaned,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

test('a launch requires both private steps, either token is consumed once, never first-come-first-served', () => {
  const { host, prepare, cleaned, page, notices } = fixture();
  const grant = prepare();
  const stranger = page();
  expect(() => stranger.pair()).toThrow('LOCKED');
  expect(() => stranger.pair({ reload: randomUUID() })).toThrow('LOCKED');
  expect(host.list()).toEqual([]);
  expect(() => host.redeem('0'.repeat(64))).toThrow('LOCKED');
  expect(() => page().pair({ launch: grant.token })).toThrow('LOCKED');
  const proof = host.redeem(grant.token);
  expect(proof).not.toBe(grant.token);
  expect(() => host.redeem(grant.token)).toThrow('LOCKED');
  expect(() => page().pair({ launch: proof }, { version: '1.5.0' })).toThrow('DENIED');
  expect(() => page().pair({ launch: proof }, { instance: randomUUID() })).toThrow('VERSION');
  const tab = page();
  tab.pair({ launch: proof });
  expect(() => page().pair({ launch: proof })).toThrow('LOCKED');
  expect(cleaned()).toBe(1);
  expect(notices).toHaveLength(0);
  expect(tab.claim()).toMatchObject({ response: { mode: 'work', projects: [project] } });
  expect(() => tab.send({ action: 'open' }, { ...scope, project: randomUUID() })).toThrow('DENIED');
  expect(() => tab.send({ action: 'open' }, { ...scope, trust: 4 })).toThrow('DENIED');
});

test('a direct window has each workbench permission only for its opened project', () => {
  const tab = fixture().open();
  const result = tab.send({ action: 'open' }, scope);
  if (!('finish' in result) || !result.finish) throw Error();
  result.finish({ generation: 9 });
  const commands: WebCommand[] = [
    { action: 'scan', key: randomUUID() },
    { action: 'ar.subject', id: 'area', kind: 'workstream', key: randomUUID() },
    {
      action: 'decide',
      key: randomUUID(),
      approval: randomUUID(),
      digest: build,
      decision: 'reject',
      revision: 1,
    },
    {
      action: 'prepare',
      key: randomUUID(),
      run: randomUUID(),
      kind: 'apply',
      candidate: build,
      proof: build,
    },
    {
      action: 'prepare',
      key: randomUUID(),
      run: randomUUID(),
      kind: 'commit',
      candidate: build,
      proof: build,
    },
  ];
  for (const command of commands) {
    const opened = { ...scope, generation: 9 };
    expect(() => tab.send(command, { ...opened, project: randomUUID() })).toThrow('DENIED');
    expect(() => tab.send(command, { ...opened, generation: 10 })).toThrow('CONFLICT');
    expect(tab.send(command, opened)).toMatchObject({ mode: 'work', params: { ...opened, body: command } });
  }
});

test('overlapping launchers can redeem their own window once without cancelling each other', () => {
  const { host, prepare, page, cleaned } = fixture();
  const first = prepare();
  const second = prepare();
  const tab = page();
  tab.pair({ launch: host.redeem(second.token) });
  second.cancel();
  const other = page();
  other.pair({ launch: host.redeem(first.token) });
  expect(tab.claim()).toMatchObject({ response: { mode: 'work' } });
  expect(other.claim()).toMatchObject({ response: { mode: 'work' } });
  expect(cleaned()).toBe(2);
  expect(host.list().filter((p) => p.claimed)).toHaveLength(2);
});

test.each(['cancel', 'forget', 'stop', 'timeout', 'rollback'])('pending launch ends on %s', (reason) => {
  const { host, prepare, cleaned, advance } = fixture();
  const grant = prepare();
  if (reason === 'cancel') grant.cancel();
  if (reason === 'forget') host.forget(project.id);
  if (reason === 'stop') host.revoke();
  if (reason === 'timeout') advance(90000);
  if (reason === 'rollback') advance(-1);
  expect(() => host.redeem(grant.token)).toThrow('LOCKED');
  expect(cleaned()).toBe(1);
  expect(host.list()).toEqual([]);
});

test('only a signed transfer from a direct page can rotate its key and keep its original generation', () => {
  const { open, page, host } = fixture();
  const first = open();
  const result = first.send({ action: 'open' }, scope);
  if (!('finish' in result) || !result.finish) throw Error();
  result.finish({ generation: 9 });
  const reading = first.send({ action: 'usage' }, { ...scope, generation: 9 });
  const entry = randomUUID();
  expect(() => first.send({ action: 'lock' }, {}, entry, randomUUID())).toThrow('DENIED');
  first.send({ action: 'lock' }, {}, entry);
  expect(() => first.send({ action: 'projects' })).toThrow('LOCKED');
  if (!('finish' in reading) || !reading.finish) throw Error();
  expect(() => reading.finish?.({})).toThrow('LOCKED');
  const stranger = page();
  expect(() => stranger.pair({ reload: randomUUID() })).toThrow('LOCKED');
  const next = page();
  next.pair({ reload: entry });
  expect(next.claim()).toMatchObject({ response: { mode: 'work', projects: [project] } });
  const reopened = next.send({ action: 'open' }, scope);
  if (!('finish' in reopened) || !reopened.finish) throw Error();
  expect(() => reopened.finish?.({ generation: 10 })).toThrow('LOCKED');
  const repeat = page();
  expect(() => repeat.pair({ reload: entry })).toThrow('LOCKED');
  expect(
    host
      .list()
      .filter((row) => row.claimed)
      .map((row) => row.id),
  ).toEqual([next.connection]);
});

test.each(['timeout', 'explicit lock', 'revoke', 'forget', 'clock rollback'])(
  'no refresh grant after %s',
  (reason) => {
    const { open, page, host, advance } = fixture();
    const first = open(),
      entry = randomUUID();
    first.send({ action: 'lock' }, {}, reason === 'explicit lock' ? undefined : entry);
    if (reason === 'timeout') advance(10000);
    if (reason === 'revoke') host.revoke(first.connection);
    if (reason === 'forget') host.forget(project.id);
    if (reason === 'clock rollback') advance(-1);
    const next = page();
    expect(() => next.pair({ reload: entry })).toThrow('LOCKED');
    expect(host.list()).toHaveLength(0);
  },
);

test.each([false, true])(
  'a legacy refresh cannot extend the idle or absolute deadline (active=%s)',
  (active) => {
    const { open, page, advance } = fixture();
    const first = open(),
      entry = randomUUID();
    if (active)
      for (let i = 0; i < 29; i++) {
        advance(960000);
        first.send({ action: 'projects' }, { activity: true });
      }
    advance(active ? 959999 : 1799999);
    first.send({ action: 'lock' }, {}, entry);
    const next = page();
    next.pair({ reload: entry });
    next.claim();
    advance(1);
    expect(() => next.send({ action: 'projects' })).toThrow('LOCKED');
  },
);

const current = { version: '1.8.0' } as const;
function launched(f: ReturnType<typeof fixture>) {
  const tab = f.page();
  const proof = f.host.redeem(f.prepare().token);
  expect(tab.pair({ launch: proof }, current)).toMatchObject({ direct: true, sequenced: true });
  expect(tab.ordered(1, { action: 'claim' })).toMatchObject({
    response: { mode: 'work', projects: [project] },
  });
  return tab;
}

test('a live launcher window survives inactivity and sleep but still binds trust, generation and revocation', () => {
  const f = fixture();
  const tab = launched(f);
  tab.ordered(2, { action: 'open' }, scope).finish?.({ generation: 9 });
  const target = { ...scope, generation: 9 };
  f.advance(30 * 60 * 1000);
  expect(tab.ordered(3, { action: 'usage' }, target).finish?.({})).toEqual({});
  f.advance(9 * 60 * 60 * 1000);
  expect(() => tab.ordered(4, { action: 'usage' }, { ...target, trust: 4 })).toThrow('DENIED');
  expect(() => tab.ordered(5, { action: 'usage' }, { ...target, generation: 10 })).toThrow('CONFLICT');
  const reload = randomUUID();
  tab.send({ action: 'lock' }, current, reload);
  const resumed = f.page();
  expect(resumed.pair({ reload }, current)).toMatchObject({ sequenced: true });
  expect(() => tab.ordered(6, { action: 'projects' })).toThrow('LOCKED');
  expect(() => resumed.claim()).toThrow('DENIED');
  resumed.ordered(1, { action: 'claim' });
  f.advance(48 * 60 * 60 * 1000);
  const read = resumed.ordered(2, { action: 'usage' }, target);
  f.host.revoke(resumed.connection);
  expect(() => read.finish?.({})).toThrow('LOCKED');
  expect(() => resumed.ordered(3, { action: 'projects' })).toThrow('LOCKED');
});

test('signed request order permits concurrent reads, rejects replay even after eviction, and never reopens a write', () => {
  const f = fixture();
  const tab = launched(f);
  tab.ordered(2, { action: 'open' }, scope).finish?.({ generation: 9 });
  const fields = { ...scope, generation: 9, request: randomUUID() };
  const write = { action: 'scan', key: randomUUID() } as const;
  expect(() => tab.ordered(3, write, fields, 4)).toThrow('DENIED');
  expect(() => tab.send({ action: 'projects' }, current)).toThrow('DENIED');
  expect(() => tab.ordered(3, { action: 'projects' }, { version: '1.7.0' })).toThrow('DENIED');
  tab.ordered(4, { action: 'projects' });
  tab.ordered(3, write, fields);
  expect(() => tab.ordered(3, write, fields)).toThrow('DENIED');
  expect(() => tab.ordered(4, { action: 'projects' })).toThrow('DENIED');
  expect(() => tab.ordered(5, write, fields)).toThrow('DENIED');
  tab.ordered(4099, { action: 'projects' });
  expect(() => tab.ordered(3, write, fields)).toThrow('DENIED');
  tab.ordered(24001, { action: 'projects' });
  expect(() => tab.ordered(4099, { action: 'projects' })).toThrow('DENIED');
  expect(tab.ordered(24000, { action: 'projects' }).response).toMatchObject({ mode: 'work' });
  tab.send({ action: 'lock' }, current);
  expect(f.host.list()).toEqual([]);
});

test('manual work and legacy claims cannot switch to the window lifetime', () => {
  const f = fixture(true);
  const manual = f.page();
  expect(manual.pair({}, current)).toMatchObject({ sequenced: false });
  f.host.allow(f.notices[0] ?? '', 'work', [project]);
  expect(() => manual.ordered(1, { action: 'claim' })).toThrow('DENIED');
  manual.send({ action: 'claim' }, current);
  const classic = f.open();
  expect(() => classic.ordered(1, { action: 'projects' })).toThrow('DENIED');
  f.advance(1800000);
  expect(() => manual.send({ action: 'projects' }, current)).toThrow('LOCKED');
  expect(() => classic.send({ action: 'projects' })).toThrow('LOCKED');
});

test.each(['chat', 'work'] as const)('manual %s cannot be converted into an automatic refresh', (mode) => {
  const { page, notices, host } = fixture(true),
    tab = page();
  tab.pair();
  expect(tab.claim()).toMatchObject({ response: { waiting: true } });
  host.allow(notices[0] ?? '', mode, [project]);
  expect(tab.claim()).toMatchObject({ response: { mode } });
  if (mode === 'chat') {
    expect(() =>
      tab.send({ action: 'ar.subject', id: 'area', kind: 'workstream', key: randomUUID() }, scope),
    ).toThrow('DENIED');
  }
  expect(() => tab.send({ action: 'lock' }, {}, randomUUID())).toThrow('DENIED');
  tab.send({ action: 'lock' });
  expect(host.list()).toEqual([]);
});

test.each(['read', 'approval', 'chat', 'work'] as const)(
  'WB08 sidebar writes on a %s page require chat permission and the opened project generation',
  (mode) => {
    const { host, notices, page } = fixture(true);
    const tab = page();
    const version = '1.16.0';
    tab.pair({}, { version });
    host.allow(notices[0] ?? '', mode, [project]);
    tab.send({ action: 'claim' }, { version });
    tab.send({ action: 'open' }, { ...scope, version }).finish?.({ generation: 2 });
    const target = { ...scope, version, generation: 2 } as const;
    const session = randomUUID();
    const changes: WebCommand[] = [
      { action: 'pinSession', session, key: randomUUID(), revision: 3, pinned: true },
      { action: 'renameSession', session, key: randomUUID(), revision: 3, title: 'Name' },
    ];
    for (const command of changes) {
      expect(() => tab.send(command, { ...target, project: randomUUID() })).toThrow('DENIED');
      if (mode === 'chat' || mode === 'work') {
        expect(() => tab.send(command, { ...target, generation: 1 })).toThrow('CONFLICT');
        expect(tab.send(command, target)).toMatchObject({ mode, params: { body: command } });
      } else expect(() => tab.send(command, target)).toThrow('DENIED');
    }
  },
);
const nativeScope = { ...scope, version: '1.7.0', generation: 5 } as const;

test.each(['read', 'work'] as const)('a manual %s page cannot open native dialogs', (mode) => {
  const { host, notices, page } = fixture(true);
  const tab = page();
  tab.pair({}, { version: '1.7.0' });
  host.allow(notices[0] ?? '', mode, [project]);
  tab.claim();
  tab.send({ action: 'open' }, scope).finish?.({ generation: 5 });
  expect(() => tab.send({ action: 'addLocalProject' }, nativeScope)).toThrow('DENIED');
  expect(() => tab.send({ action: 'showDirectory' }, nativeScope)).toThrow('DENIED');
  expect(tab.send({ action: 'chooseProject' }, nativeScope)).toMatchObject({ selection: true });
});

test('only the requesting direct page gains a confirmed project and its reload retains the same scopes', () => {
  const { open, page } = fixture();
  const next = { ...project, id: randomUUID() };
  const tab = open(),
    peer = open();
  const add = { action: 'addLocalProject' } as const;
  expect(() => tab.send(add, nativeScope)).toThrow('CONFLICT');
  tab.send({ action: 'open' }, scope).finish?.({ generation: 5 });
  expect(() => tab.send(add, { ...nativeScope, generation: 6 })).toThrow('CONFLICT');
  expect(() => tab.send(add, { ...nativeScope, trust: 4 })).toThrow('DENIED');
  expect(() => tab.send(add, { ...nativeScope, version: '1.6.0' })).toThrow('DENIED');
  const request = randomUUID();
  const show = tab.send({ action: 'showDirectory' }, { ...nativeScope, request });
  expect(() => show.attach?.(next)).toThrow('DENIED');
  expect(() => tab.send(add, { ...nativeScope, request })).toThrow('DENIED');
  const choice = tab.send(add, nativeScope);
  choice.attach?.(next);
  expect(() => choice.attach?.({ ...next, id: randomUUID() })).toThrow('DENIED');
  tab.send(add, nativeScope).attach?.(next);
  expect(() => tab.send(add, nativeScope).attach?.({ ...next, trust: 4 })).toThrow('CONFLICT');
  expect(tab.send({ action: 'projects' })).toMatchObject({ response: { projects: [project, next] } });
  expect(peer.send({ action: 'projects' })).toMatchObject({ response: { projects: [project] } });
  expect(() => peer.send({ action: 'open' }, { ...scope, project: next.id })).toThrow('DENIED');
  expect(() => tab.send(add, { ...nativeScope, project: next.id })).toThrow('CONFLICT');
  const late = tab.send(add, nativeScope);
  const reload = randomUUID();
  tab.send({ action: 'lock' }, nativeScope, reload);
  expect(() => late.attach?.({ ...next, id: randomUUID() })).toThrow('LOCKED');
  const fresh = page();
  fresh.pair({ reload }, { version: '1.7.0' });
  expect(fresh.claim()).toMatchObject({ response: { mode: 'work', projects: [project, next] } });
  expect(() => late.check?.()).toThrow('LOCKED');
  for (let i = 2; i < 16; i++) fresh.send(add, nativeScope).attach?.({ ...next, id: randomUUID() });
  expect(() => fresh.send(add, nativeScope)).toThrow('BUDGET');
  expect(fresh.send({ action: 'showDirectory' }, nativeScope).directory).toBe('showDirectory');
});

test('revoking the initiating page invalidates a pending native confirmation', () => {
  const { host, open } = fixture();
  const tab = open();
  tab.send({ action: 'open' }, scope).finish?.({ generation: 5 });
  const selection = tab.send({ action: 'addLocalProject' }, nativeScope);
  host.revoke(tab.connection);
  expect(() => selection.attach?.({ ...project, id: randomUUID() })).toThrow('LOCKED');
});

test('WB 1.9 model actions and turn bindings require a direct work grant, current generation and signed sequence', () => {
  const version = '1.9.0';
  const f = fixture(true);
  const manual = f.page();
  manual.pair({}, { version });
  f.host.allow(f.notices[0] ?? '', 'work', [project]);
  manual.send({ action: 'claim' }, { version });
  manual.send({ action: 'open' }, { version, ...scope }).finish?.({ generation: 1 });
  const tab = f.page();
  tab.pair({ launch: f.host.redeem(f.prepare().token) }, { version });
  tab.ordered(1, { action: 'claim' }, { version });
  tab.ordered(2, { action: 'open' }, { version, ...scope }).finish?.({ generation: 1 });
  const target = { ...scope, version, generation: 1 } as const;
  const commands: WebCommand[] = [
    { action: 'modelConnections' },
    { action: 'modelCatalogue' },
    { action: 'modelDiscover', connection: randomUUID() },
    {
      action: 'modelConfigure',
      name: 'Test',
      provider: 'local',
      key: randomUUID(),
      port: 11434,
      model: 'local',
      revision: 0,
    },
    { action: 'modelDefault', revision: 1, key: randomUUID(), connection: randomUUID() },
    {
      action: 'submit',
      session: randomUUID(),
      revision: 1,
      text: 'test',
      key: randomUUID(),
      mode: 'ask',
      binding: { revision: 1 },
    },
  ];
  let sequence = 2;
  for (const command of commands) {
    expect(() => manual.send(command, target)).toThrow('DENIED');
    expect(() => tab.ordered(++sequence, command, { ...target, generation: 2 })).toThrow('CONFLICT');
    expect(tab.ordered(++sequence, command, target)).toMatchObject({
      mode: 'work',
      params: { body: command },
    });
  }
});

test('a missing secondary folder narrows only a pending grant and the target is mandatory', () => {
  const { host } = fixture(true);
  const second = { ...project, id: randomUUID(), name: 'another' };
  const grant = host.prepareLaunch([project, second], () => {});
  const peer = host.prepareLaunch([second, project], () => {});
  host.omitRestored(grant.token, second.id);
  expect(host.directScope(grant.token, false)).toEqual([project]);
  expect(host.directScope(peer.token, false)).toEqual([second, project]);
  expect(() => host.omitRestored(grant.token, project.id)).toThrow('LOCKED');
  const third = host.prepareLaunch([project, second], () => {});
  host.forget(second.id);
  expect(host.directScope(host.redeem(third.token), true)).toEqual([project]);
  expect(() => host.redeem(peer.token)).toThrow('LOCKED');
});

test.each([
  '1.11.0',
  '1.12.0',
  '1.13.0',
  '1.14.0',
  '1.15.0',
  '1.16.0',
  '1.17.0',
  '1.18.0',
  '1.19.0',
  '1.20.0',
  '1.21.0',
  '1.22.0',
  '1.23.0',
  '1.24.0',
  '1.25.0',
  '1.26.0',
  '1.27.0',
  '1.28.0',
  '1.29.0',
  '1.30.0',
  '1.31.0',
  '1.32.0',
  '1.33.0',
  '1.34.0',
  '1.35.0',
  '1.36.0',
  '1.37.0',
  '1.38.0',
  '1.39.0',
  '1.40.0',
] as const)(
  'WB %s restores the target first and reserves setup for current signed direct windows',
  (version) => {
    const f = fixture(true);
    const second = { ...project, id: randomUUID(), name: 'another' };

    const grant = f.host.prepareLaunch([second, project], () => {});
    const tab = f.page();
    tab.pair({ launch: f.host.redeem(grant.token) }, { version });
    expect(tab.ordered(1, { action: 'claim' }, { version })).toMatchObject({
      response: { projects: [second, project] },
    });
    const manual = f.page();
    manual.pair({}, { version });
    f.host.allow(f.notices[0] ?? '', 'work', [project]);
    manual.send({ action: 'claim' }, { version });
    for (const page of [tab, manual]) {
      const reply =
        page === tab
          ? page.ordered(2, { action: 'open' }, { ...scope, version })
          : page.send({ action: 'open' }, { ...scope, version });
      reply.finish?.({ generation: 1 });
    }
    let n = 2;
    const target = { ...scope, version, generation: 1 } as const;
    const commands: WebCommand[] = [
      { action: 'chooseEngine' },
      { action: 'preferences' },
      { action: 'buildOptions' },
      {
        action: 'setPreferences',
        mode: 'ask',
        send: 'modifier',
        language: 'zh',
        compact: true,
        theme: 'dark',
        permission: 'ask',
        key: randomUUID(),
        revision: 0,
      },
      {
        action: 'setBudget',
        key: randomUUID(),
        revision: 1,
        previous: { tokens: 2, cost: 2, rate: 2 },
        tokens: 5,
        cost: 3,
        rate: 2,
      },
      {
        action: 'configureBuild',
        key: randomUUID(),
        files: [0],
        writable: [0],
        check: 0,
        duration: 'day',
        stamp: 'a'.repeat(64),
      },
    ];
    if (
      version !== '1.18.0' &&
      version !== '1.19.0' &&
      version !== '1.20.0' &&
      version !== '1.21.0' &&
      version !== '1.22.0' &&
      version !== '1.23.0' &&
      version !== '1.24.0' &&
      version !== '1.25.0' &&
      version !== '1.26.0' &&
      version !== '1.27.0' &&
      version !== '1.28.0' &&
      version !== '1.29.0' &&
      version !== '1.30.0' &&
      version !== '1.31.0' &&
      version !== '1.32.0' &&
      version !== '1.33.0' &&
      version !== '1.34.0' &&
      version !== '1.35.0' &&
      version !== '1.36.0' &&
      version !== '1.37.0' &&
      version !== '1.38.0' &&
      version !== '1.39.0' &&
      version !== '1.40.0'
    )
      delete (commands[3] as { permission?: string }).permission;
    if (
      version === '1.31.0' ||
      version === '1.32.0' ||
      version === '1.33.0' ||
      version === '1.34.0' ||
      version === '1.35.0' ||
      version === '1.36.0' ||
      version === '1.37.0' ||
      version === '1.38.0' ||
      version === '1.39.0' ||
      version === '1.40.0'
    ) {
      commands.push(
        { action: 'layout' },
        {
          action: 'setLayout',
          key: randomUUID(),
          revision: 0,
          layout: {
            root: 'root',
            groups: [{ id: 'root', tabs: [{ id: 'primary', page: 'chat' }] }],
            splits: [],
          },
        },
      );
    }
    const inspect = {
      action: 'submit',
      text: '只读分析 a.js、b.js',
      session: randomUUID(),
      mode: 'build',
      revision: 1,
      key: randomUUID(),
    } as const;
    if (
      version === '1.19.0' ||
      version === '1.20.0' ||
      version === '1.21.0' ||
      version === '1.22.0' ||
      version === '1.23.0' ||
      version === '1.24.0' ||
      version === '1.25.0' ||
      version === '1.26.0' ||
      version === '1.27.0' ||
      version === '1.28.0' ||
      version === '1.29.0' ||
      version === '1.30.0' ||
      version === '1.31.0' ||
      version === '1.32.0' ||
      version === '1.33.0' ||
      version === '1.34.0' ||
      version === '1.35.0' ||
      version === '1.36.0' ||
      version === '1.37.0' ||
      version === '1.38.0' ||
      version === '1.39.0' ||
      version === '1.40.0'
    )
      commands.push({ action: 'turnPreview', mode: 'build', text: inspect.text }, inspect);
    if (version === '1.18.0') expect(() => tab.ordered(++n, inspect, target)).toThrow('VERSION');
    if (
      version === '1.17.0' ||
      version === '1.18.0' ||
      version === '1.19.0' ||
      version === '1.20.0' ||
      version === '1.21.0' ||
      version === '1.22.0' ||
      version === '1.23.0' ||
      version === '1.24.0' ||
      version === '1.25.0' ||
      version === '1.26.0' ||
      version === '1.27.0' ||
      version === '1.28.0' ||
      version === '1.29.0' ||
      version === '1.30.0' ||
      version === '1.31.0' ||
      version === '1.32.0' ||
      version === '1.33.0' ||
      version === '1.34.0' ||
      version === '1.35.0' ||
      version === '1.36.0' ||
      version === '1.37.0' ||
      version === '1.38.0' ||
      version === '1.39.0' ||
      version === '1.40.0'
    )
      commands.push(
        { action: 'modelConnections', session: randomUUID(), includePermission: true },
        {
          action: 'submit',
          key: randomUUID(),
          text: 'hello',
          mode: 'ask',
          session: randomUUID(),
          revision: 1,
          binding: { revision: 1, initialPermission: 'full' },
        },
        {
          action: 'setSessionPermission',
          key: randomUUID(),
          session: randomUUID(),
          mode: 'full',
          revision: 0,
          binding: { revision: 1 },
        },
        {
          action: 'decide',
          key: randomUUID(),
          approval: randomUUID(),
          revision: 1,
          digest: 'a'.repeat(64),
          decision: 'approve',
          automatic: 1,
        },
      );
    if (
      version === '1.17.0' ||
      version === '1.18.0' ||
      version === '1.19.0' ||
      version === '1.20.0' ||
      version === '1.21.0' ||
      version === '1.22.0' ||
      version === '1.23.0' ||
      version === '1.24.0' ||
      version === '1.25.0' ||
      version === '1.26.0' ||
      version === '1.27.0' ||
      version === '1.28.0' ||
      version === '1.29.0' ||
      version === '1.30.0' ||
      version === '1.31.0' ||
      version === '1.32.0' ||
      version === '1.33.0' ||
      version === '1.34.0' ||
      version === '1.35.0' ||
      version === '1.36.0' ||
      version === '1.37.0' ||
      version === '1.38.0' ||
      version === '1.39.0' ||
      version === '1.40.0' ||
      version === '1.13.0' ||
      version === '1.14.0' ||
      version === '1.15.0' ||
      version === '1.16.0'
    )
      commands.push(
        { action: 'personalProfile' },
        {
          action: 'setPersonalProfile',
          key: randomUUID(),
          revision: 0,
          nickname: 'OmniCode',
          avatar: 'blue',
          photo: '',
        },
      );
    if (version !== '1.11.0')
      commands.push(
        { action: 'buildDefaults' },
        { action: 'prepareBuild', key: randomUUID(), stamp: 'a'.repeat(64) },
      );
    if (
      version === '1.21.0' ||
      version === '1.22.0' ||
      version === '1.23.0' ||
      version === '1.24.0' ||
      version === '1.25.0' ||
      version === '1.26.0' ||
      version === '1.27.0' ||
      version === '1.28.0' ||
      version === '1.29.0' ||
      version === '1.30.0' ||
      version === '1.31.0' ||
      version === '1.32.0' ||
      version === '1.33.0' ||
      version === '1.34.0' ||
      version === '1.35.0' ||
      version === '1.36.0' ||
      version === '1.37.0' ||
      version === '1.38.0' ||
      version === '1.39.0' ||
      version === '1.40.0'
    ) {
      const save = { ...inspect, text: '更新首页', saveToProject: 1, binding: { revision: 1 } };
      const confirm = {
        action: 'decide',
        key: randomUUID(),
        approval: randomUUID(),
        revision: 1,
        digest: 'a'.repeat(64),
        decision: 'approve',
        saveToProject: true,
      } as const;
      commands.push(save, confirm);
      if (
        version === '1.27.0' ||
        version === '1.28.0' ||
        version === '1.29.0' ||
        version === '1.30.0' ||
        version === '1.31.0' ||
        version === '1.32.0' ||
        version === '1.33.0' ||
        version === '1.34.0' ||
        version === '1.35.0' ||
        version === '1.36.0' ||
        version === '1.37.0' ||
        version === '1.38.0' ||
        version === '1.39.0' ||
        version === '1.40.0'
      ) {
        commands.push(
          { action: 'budgetCenter' },
          {
            action: 'setBudgetPolicy',
            key: randomUUID(),
            revision: 0,
            workers: 5,
            subagents: 5,
            requests: 12,
            ask: true,
          },
          { ...save, family: 'super', budgetPrompt: true },
          {
            action: 'decideBudget',
            key: randomUUID(),
            session: save.session,
            run: randomUUID(),
            revision: 1,
            decision: 'approve',
          },
        );
        expect(() =>
          tab.ordered(++n, { ...save, budgetPrompt: true, family: 'direct', mode: 'work' }, target),
        ).toThrow('DENIED');
      }
      if (
        version === '1.25.0' ||
        version === '1.26.0' ||
        version === '1.27.0' ||
        version === '1.28.0' ||
        version === '1.29.0' ||
        version === '1.30.0' ||
        version === '1.31.0' ||
        version === '1.32.0' ||
        version === '1.33.0' ||
        version === '1.34.0' ||
        version === '1.35.0' ||
        version === '1.36.0' ||
        version === '1.37.0' ||
        version === '1.38.0' ||
        version === '1.39.0' ||
        version === '1.40.0'
      ) {
        const followUp = { mode: 'steer' as const, target: randomUUID() };
        if (
          version === '1.26.0' ||
          version === '1.27.0' ||
          version === '1.28.0' ||
          version === '1.29.0' ||
          version === '1.30.0' ||
          version === '1.31.0' ||
          version === '1.32.0' ||
          version === '1.33.0' ||
          version === '1.34.0' ||
          version === '1.35.0' ||
          version === '1.36.0' ||
          version === '1.37.0' ||
          version === '1.38.0' ||
          version === '1.39.0' ||
          version === '1.40.0'
        ) {
          const run = randomUUID(),
            over = randomUUID();
          commands.push(
            { ...save, family: 'super' },
            {
              action: 'moveMessage',
              key: randomUUID(),
              session: save.session,
              run,
              over,
              revision: 1,
              order: [
                { id: run, revision: 1 },
                { id: over, revision: 2 },
              ],
            },
          );
          for (const invalid of [
            { ...save, followUp },
            { ...save, family: 'direct' as const },
            { ...save, mode: 'work' as const, family: 'super' as const },
            { ...save, mode: 'work' as const, followUp: { ...followUp, mode: 'auto' as const } },
          ])
            expect(() => tab.ordered(++n, invalid, target)).toThrow('DENIED');
        }
        commands.push(
          { ...save, mode: 'work', followUp },
          {
            action: 'routeMessage',
            key: randomUUID(),
            run: randomUUID(),
            session: save.session,
            target: followUp.target,
            revision: 1,
            mode: 'steer',
          },
        );
        expect(() =>
          tab.ordered(
            ++n,
            { ...save, followUp, anchor: { index: 1, digest: 'a'.repeat(64), file: 'x', line: 1, end: 1 } },
            target,
          ),
        ).toThrow('DENIED');
      }
      for (const invalid of [
        { ...save, mode: 'ask' as const },
        { ...save, text: inspect.text },
        { ...confirm, automatic: 1 },
        { ...confirm, decision: 'reject' as const },
      ])
        expect(() => tab.ordered(++n, invalid, target)).toThrow('DENIED');
    }
    for (const body of commands) {
      expect(() => manual.send(body, target)).toThrow('DENIED');
      expect(() => tab.ordered(++n, body, { ...target, version: '1.10.0' })).toThrow();
      const result = tab.ordered(++n, body, target);
      expect(result).toMatchObject(
        body.action === 'chooseEngine' ? { directory: 'chooseEngine' } : { params: { body } },
      );
    }
  },
);
