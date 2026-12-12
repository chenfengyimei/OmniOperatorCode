import { randomBytes } from 'node:crypto';
import { expect, test } from 'vitest';
import { CredentialBroker } from '@omnioperator/sb-credentials';
import { openGateway, type GatewayOptions, type Event } from '@omnioperator/sb-network';
import { substitutionPort } from '@omnioperator/sb-providers';
import { connection, localService } from './https-fixture.js';
import { signal, unwrap } from './fixtures.js';

test('broker binds scope and version, discards reflected data, and revokes without replay', async () => {
  const first = randomBytes(24).toString('hex'),
    second = randomBytes(24).toString('hex');
  const received: boolean[] = [],
    events: Event[] = [];
  let reads = 0;
  const api = await localService((req, res) => {
    received.push(req.headers.authorization === 'Bearer ' + (received.length === 0 ? first : second));
    res.setHeader('X-echo', req.headers.authorization ?? '');
    res.end(req.headers.authorization);
  });
  try {
    const port = substitutionPort(
      {
        read: (id, v) => {
          reads++;
          return id === 'key' ? (v === 1 ? first : second) : undefined;
        },
      },
      { fixture: api.fixture },
    );
    const broker = new CredentialBroker(port, Date.now);
    const opts: GatewayOptions = {
      targets: [api.target],
      transport: api.transport,
      broker,
      now: Date.now,
      record: (e) => events.push(e),
    };
    const route = { ...api.route('data'), credential: 'key' };
    const until = Date.now() + 8000;
    const ref = { id: 'key', revision: 1, routeId: 'data', until };
    unwrap(broker.bind(ref, route, 'space', 'root'));
    const { a, p } = connection([route], until, [ref]);
    const channel = unwrap(openGateway(opts, a, p, signal));
    const response = unwrap(await channel.request('data'));
    expect(response).toEqual({ status: 200, body: '' });
    const other = connection([{ ...route, path: '/changed' }], until, [ref]);
    expect((await unwrap(openGateway(opts, other.a, other.p, signal)).request('data')).ok).toBe(false);
    expect((await unwrap(openGateway(opts, { ...a, spaceId: 'other' }, p, signal)).request('data')).ok).toBe(
      false,
    );
    const rotated = { ...ref, revision: 2 };
    unwrap(broker.bind(rotated, route, 'space', 'root'));
    expect((await channel.request('data')).ok).toBe(false);
    expect(broker.revoke('key', 1).ok).toBe(false);
    const next = connection([route], until, [rotated]);
    const valid = unwrap(openGateway(opts, next.a, next.p, signal));
    const reply = unwrap(await valid.request('data'));
    unwrap(broker.revoke('key', 2));
    expect((await valid.request('data')).ok).toBe(false);
    expect(broker.bind(rotated, route, 'space', 'root').ok).toBe(false);
    expect(received).toEqual([true, true]);
    expect(reads).toBe(2);
    const publicData = JSON.stringify([events, response, reply, a, p, broker]);
    for (const secret of [first, second]) expect(publicData.includes(secret)).toBe(false);
    channel.close();
    valid.close();
  } finally {
    await api.close();
  }
});

test('expired, revoked in flight and failing credential sources expose no value', async () => {
  let now = 100,
    resolve = () => {},
    calls = 0;
  const started = new Promise<void>((r) => {
    resolve = r;
  });
  const route = {
    id: 'route',
    host: 'fixture.test',
    port: 443,
    path: '/doc',
    method: 'GET' as const,
    credential: 'ref',
  };
  const ref = { id: 'ref', revision: 1, routeId: 'route', until: 200 };
  const { a, p } = connection([route], 300, [ref]);
  const errorValue = randomBytes(32).toString('hex');
  const broker = new CredentialBroker(
    {
      async transmit(_r, _t, _ip, abort) {
        calls++;
        if (calls === 1) throw Error(errorValue);
        resolve();
        await new Promise<void>((r) => abort.addEventListener('abort', () => r(), { once: true }));
        return 200;
      },
    },
    () => now,
  );
  unwrap(broker.bind(ref, route, 'space', 'root'));
  const read = () => broker.substitute(a, p, 'route', '127.0.0.1', new AbortController().signal);
  const failure = await read();
  expect(failure.ok).toBe(false);
  expect(JSON.stringify(failure).includes(errorValue)).toBe(false);
  now = 200;
  expect((await read()).ok).toBe(false);
  expect(calls).toBe(1);
  now = 190;
  expect((await read()).ok).toBe(false);
  expect(calls).toBe(1);
  now = 201;
  const fresh = { ...ref, revision: 2, until: 300 };
  unwrap(broker.bind(fresh, route, 'space', 'root'));
  const next = connection([route], 300, [fresh]);
  const pending = broker.substitute(next.a, next.p, 'route', '127.0.0.1', new AbortController().signal);
  await started;
  unwrap(broker.revoke('ref', 2));
  expect(await pending).toMatchObject({ error: { code: 'CANCELLED' } });
});
