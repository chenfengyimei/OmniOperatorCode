import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import {
  branchPage,
  clearPreview,
  descriptions,
  type Envelope,
  envelope,
  modelScope,
  personalProfile,
  readiness,
  reply,
  threadPage,
  toolTrace,
  type WebCommand,
  workbenchRequest,
} from '@omnioperator/wb-contracts';
import { decode, pairing } from '@omnioperator/web-gateway';
import { expect, test } from 'vitest';

const build = 'a'.repeat(64),
  origin = 'http://127.0.0.1:53211';
type Shape = {
  type?: string;
  const?: string;
  pattern?: string;
  minimum?: number;
  minLength?: number;
  enum?: string[];
  items?: Shape;
  properties?: Record<string, Shape>;
};
function example(s: Shape): unknown {
  if (s.const) return s.const;
  if (s.enum) return s.enum[0];
  if (s.type === 'object')
    return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, example(v)]));
  if (s.type === 'array' && s.items) return [example(s.items)];
  if (s.type === 'boolean') return true;
  if (s.type === 'integer') return s.minimum ?? 0;
  if (s.pattern?.startsWith('^04')) return '04' + '0'.repeat(128);
  if (s.pattern?.includes('{8,512}')) return 'test-only';
  if (s.pattern?.includes('{64}')) return build;
  if (s.pattern?.includes('{12}')) return randomUUID();
  if (s.pattern?.includes('{1,6}')) return '1.0.0';
  return 'x'.repeat(s.minLength ?? 1);
}
function command(body: unknown) {
  return {
    version: '1.0.0',
    build,
    instance: randomUUID(),
    connection: randomUUID(),
    request: randomUUID(),
    activity: false,
    body,
  };
}
test.each(descriptions())(
  '$protocol $action is closed, versioned and scoped',
  ({ schema, write, action }) => {
    const body = example(schema as Shape) as WebCommand;
    const e = { ...command(body), version: '1.14.0' };
    const v113 = { ...e, version: '1.13.0' };
    expect(envelope(v113)).toEqual(v113);
    if (body.action === 'submit' || body.action === 'feedback' || body.action === 'setPreferences') {
      const direct = { ...body, mode: 'work' };
      expect(envelope({ ...e, body: direct }).body).toEqual(direct);
      expect(() => envelope({ ...v113, body: direct })).toThrow('INVALID');
      expect(() => envelope({ ...e, body: { ...direct, mode: 'shell' } })).toThrow('INVALID');
    }
    const setup = [
      'buildOptions',
      'personalProfile',
      'setPersonalProfile',
      'prepareBuild',
      'buildDefaults',
      'configureBuild',
      'chooseEngine',
      'preferences',
      'setPreferences',
      'setBudget',
    ].includes(action);
    const personal = action === 'personalProfile' || action === 'setPersonalProfile';
    const v112 = { ...e, version: '1.12.0' };
    if (personal) expect(() => envelope(v112)).toThrow('INVALID');
    else expect(envelope(v112)).toEqual(v112);
    const v111 = { ...e, version: '1.11.0' };
    if (personal || action === 'prepareBuild' || action === 'buildDefaults')
      expect(() => envelope(v111)).toThrow('INVALID');
    else expect(envelope(v111)).toEqual(v111);
    const v110 = { ...e, version: '1.10.0' };
    if (setup) expect(() => envelope(v110)).toThrow('INVALID');
    else expect(envelope(v110)).toEqual(v110);
    const v19 = { ...e, version: '1.9.0' };
    if (setup || action === 'turnPoint') expect(() => envelope(v19)).toThrow('INVALID');
    else expect(envelope(v19)).toEqual(v19);
    const modern =
      setup ||
      [
        'turnPoint',
        'modelConnections',
        'modelCatalogue',
        'modelDiscover',
        'modelConfigure',
        'modelDefault',
      ].includes(action);
    const legacyBody = { ...body };
    if ('binding' in legacyBody) delete legacyBody.binding;
    const v18 = { ...e, version: '1.8.0' };
    if (modern || 'binding' in body) expect(() => envelope(v18)).toThrow('INVALID');
    const previous = { ...v18, body: legacyBody };
    if (!modern) expect(envelope(previous)).toEqual(previous);
    const board = modern || ['overview', 'activity', 'execution', 'tasks'].includes(action);
    const v17 = { ...previous, version: '1.7.0' };
    if (board) expect(() => envelope(v17)).toThrow('INVALID');
    else expect(envelope(v17)).toEqual(v17);
    const native = action === 'chooseEngine' || action === 'addLocalProject' || action === 'showDirectory';
    const v16 = { ...previous, version: '1.6.0' };
    if (native || board) expect(() => envelope(v16)).toThrow('INVALID');
    else expect(envelope(v16)).toEqual(v16);
    const guarded = board || native || action === 'clearPreview' || action === 'clearSession';
    const v15 = { ...previous, version: '1.5.0' };
    if (guarded) expect(() => envelope(v15)).toThrow('INVALID');
    else expect(envelope(v15)).toEqual(v15);
    const v14 = { ...previous, version: '1.4.0' };
    const observation = guarded || action === 'readiness' || action === 'toolTrace';
    if (observation) expect(() => envelope(v14)).toThrow('INVALID');
    else expect(envelope(v14)).toEqual(v14);
    const v13 = { ...previous, version: '1.3.0' };
    const latestOnly = observation || action === 'branchHistory';
    if (latestOnly) expect(() => envelope(v13)).toThrow('INVALID');
    else expect(envelope(v13)).toEqual(v13);
    const v12 = { ...previous, version: '1.2.0' };
    if (latestOnly || action === 'chooseProject') expect(() => envelope(v12)).toThrow('INVALID');
    else expect(envelope(v12)).toEqual(v12);
    const prior = { ...previous, version: '1.1.0' };
    if (latestOnly || action === 'modelScope' || action === 'chooseProject')
      expect(() => envelope(prior)).toThrow('INVALID');
    else expect(envelope(prior)).toEqual(prior);
    const legacy = command(legacyBody);
    if (
      latestOnly ||
      action === 'find' ||
      action === 'feedback' ||
      action === 'modelScope' ||
      action === 'chooseProject'
    )
      expect(() => envelope(legacy)).toThrow();
    else expect(envelope(legacy)).toEqual(legacy);
    expect(envelope(e)).toEqual(e);
    expect('key' in body).toBe(write);
    for (const invalid of [
      { ...e, version: '2' },
      { ...e, signature: build },
      { ...e, body: { ...body, root: '/tmp' } },
      { ...e, body: { ...body, action: 'daemon.stop' } },
    ])
      expect(() => envelope(invalid)).toThrow('INVALID');
    const local = {
      jsonrpc: '2.0',
      id: randomUUID(),
      method: 'workbench.v1',
      params: { generation: 1, trust: 1, project: 'p', body },
    };
    if (native || ['pair', 'hello', 'lock', 'claim', 'projects', 'chooseProject'].includes(action))
      expect(() => workbenchRequest(local)).toThrow();
    else expect(workbenchRequest(local)).toEqual(local);
  },
);
test('WB04 profile accepts only a fixed raster thumbnail or an empty photo', () => {
  const profile = { revision: 0, nickname: 'OmniCode', avatar: 'violet', photo: 'x'.repeat(49152) };
  const save = (value: object) =>
    envelope({
      ...command({ action: 'setPersonalProfile', key: randomUUID(), ...value }),
      version: '1.13.0',
    });
  expect(personalProfile(profile)).toEqual(profile);
  expect(save(profile).body).toMatchObject(profile);
  for (const fields of [
    { photo: 'https://example.test/avatar.png' },
    { photo: 'data:image/png;base64,aaaa' },
    { photo: profile.photo.slice(1) },
    { photo: profile.photo + 'x' },
    { photo: profile.photo.slice(1) + '=' },
    { file: 'original.jpg' },
    { nickname: 'x'.repeat(33) },
    { nickname: 'a\nb' },
  ]) {
    const invalid = { ...profile, ...fields };
    expect(() => personalProfile(invalid)).toThrow('INVALID');
    expect(() => save(invalid)).toThrow('INVALID');
  }
});

