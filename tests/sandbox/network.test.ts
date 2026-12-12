import { test, expect } from 'vitest';
import { openGateway, type Event, type GatewayOptions } from '@omnioperator/sb-network';
import { httpsTransport } from '@omnioperator/sb-providers';
import { signal, unwrap } from './fixtures.js';
import { connection, localService } from './https-fixture.js';

test('HTTPS GET and HEAD require exact routes, a trusted certificate and explicit test pins', async () => {
  const visits: string[] = [],
    events: Event[] = [];
  const other = await localService((_req, res) => {
    visits.push('forbidden');
    res.end();
  });
  const api = await localService((req, res) => {
    visits.push(req.method + ' ' + req.url);
    if (req.url === '/next') res.writeHead(307, { location: '/ok' });
    if (req.url === '/elsewhere')
      res.writeHead(302, { location: 'https://fixture.test:' + other.port + '/ok' });
    if (req.url === '/cycle') res.writeHead(301, { location: '/cycle' });
    if (req.url === '/long') {
      res.end('x'.repeat(16385));
      return;
    }
    res.end('allowed');
  });
  try {
    const { a, p } = connection(
      ['ok', 'next', 'elsewhere', 'cycle', 'long']
        .map((k) => api.route(k))
        .concat(api.route('head', '/ok', 'HEAD')),
    );
    const opts: GatewayOptions = {
      targets: [api.target],
      transport: api.transport,
      now: Date.now,
      record: (e) => events.push(e),
    };
    const channel = unwrap(openGateway(opts, a, p, signal));
    expect(unwrap(await channel.request('ok'))).toEqual({ status: 200, body: 'allowed' });
    expect(unwrap(await channel.request('head')).body).toBe('');
    expect(unwrap(await channel.request('next')).body).toBe('allowed');
    expect((await channel.request('elsewhere')).ok).toBe(false);
    expect((await channel.request('cycle')).ok).toBe(false);
    expect((await channel.request('unknown')).ok).toBe(false);
    expect((await channel.request('long')).ok).toBe(false);
    expect(visits).toEqual([
      'GET /ok',
      'HEAD /ok',
      'GET /next',
      'GET /ok',
      'GET /elsewhere',
      'GET /cycle',
      'GET /long',
    ]);
    expect(events.some((e) => e.outcome === 'DENIED')).toBe(true);
    expect(JSON.stringify(events)).not.toContain('unknown');
    channel.close();
    expect((await channel.request('ok')).ok).toBe(false);
    const wrong = httpsTransport({ fixture: other.fixture });
    const invalid = unwrap(openGateway({ ...opts, transport: wrong }, a, p, signal));
    expect((await invalid.request('ok')).ok).toBe(false);
    expect(visits.length).toBe(7);
    invalid.close();
  } finally {
    await api.close();
    await other.close();
  }
});

test('resolution changes, expiry, denied targets, cancellation and failed audit cause zero further sends', async () => {
  const events: Event[] = [];
  let t = 1,
    resolutions = 0,
    sends = 0;
  const { a, p } = connection(
    ['next', 'ok'].map((id) => ({ host: 'api.example', id, method: 'GET', port: 443, path: '/' + id })),
    100,
  );
  const opts: GatewayOptions = {
    targets: [{ host: 'api.example', addresses: ['1.1.1.1'] }],
    now: () => t,
    record: (e) => events.push(e),
    transport: {
      async resolve() {
        return ++resolutions === 1 ? ['1.1.1.1'] : ['1.1.1.1', '127.0.0.1'];
      },
      async send() {
        sends++;
        return { status: 307, redirect: '/ok', body: '' };
      },
    },
  };
  const ch = unwrap(openGateway(opts, a, p, signal));
  expect((await ch.request('next')).ok).toBe(false);
  expect(resolutions).toBe(2);
  expect(sends).toBe(1);
  for (const ip of ['127.0.0.1', '192.168.1.1', '169.254.1.1', '::1', '10.1.1.1', '224.0.0.1', '0.0.0.0']) {
    const blocked = unwrap(
      openGateway(
        {
          ...opts,
          targets: [{ host: 'api.example', addresses: [ip] }],
          transport: {
            ...opts.transport,
            async resolve() {
              return [ip];
            },
          },
        },
        a,
        p,
        signal,
      ),
    );
    expect((await blocked.request('ok')).ok).toBe(false);
    blocked.close();
  }
  resolutions = 0;
  const noAudit = unwrap(
    openGateway(
      {
        ...opts,
        record: () => {
          throw Error('closed');
        },
      },
      a,
      p,
      signal,
    ),
  );
  expect((await noAudit.request('ok')).ok).toBe(false);
  t = 100;
  expect((await ch.request('ok')).ok).toBe(false);
  expect(openGateway(opts, a, p, signal).ok).toBe(false);
  expect(sends).toBe(1);
  expect(events.at(-1)?.outcome).toBe('TIMEOUT');
});

test('revocation interrupts a live TLS request and closes the execution channel', async () => {
  let accept = () => {},
    closed = () => {},
    revoke = () => {};
  const received = new Promise<void>((r) => {
      accept = r;
    }),
    terminated = new Promise<void>((r) => {
      closed = r;
    });
  const api = await localService((_req, res) => {
    res.once('close', closed);
    accept();
  });
  try {
    const { a, p } = connection([api.route('slow')]);
    const channel = unwrap(
      openGateway({ targets: [api.target], now: Date.now, record() {}, transport: api.transport }, a, p, {
        aborted: false,
        onCancel(listener) {
          revoke = listener;
          return () => {};
        },
      }),
    );
    const pending = channel.request('slow');
    await received;
    expect(await channel.request('slow')).toMatchObject({ error: { code: 'BUSY' } });
    revoke();
    expect(await pending).toMatchObject({ error: { code: 'CANCELLED' } });
    await terminated;
    expect((await channel.request('slow')).ok).toBe(false);
  } finally {
    await api.close();
  }
});
