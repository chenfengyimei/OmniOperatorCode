import { createDecipheriv, createHash, createPrivateKey, sign, timingSafeEqual, verify } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { get } from 'node:https';
import { isIP } from 'node:net';
import { snapshotWebhookDelivery, type WebhookDelivery } from '@omnioperator/pd-contracts/webhook-v1';
import { fault, requireThat } from '@omnioperator/product-core';
import type { ExternalPort } from '@omnioperator/product-host';
import {
  createGiteeWebhookAdapter,
  createGitHubWebhookAdapter,
  createHmacJsonAdapter,
  readBody,
} from './webhook.js';

type Route = ReturnType<Parameters<ExternalPort['listen']>[1]>;
function field(headers: IncomingHttpHeaders, key: string) {
  const value = headers[key];
  requireThat(typeof value === 'string' && value && !value.includes(','), 'DENIED');
  return value;
}
function checkedJson(bytes: Buffer) {
  const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  requireThat(data && typeof data === 'object' && !Array.isArray(data), 'INVALID');
  return data as Record<string, unknown>;
}
function fresh(value: string) {
  requireThat(/^\d{10}$/.test(value) && Math.abs(Date.now() - Number(value) * 1000) < 300000, 'DENIED');
}
function accept(route: Route, event: unknown, id: unknown) {
  requireThat(typeof id === 'string' && id, 'INVALID');
  route.accept(
    snapshotWebhookDelivery({
      kind: route.kind,
      source: route.source,
      deliveryId: id,
      event,
      receivedAt: Date.now(),
    }),
  );
}
function lark(route: Route, headers: IncomingHttpHeaders, body: Buffer) {
  const time = field(headers, 'x-lark-request-timestamp');
  fresh(time);
  const nonce = field(headers, 'x-lark-request-nonce');
  const expected = createHash('sha256')
    .update(time + nonce + route.secret)
    .update(body)
    .digest('hex');
  const signature = field(headers, 'x-lark-signature');
  requireThat(
    /^[a-f0-9]{64}$/.test(signature) && timingSafeEqual(Buffer.from(expected), Buffer.from(signature)),
    'DENIED',
  );
  let row = checkedJson(body);
  if (typeof row['encrypt'] === 'string') {
    const bytes = Buffer.from(row['encrypt'], 'base64');
    const cipher = createDecipheriv(
      'aes-256-cbc',
      createHash('sha256').update(route.secret).digest(),
      bytes.subarray(0, 16),
    );
    row = checkedJson(Buffer.concat([cipher.update(bytes.subarray(16)), cipher.final()]));
  }
  if (row['type'] === 'url_verification' && typeof row['challenge'] === 'string')
    return { challenge: row['challenge'] };
  const h = row['header'] as Record<string, unknown> | undefined;
  const event = row['event'] as { message?: { content?: string } } | undefined;
  const content = event?.message?.content;
  requireThat(h?.['event_type'] === 'im.message.receive_v1' && typeof content === 'string', 'INVALID');
  const text = checkedJson(Buffer.from(content))['text'];
  requireThat(typeof text === 'string', 'INVALID');
  accept(route, { text }, h['event_id']);
  return { code: 0 };
}
function qq(route: Route, headers: IncomingHttpHeaders, body: Buffer) {
  const seed = Buffer.from(route.secret.repeat(2).slice(0, 32), 'utf8');
  const key = createPrivateKey({
    format: 'der',
    type: 'pkcs8',
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
  });
  const ts = field(headers, 'x-signature-timestamp');
  fresh(ts);
  const signature = field(headers, 'x-signature-ed25519');
  requireThat(
    /^[0-9a-f]{128}$/i.test(signature) &&
      verify(null, Buffer.concat([Buffer.from(ts), body]), key, Buffer.from(signature, 'hex')),
    'DENIED',
  );
  const row = checkedJson(body);
  if (row['op'] === 1) {
    const sequence = row['d'];
    requireThat(typeof sequence === 'number' && Number.isSafeInteger(sequence) && sequence >= 0, 'INVALID');
    return { op: 11, d: sequence };
  }
  const data = row['d'] as Record<string, unknown> | undefined;
  if (row['op'] === 13) {
    const token = data?.['plain_token'],
      ts = data?.['event_ts'];
    requireThat(
      typeof ts === 'string' && typeof token === 'string' && /^[a-zA-Z0-9_-]{1,256}$/.test(token),
      'DENIED',
    );
    fresh(ts);
    return { plain_token: token, signature: sign(null, Buffer.from(ts + token), key).toString('hex') };
  }
  requireThat(row['op'] === 0 && typeof data?.['content'] === 'string', 'INVALID');
  accept(route, { text: data['content'] }, data['id'] ?? row['id']);
  return { op: 12, d: 0 };
}
async function receive(route: Route, headers: IncomingHttpHeaders, body: Buffer) {
  if (route.adapter === 'feishu') return lark(route, headers, body);
  if (route.adapter === 'qq') return qq(route, headers, body);
  const adapter =
    route.adapter === 'github'
      ? createGitHubWebhookAdapter(route)
      : route.adapter === 'gitee'
        ? createGiteeWebhookAdapter(route)
        : createHmacJsonAdapter(route);
  const delivery: WebhookDelivery = await adapter.verify({ headers, body });
  route.accept(delivery);
  return { accepted: true };
}

