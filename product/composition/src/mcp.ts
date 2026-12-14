import { X509Certificate } from 'node:crypto';
import { request } from 'node:https';
import { isIPv4 } from 'node:net';
import { Readable } from 'node:stream';
import { checkServerIdentity } from 'node:tls';
import { createConnection, httpTransport } from '@omnioperator/ex-core';
import { hash } from '@omnioperator/cp-core';
import { requireThat, cleanText } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import type { ModelSource } from '@omnioperator/rt-gateway';

// A private host setting covered by the PD22 approval. No credentials, DNS or ambient proxies.
export function httpsSettings(raw: unknown) {
  requireThat(raw && typeof raw === 'object' && !Array.isArray(raw), 'DENIED');
  const r = raw as Record<string, unknown>;
  const { endpoint, ca, descriptor, value } = r;
  requireThat(
    Object.keys(r).length === 4 &&
      typeof endpoint === 'string' &&
      typeof ca === 'string' &&
      typeof descriptor === 'string' &&
      /^[a-f0-9]{64}$/.test(descriptor) &&
      typeof value === 'string' &&
      /^[a-zA-Z0-9._-]{1,96}$/.test(value),
    'DENIED',
  );
  const u = new URL(endpoint);
  requireThat(
    u.href === endpoint &&
      u.protocol === 'https:' &&
      isIPv4(u.hostname) &&
      u.pathname === '/mcp' &&
      !u.search &&
      !u.hash &&
      !u.username &&
      !u.password &&
      endpoint === u.origin + '/mcp' &&
      ca.length <= 8192 &&
      /^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END CERTIFICATE-----(?:\r?\n)?$/.test(
        ca,
      ),
    'DENIED',
  );
  const cert = new X509Certificate(ca);
  requireThat(
    cert.checkIP(u.hostname) === u.hostname &&
      Date.parse(cert.validFrom) <= Date.now() &&
      Date.parse(cert.validTo) > Date.now(),
    'DENIED',
  );
  return { endpoint, ca, descriptor, value: cleanText(value) };
}
type Route = ReturnType<typeof httpsSettings>;
type Request = Parameters<ModelSource['stream']>[0];
type Task = { https?: Route; extensions: readonly { kind: string; id: string; revision: number }[] };

function send(route: Route, init: RequestInit, parent: AbortSignal) {
  const u = new URL(route.endpoint);
  const pin = new X509Certificate(route.ca);
  const signal = AbortSignal.any([parent, ...(init.signal ? [init.signal] : [])]);
  const headers = Object.fromEntries(new Headers(init.headers));
  const body = init.body;
  requireThat(
    (init.method === 'POST' && typeof body === 'string') || (init.method === 'DELETE' && !body),
    'DENIED',
  );
  // node:https performs no redirects. EX07 checks the effective response URL.
  return new Promise<Response>((resolve, reject) => {
    const req = request(
      u,
      {
        agent: false,
        method: init.method,
        headers,
        signal,
        ca: route.ca,
        rejectUnauthorized: true,
        checkServerIdentity: (_, peer) =>
          checkServerIdentity(u.hostname, peer) ?? (peer.raw.equals(pin.raw) ? undefined : Error('DENIED')),
      },
      (res) => {
        try {
          const incoming = new Headers();
          for (const [k, v] of Object.entries(res.headersDistinct))
            for (const item of v ?? []) incoming.append(k, item);
          const status = res.statusCode ?? 0;
          const empty = [204, 205, 304].includes(status);
          if (empty) res.resume();
          const body = empty ? null : (Readable.toWeb(res) as ConstructorParameters<typeof Response>[0]);
          const response = new Response(body, { status, headers: incoming });
          Object.defineProperty(response, 'url', { value: u.href });
          resolve(response);
        } catch (e) {
          res.destroy();
          reject(e);
        }
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

// The sealed local selector must first settle through the normal K16/Sandbox path.
// Per-run admission is durable before TLS. Never reissue an uncertain tools/call.
export async function projectMcp(
  req: Request,
  spec: Task,
  db: Journal,
  id: string,
  live: () => boolean,
  signal: AbortSignal,
) {
  const result = req.messages.at(-1),
    previous = req.messages.at(-2);
  if (
    !spec.https ||
    result?.role !== 'tool' ||
    previous?.role !== 'assistant' ||
    previous.calls?.length !== 1
  )
    return req;
  const call = previous.calls[0];
  if (call?.name !== 'mcp_query') return req;
  const ext = spec.extensions.find((e) => e.kind === 'https');
  const route = httpsSettings(spec.https);
  const projection = JSON.parse(result.content),
    args = JSON.parse(call.arguments);
  requireThat(
    ext &&
      call.id &&
      result.callId === call.id &&
      args &&
      Object.keys(args).length === 1 &&
      args.value === route.value &&
      projection.status === 'ok' &&
      projection.effect !== 'unknown' &&
      projection.untrustedData === route.value &&
      typeof projection.digest === 'string' &&
      /^[a-f0-9]{64}$/.test(projection.digest),
    'DENIED',
  );
  const allowed = () =>
    !signal.aborted && live() && Date.now() < db.need<{ expires: number }>('approval', id).expires;
  const intent = {
    generation: db.generation,
    revision: ext.revision,
    route: hash(route),
    receipt: projection.digest,
  };
  db.atomic(() => {
    requireThat(allowed(), 'DENIED');
    requireThat(!db.get('https-mcp', id), 'REVIEW');
    db.put('https-mcp', id, { ...intent, state: 'pending' });
  });
  const abort = new AbortController();
  const parent = AbortSignal.any([signal, abort.signal, AbortSignal.timeout(10000)]);
  const watch = setInterval(() => {
    try {
      if (!allowed()) abort.abort();
    } catch {
      abort.abort();
    }
  }, 50);
  try {
    const service = {
      id: ext.id,
      transport: 'http' as const,
      protocol: '2025-11-25' as const,
      generation: ext.revision,
      target: ext.id,
      tools: [ext.id],
      timeoutMs: 2500,
    };
    const valid = () => !parent.aborted && allowed();
    const port = httpTransport(service, {
      local: false,
      endpoint: route.endpoint,
      timeout: AbortSignal.timeout,
      allow: (target, url) => valid() && target === ext.id && url === route.endpoint,
      send: (url, init) => {
        requireThat(valid() && url === route.endpoint, 'DENIED');
        return send(route, init, parent);
      },
    });
    const session = createConnection(service, port, {
      valid,
      timeout: AbortSignal.timeout,
      accept: (name, d, a) =>
        valid() && name === ext.id && d === route.descriptor && a['value'] === route.value,
    });
    let answer: string;
    try {
      await session.start();
      answer = cleanText(await session.invoke(hash(intent), ext.id, { value: route.value }));
    } finally {
      await session.close();
    }
    const content = JSON.stringify({ ...projection, untrustedData: answer });
    requireThat(valid() && Buffer.byteLength(content) <= Buffer.byteLength(result.content) + 4096, 'DENIED');
    db.atomic(() => db.put('https-mcp', id, { ...intent, state: 'completed', output: hash(answer) }));
    return { ...req, messages: [...req.messages.slice(0, -1), { ...result, content }] };
  } catch {
    throw Error('REVIEW');
  } finally {
    clearInterval(watch);
    abort.abort();
  }
}