test('WB08 guarded clear is a new write with closed fields and no legacy fallback', () => {
  const version = '1.6.0';
  const base = { session: 'sample', revision: 1, watermark: 2 };
  const body = { action: 'clearSession', ...base, digest: build, key: randomUUID() };
  const wrap = (body: unknown) => ({ ...command(body), version });
  expect(envelope(wrap(body)).body).toEqual(body);
  for (const invalid of [
    { digest: undefined },
    { digest: 'short' },
    { watermark: -1 },
    { key: undefined },
    { text: 'private' },
  ])
    expect(() => envelope(wrap({ ...body, ...invalid }))).toThrow('INVALID');
  const preview = { action: 'clearPreview', ...base };
  expect(envelope(wrap(preview)).body).toEqual(preview);
  expect(() => envelope(wrap({ ...preview, key: body.key }))).toThrow('INVALID');
  const view = {
    ...base,
    project: 'scope',
    trust: 1,
    draftRevision: 2,
    hasDraft: true,
    intervention: false,
    digest: build,
  };
  expect(clearPreview(view)).toEqual(view);
  for (const invalid of [
    { text: 'private' },
    { digest: undefined },
    { draftRevision: -1 },
    { trust: 0 },
    { intervention: 0 },
  ])
    expect(() => clearPreview({ ...view, ...invalid })).toThrow('INVALID');
});
test('ambiguous JSON and arbitrary error details never enter the protocol', () => {
  const e = command({ action: 'claim' });
  expect(() => decode(Buffer.from(JSON.stringify(e).replace('{', '{"version":"1.0.0",')))).toThrow();
  expect(() => decode(Buffer.from([0xff]))).toThrow();
  expect(() =>
    reply({ ok: false, request: e.request, error: 'DENIED', accepted: 'no', stack: 'private-path' }),
  ).toThrow();
  expect(() =>
    envelope(
      command({
        action: 'submit',
        session: 'p',
        revision: 1,
        key: randomUUID(),
        mode: 'ask',
        text: 'x'.repeat(8001),
      }),
    ),
  ).toThrow();
});