// Keep provider POSTs off the read-only API and workbench origins. Resolve
// the live grant only after the body has arrived, and again on acceptance.
const listen: ExternalPort['listen'] = async (port, route) => {
  const server = createServer(
    { requestTimeout: 15000, headersTimeout: 5000, maxHeaderSize: 8192 },
    (req, res) => {
      const reply = (status: number, value: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        res.end(JSON.stringify(value));
      };
      void (async () => {
        requireThat(
          req.method === 'POST' && req.url && !req.url.includes('?') && !req.headers.origin,
          'DENIED',
        );
        const body = await readBody(req, 1024 * 1024);
        const value = await receive(route(req.url), req.headers, body);
        reply(200, value);
      })().catch((e) => {
        const code = fault(e);
        reply(code === 'DENIED' ? 401 : code === 'BUDGET' ? 413 : code === 'UNAVAILABLE' ? 503 : 400, {
          error: code,
        });
      });
    },
  );
  server.maxConnections = 32;
  await new Promise<void>((ok, no) => {
    server.once('error', no);
    server.listen(port, '127.0.0.1', ok);
  });
  const address = server.address();
  requireThat(address && typeof address === 'object', 'UNAVAILABLE');
  return {
    port: address.port,
    close: () =>
      new Promise<void>((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
      }),
  };
};

function publicAddress(ip: string) {
  if (isIP(ip) !== 4) return false;
  const [a, b, c] = ip.split('.').map(Number) as [number, number, number, number];
  return !(
    [0, 10, 127].includes(a) ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}
// A user may select a public HTTPS document. Pin DNS to the checked IP,
// keep the hostname for TLS verification, never redirect or forward auth.
const read: ExternalPort['read'] = async (value, signal) => {
  const url = new URL(value);
  requireThat(
    url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.hash &&
      !url.hostname.includes(':'),
    'DENIED',
  );
  const { address } = await lookup(url.hostname, { family: 4 });
  requireThat(publicAddress(address), 'DENIED');
  signal.throwIfAborted();
  return new Promise<string>((ok, no) => {
    const req = get(
      url,
      {
        agent: false,
        signal,
        family: 4,
        lookup: (_host, _options, cb) => cb(null, address, 4),
        headers: { Accept: 'application/json, text/*, application/xml, application/rss+xml' },
      },
      (res) => {
        void (async () => {
          requireThat(
            res.statusCode === 200 &&
              /^(text\/|application\/(?:json|xml|[a-z.-]+\+(?:xml|json))\b)/i.test(
                res.headers['content-type'] ?? '',
              ),
            'INVALID',
          );
          const data = await readBody(res, 1024 * 1024);
          const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
          requireThat(text.trim(), 'INVALID');
          ok(text);
        })().catch((e) => {
          res.destroy();
          no(e);
        });
      },
    );
    req.once('error', no);
  });
};
export const externalHttp: ExternalPort = { listen, read };
