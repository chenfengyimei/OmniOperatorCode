import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  apiMethods,
  requireThat,
  parseRequest,
  fault,
  visibleEvent,
  type Dispatch,
} from '@omnioperator/product-core';
import { validate, type EventPage } from '@omnioperator/pd-contracts';

async function body(req: IncomingMessage) {
  requireThat(req.headers['content-type']?.split(';')[0] === 'application/json');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const data of req) {
    size += data.length;
    requireThat(size <= 65536);
    chunks.push(data);
  }
  const raw = new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks));
  const value: unknown = JSON.parse(raw);
  return parseRequest(value);
}
export async function startApi(project: string, seconds: number, dispatch: Dispatch) {
  const token = randomBytes(32).toString('hex'),
    expected = Buffer.from('Bearer ' + token);
  const identity = validate('pd04', {
    id: randomUUID(),
    project,
    scope: 'read',
    expires: Date.now() + 1000 * seconds,
  });
  requireThat(seconds > 0 && seconds <= 3600);
  let closed = false,
    port = 0;
  const valid = () => !closed && Date.now() < identity.expires;
  const check = () => requireThat(valid(), 'DENIED');
  async function serve(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    check();
    const candidate = Buffer.from(req.headers.authorization ?? '');
    requireThat(
      req.headers.host === '127.0.0.1:' + port &&
        !('origin' in req.headers) &&
        !req.headers['sec-fetch-site'] &&
        candidate.length === expected.length &&
        timingSafeEqual(candidate, expected),
      'DENIED',
    );
    if (req.method === 'POST' && req.url === '/v1/rpc') {
      const r = await body(req);
      check();
      requireThat(apiMethods.includes(r.method) && r.params['project'] === project, 'DENIED');
      const payload = await dispatch(r);
      // HTTP tokens grant project status only. Exact prompts, external scopes and
      // conversation text stay on the authenticated local IPC channel.
      const result = JSON.parse(
        JSON.stringify(payload, (field, v) =>
          [
            'scope',
            'input',
            'answer',
            'history',
            'text',
            'key',
            'prompt',
            'objective',
            'interventions',
            'reviews',
            'operations',
            'title',
          ].includes(field)
            ? undefined
            : v,
        ),
      );
      check();
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: r.id, result }));
      return;
    }
    requireThat(req.method === 'GET' && req.url === '/v1/events');
    const header = req.headers['last-event-id'] ?? '0';
    requireThat(typeof header === 'string' && /^\d{1,16}$/.test(header));
    let cursor = Number(header);
    while (valid() && !res.destroyed) {
      const page = (await dispatch(
        parseRequest({
          jsonrpc: '2.0',
          id: randomUUID(),
          method: 'events.list',
          params: { project, after: cursor, limit: 32 },
        }),
      )) as EventPage;
      check();
      if (!res.headersSent) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(': connected\n\n');
      }
      for (const event of page.events) {
        if (
          !res.write(
            'id: ' +
              event.sequence +
              '\nevent: update\ndata: ' +
              JSON.stringify(visibleEvent(event)) +
              '\n\n',
          )
        ) {
          res.end();
          return;
        }
      }
      cursor = page.cursor;
      if (!page.more) await delay(400);
    }
    res.end();
  }
  const server = createServer(
    { requestTimeout: 10000, headersTimeout: 5000, maxHeaderSize: 8192 },
    (req, res) => {
      void serve(req, res).catch((e) => {
        if (res.headersSent) {
          res.end();
          return;
        }
        res.writeHead(fault(e) === 'DENIED' ? 403 : 400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: fault(e) }));
      });
    },
  );
  server.maxConnections = 16;
  await new Promise<void>((ok, no) => {
    server.once('error', no);
    server.listen(0, '127.0.0.1', ok);
  });
  const bound = server.address();
  requireThat(bound && typeof bound === 'object');
  port = bound.port;
  const timer = setTimeout(close, seconds * 1000);
  function close() {
    if (!closed) {
      closed = true;
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
    }
  }
  return { token, info: { url: 'http://127.0.0.1:' + port + '/v1', ...identity }, valid, close };
}