function device() {
  let time = 100,
    code = '';
  const host = pairing(
    build,
    () => time,
    (c) => {
      code = c;
    },
  );
  const connection = randomUUID();
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const data = publicKey.export({ type: 'spki', format: 'der' }).subarray(-65).toString('hex');
  function packet(body: WebCommand, values: Partial<Envelope> = {}, signer = privateKey) {
    const e = envelope({ ...command(body), instance: host.instance, connection, ...values });
    const raw = Buffer.from(JSON.stringify(e));
    const signature = sign('sha256', Buffer.concat([Buffer.from(origin + '\nPOST\n/workbench/v1\n'), raw]), {
      key: signer,
      dsaEncoding: 'ieee-p1363',
    }).toString('hex');
    return (address = origin) => host.accept(e, address, body.action === 'pair' ? undefined : signature, raw);
  }
  packet({ action: 'pair', publicKey: data })();
  const scope = { project: 'project', trust: 1 };
  const bind = () => {
    host.allow(code, 'read', [{ id: 'project', name: 'example', trust: 1 }]);
    packet({ action: 'claim' })();
    const open = packet({ action: 'open' }, scope)();
    if (!('finish' in open)) throw Error();
    open.finish({ generation: 5 });
  };
  return {
    host,
    connection,
    code,
    packet,
    scope,
    bind,
    advance: (ms: number) => {
      time += ms;
    },
  };
}
test('signed requests bind origin, version, project, host generation, nonce and mode', () => {
  const { packet, scope, bind, host, connection } = device();
  expect(() => packet({ action: 'open' }, scope)()).toThrow('LOCKED');
  bind();
  const request = packet({ action: 'usage' }, { ...scope, generation: 5 });
  expect(() => request(origin + '1')).toThrow('DENIED');
  const pending = request();
  expect(() => request()).toThrow('DENIED');
  expect(() => packet({ action: 'scan', key: randomUUID() }, { ...scope, generation: 5 })()).toThrow(
    'DENIED',
  );
  expect(() => packet({ action: 'usage' }, { ...scope, generation: 6 })()).toThrow('CONFLICT');
  expect(() => packet({ action: 'usage' }, { ...scope, project: 'other', generation: 5 })()).toThrow(
    'DENIED',
  );
  expect(() => packet({ action: 'usage' }, { ...scope, trust: 2, generation: 5 })()).toThrow('DENIED');
  expect(() => packet({ action: 'projects' }, { build: 'b'.repeat(64) })()).toThrow('VERSION');
  host.revoke(connection);
  if (!('finish' in pending)) throw Error();
  const finish = pending.finish;
  if (!finish) throw Error();
  expect(() => finish({})).toThrow('LOCKED');
});
test('WF08 a different page cannot claim an approved connection, even with its code and id', () => {
  const { host, packet, code, connection } = device();
  const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const next = randomUUID();
  const publicKey = other.publicKey.export({ type: 'spki', format: 'der' }).subarray(-65).toString('hex');
  packet({ action: 'pair', publicKey }, { connection: next })();
  host.allow(code, 'work', [{ id: 'project', name: 'synthetic', trust: 1 }]);
  expect(() => packet({ action: 'claim' }, { connection }, other.privateKey)()).toThrow('DENIED');
  expect(packet({ action: 'claim' }, { connection: next }, other.privateKey)()).toEqual({
    response: { waiting: true },
  });
  expect(() => packet({ action: 'projects' }, { connection: next }, other.privateKey)()).toThrow('LOCKED');
  expect(packet({ action: 'claim' })()).toMatchObject({ response: { waiting: false, mode: 'work' } });
  expect(() => packet({ action: 'claim' })()).toThrow('DENIED');
  expect(
    host
      .list()
      .filter((r) => r.claimed)
      .map((r) => r.id),
  ).toEqual([connection]);
});

