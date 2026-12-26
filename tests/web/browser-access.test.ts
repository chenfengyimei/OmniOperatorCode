import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import type { Envelope, WebCommand } from '@omnioperator/wb-contracts';
import { pairing } from '@omnioperator/web-gateway';
import { expect, test } from 'vitest';

const build = '9'.repeat(64);
const origin = 'http://127.0.0.1:49521';
const project = { id: randomUUID(), trust: 1, name: 'temporary' };
const scope = { project: project.id, trust: project.trust };
function identity() {
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return {
    connection: randomUUID(),
    publicKey: keys.publicKey.export({ type: 'spki', format: 'der' }).subarray(-65).toString('hex'),
    sign: (data: Buffer) =>
      sign('sha256', data, { key: keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('hex'),
  };
}
function fixture() {
  let time = 100;
  const host = pairing(build, () => time);
  const browser = identity(),
    first = identity();
  function packet(
    page: ReturnType<typeof identity>,
    body: WebCommand,
    entry: Parameters<typeof host.accept>[4] = {},
    signer = page,
    extra: Partial<Envelope> = {},
  ) {
    const envelope: Envelope = {
      version: '1.11.0',
      connection: page.connection,
      request: randomUUID(),
      instance: host.instance,
      build,
      activity: false,
      body,
      ...extra,
    };
    const raw = Buffer.from(JSON.stringify(envelope));
    const lines = [origin, 'POST', '/workbench/v1'];
    if (entry.sequence) lines.push('sequence ' + entry.sequence);
    if (entry.browser) lines.push('browser ' + entry.browser);
    if (entry.challenge) lines.push('challenge ' + entry.challenge);
    if (entry.navigation) lines.push('navigation ' + entry.navigation);
    if (entry.leave) lines.push('leave');
    const signature = entry.launch
      ? undefined
      : signer.sign(Buffer.concat([Buffer.from(lines.join('\n') + '\n'), raw]));
    return () => host.accept(envelope, origin, signature, raw, entry);
  }
  const introduce = (page: ReturnType<typeof identity>, challenge = host.challenge(), signer = browser) =>
    packet(
      page,
      { action: 'pair', publicKey: page.publicKey },
      { browser: browser.publicKey, challenge },
      signer,
    );
  function launch() {
    const once = host.prepareLaunch(project, () => {});
    packet(first, { action: 'pair', publicKey: first.publicKey }, { launch: host.redeem(once.token) })();
    return packet(first, { action: 'claim' }, { sequence: '1', browser: browser.publicKey })();
  }
  return {
    host,
    first,
    browser,
    packet,
    launch,
    introduce,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

test('new pages need a fresh signed challenge and a new page key, claim and project binding', () => {
  const { host, first, browser, packet, launch, introduce, advance } = fixture();
  const tab = identity();
  expect(() => introduce(tab)()).toThrow('LOCKED');
  launch();
  packet(first, { action: 'open' }, { sequence: '2' }, first, scope)().finish?.({ generation: 7 });
  const expired = introduce(tab);
  advance(30000);
  expect(expired).toThrow('LOCKED');
  const challenge = host.challenge();
  expect(introduce(tab, challenge, first)).toThrow('DENIED');
  expect(introduce(browser, challenge)).toThrow('DENIED');
  const join = introduce(tab, challenge);
  expect(join()).toMatchObject({ direct: true, sequenced: true });
  expect(join).toThrow('LOCKED');
  const pending = packet(tab, { action: 'claim' }, { sequence: '1' })();
  expect(host.list().find((p) => p.id === tab.connection)?.claimed).toBe(false);
  expect(packet(tab, { action: 'projects' }, { sequence: '2' })).toThrow();
  if (!('validate' in pending) || !pending.validate) throw Error('missing verification');
  expect(pending.recheck).toEqual([project]);
  pending.validate();
  expect(pending.validate).toThrow('LOCKED');
  expect(packet(tab, { action: 'projects' }, { sequence: '2' }, browser)).toThrow('DENIED');
  expect(packet(tab, { action: 'usage' }, { sequence: '2' }, tab, { ...scope, generation: 7 })).toThrow(
    'CONFLICT',
  );
  expect(
    packet(tab, { action: 'open' }, { sequence: '3' }, tab, { ...scope, project: randomUUID() }),
  ).toThrow('DENIED');
  const opened = packet(tab, { action: 'open' }, { sequence: '4' }, tab, scope)();
  expect(() => opened.finish?.({ generation: 8 })).toThrow('LOCKED');
  expect(introduce(identity())).toThrow('LOCKED');
});

test('a same-browser reconnect retires only the page that lost its signed pagehide release', () => {
  const f = fixture();
  f.launch();
  const navigation = randomUUID();
  // Record the navigation key on the old page's sequenced stream.
  f.packet(f.first, { action: 'projects' }, { sequence: '2', navigation }, f.first, {
    version: '1.36.0',
  })();
  const challenge = f.host.challenge();
  const replacement = identity();
  const paired = f.packet(
    replacement,
    { action: 'pair', publicKey: replacement.publicKey },
    { browser: f.browser.publicKey, challenge, navigation },
    f.browser,
    { version: '1.36.0' },
  )();
  expect(paired).toMatchObject({ direct: true, sequenced: true });
  expect(f.host.list()).toHaveLength(1);
  // The browser registration remains available for the new page to claim.
  const pending = f.packet(replacement, { action: 'claim' }, { sequence: '1' })();
  if (!('validate' in pending) || !pending.validate) throw Error('missing verification');
  pending.validate();
  expect(pending).toMatchObject({ response: { mode: 'work', waiting: false } });
  expect(f.host.list().filter((p) => p.claimed)).toEqual([
    expect.objectContaining({ id: replacement.connection, claimed: true }),
  ]);
});

test.each(['leave', 'lock', 'revoke', 'forget', 'rollback', 'stop'])('browser access after %s', (action) => {
  const { host, first, packet, launch, introduce, advance } = fixture();
  launch();
  const tab = identity();
  introduce(tab)();
  const pending = packet(tab, { action: 'claim' }, { sequence: '1' })();
  if (!('validate' in pending) || !pending.validate) throw Error('missing verification');
  const another = introduce(identity());
  if (action === 'leave') {
    packet(first, { action: 'lock' }, { leave: '1' })();
    expect(another()).toMatchObject({ direct: true });
    pending.validate();
    expect(
      host
        .list()
        .filter((p) => p.claimed)
        .map((p) => p.id),
    ).toEqual([tab.connection]);
    return;
  }
  if (action === 'lock') packet(first, { action: 'lock' })();
  if (action === 'revoke') host.revoke(first.connection);
  if (action === 'forget') host.forget(project.id);
  if (action === 'rollback') advance(-1);
  if (action === 'stop') host.revoke();
  expect(pending.validate).toThrow('LOCKED');
  expect(another).toThrow('LOCKED');
  expect(introduce(identity())).toThrow('LOCKED');
});

test('manual mode has no browser enrolment or reconnect challenge', () => {
  const host = pairing(build, Date.now, () => {});
  expect(host.challenge).toThrow('DENIED');
  const f = fixture();
  const nonce = f.host.challenge();
  expect(f.host.consume(nonce)).toBe(nonce.slice(0, 8).toUpperCase());
  expect(() => f.host.consume(nonce)).toThrow('LOCKED');
  expect(
    f.packet(f.first, { action: 'pair', publicKey: f.first.publicKey }, { browser: f.browser.publicKey }),
  ).toThrow('DENIED');
});