test('pairing expires, background traffic cannot renew, activity has an absolute limit', () => {
  const a = device();
  a.advance(90000);
  expect(a.bind).toThrow();
  const b = device();
  b.bind();
  b.advance(1799999);
  b.packet({ action: 'projects' })();
  b.advance(1);
  expect(() => b.packet({ action: 'projects' })()).toThrow('LOCKED');
  const c = device();
  c.bind();
  for (let k = 1; k < 32; k++) {
    c.advance(900000);
    c.packet({ action: 'projects' }, { activity: true })();
  }
  c.advance(900000);
  expect(() => c.packet({ action: 'projects' })()).toThrow('LOCKED');
});

test('a clock rollback invalidates existing page approvals', () => {
  const a = device();
  a.bind();
  a.advance(5000);
  a.packet({ action: 'projects' })();
  a.advance(-1000);
  expect(() => a.packet({ action: 'projects' })()).toThrow('LOCKED');
});

test('WB11 limits the response to origins and known metering fields', () => {
  const valid = {
    model: {
      model: 'local',
      provider: 'local',
      origin: 'http://127.0.0.1:1234',
      revision: 1,
      tokens: 50000,
      cost: 4000,
      rate: 1,
    },
    usage: { requests: 1, tokens: 0, reserved: 0, unknown: 2048, cost: 12 },
    approval: null,
  };
  expect(modelScope(valid)).toEqual(valid);
  for (const value of [
    { ...valid, model: { ...valid.model, origin: 'http://127.0.0.1:1234/private' } },
    { ...valid, model: { ...valid.model, origin: 'https://example.org' } },
    { ...valid, model: { ...valid.model, credentials: 'no' } },
    { ...valid, usage: { ...valid.usage, unknown: -1 } },
    { ...valid, usage: { ...valid.usage, project: 'id' } },
    { ...valid, approval: { id: 'a', prompt: 'hidden' } },
  ])
    expect(() => modelScope(value)).toThrow('INVALID');
});

test('a signed lock can abandon an unclaimed challenge, including the gap after terminal approval', () => {
  const a = device();
  expect(() => a.packet({ action: 'lock' })()).toThrow('LOCKED');
  const abandon = a.packet({ action: 'lock' }, { version: '1.2.0' });
  expect(() => abandon(origin + '2')).toThrow('DENIED');
  expect(a.host.list()).toHaveLength(1);
  expect(abandon()).toMatchObject({ response: { locked: true } });
  expect(a.host.list()).toHaveLength(0);
  expect(a.bind).toThrow();
  expect(() => abandon()).toThrow('LOCKED');
  const b = device();
  const first = b.host.list()[0];
  if (!first) throw Error();
  b.host.allow(first.code, 'read', [{ id: 'project', name: 'example', trust: 1 }]);
  b.packet({ action: 'lock' }, { version: '1.2.0' })();
  expect(() => b.packet({ action: 'claim' })()).toThrow('LOCKED');
  expect(b.host.list()).toHaveLength(0);
});

test('page unload fences late replies and repeated release, leaving no active grant', () => {
  const d = device();
  d.bind();
  const pending = d.packet({ action: 'usage' }, { ...d.scope, generation: 5 })();
  if (!('finish' in pending) || !pending.finish) throw Error();
  const finish = pending.finish;
  const leave = d.packet({ action: 'lock' });
  leave();
  expect(d.host.list()).toHaveLength(0);
  expect(() => finish({})).toThrow('LOCKED');
  expect(() => leave()).toThrow('LOCKED');
});

test('a directory hint needs a signed open page, has no IPC route and grants no additional project', () => {
  const a = device();
  const version = '1.3.0' as const;
  const body = { action: 'chooseProject' } as const;
  const context = { ...a.scope, generation: 5, version };
  expect(() => a.packet(body, context)()).toThrow('LOCKED');
  a.bind();
  expect(() => a.packet(body, { ...context, generation: 4 })()).toThrow('CONFLICT');
  expect(() => a.packet(body, { ...context, project: 'other' })()).toThrow('DENIED');
  const request = a.packet(body, context);
  const result = request();
  expect(result).toMatchObject({ selection: true });
  expect(result).not.toHaveProperty('params');
  expect(request).toThrow('DENIED');
  expect(a.packet({ action: 'projects' }, { version })()).toMatchObject({
    response: { projects: [{ id: 'project' }] },
  });
  a.host.forget('other');
  expect(a.host.list()).toHaveLength(1);
  a.host.forget('project');
  expect(() => a.packet(body, context)()).toThrow('LOCKED');
});

test('WB08 history projections reject hidden metadata and allow identical exchanges', () => {
  const exchange = { input: 'same', answer: 'same' };
  const page = { cursor: 5, total: 2, next: null, items: [exchange, exchange] };
  expect(branchPage(page)).toEqual(page);
  expect(() => branchPage({ ...page, items: [{ ...exchange, root: 'local' }] })).toThrow('INVALID');
  expect(() => branchPage({ ...page, total: 13 })).toThrow('INVALID');
  const head = {
    current: { id: 'a', project: 'p', state: 'open', title: 'A', created: 1, revision: 1 },
    total: 0,
    next: null,
    cursor: 5,
    items: [],
    branch: [exchange],
  };
  expect(threadPage(head)).toEqual(head);
  expect(() => threadPage({ ...head, current: { ...head.current, token: 'no' } })).toThrow('INVALID');
  expect(() => threadPage({ ...head, branch: [{ ...exchange, grant: 'no' }] })).toThrow('INVALID');
});

test('WB19 accepts only bounded declarations and correlated receipt markers', () => {
  const scope = { skill: true, mcp: 'stdio', language: true };
  const declaration = {
    ...scope,
    state: 'declared',
    expires: 44000,
    suite: 'fixed',
    model: 'matched',
    files: 2,
    writable: 1,
  };
  expect(readiness(declaration)).toEqual(declaration);
  for (const bad of [
    { ...declaration, writable: 3 },
    { ...declaration, state: 'expired' },
    { ...declaration, port: 4000 },
    { state: 'invalid', skill: true },
  ])
    expect(() => readiness(bad)).toThrow('INVALID');
  const trace = {
    run: randomUUID(),
    approval: 'approved',
    scope,
    operations: [{ ordinal: 1, result: true, stop: true }],
    terminal: { service: 'stopped', verified: true, expires: 44000, generation: 1, output: 'digest-only' },
  };
  expect(toolTrace(trace)).toEqual(trace);
  for (const patch of [
    { approval: 'pending' },
    { approval: 'unavailable' },
    { scope: null },
    { operations: [] },
    { operations: [{ ordinal: 2, result: true, stop: true }] },
    { operations: [{ ordinal: 1, result: true, stop: false }] },
    { terminal: { ...trace.terminal, verified: false } },
    { terminal: { ...trace.terminal, output: 'stdout' } },
    { scope: { ...scope, url: 'https://invalid' } },
  ])
    expect(() => toolTrace({ ...trace, ...patch })).toThrow('INVALID');
});
