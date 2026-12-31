import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  snapshotWebhookDelivery,
  type WebhookDelivery,
  type WebhookJson,
  type WebhookRequest,
  webhookRequest,
} from '@omnioperator/pd-contracts/webhook-v1';
import { fault, requireThat } from '@omnioperator/product-core';
import { exchange } from '@omnioperator/product-transport';

export interface WebhookAdapterInput {
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
}

export interface WebhookAdapter {
  verify(input: WebhookAdapterInput): Promise<WebhookDelivery> | WebhookDelivery;
}

export interface WebhookRoute {
  readonly path: string;
  readonly project: string;
  readonly rule?: string;
  readonly adapter: WebhookAdapter;
}

export interface WebhookGatewayOptions {
  readonly root: string;
  readonly routes: readonly WebhookRoute[];
  readonly host?: string;
  readonly port?: number;
  readonly maxBodyBytes?: number;
}

export interface WebhookGateway {
  readonly address: { host: string; port: number };
  close(): Promise<void>;
}

function header(headers: IncomingHttpHeaders, name: string): string {
  const value = headers[name.toLowerCase()];
  requireThat(typeof value === 'string' && value.trim() && !value.includes(','), 'INVALID');
  return value.trim();
}

function parseJson(body: Buffer): WebhookJson {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    throw Error('INVALID');
  }
  return snapshotWebhookDelivery({
    kind: 'json',
    source: 'json',
    deliveryId: 'body',
    event: value,
    receivedAt: 0,
  }).event;
}

function verifyHmac(
  headers: IncomingHttpHeaders,
  body: Buffer,
  secret: string,
  name: string,
  prefix: string,
  signed = body,
) {
  requireThat(typeof secret === 'string' && secret.trim().length >= 16, 'DENIED');
  const supplied = header(headers, name);
  const expected = prefix + createHmac('sha256', secret).update(signed).digest('hex');
  const left = Buffer.from(supplied, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  requireThat(left.length === right.length && timingSafeEqual(left, right), 'DENIED');
}

/** Generic JSON adapter for a user website or another signed service. */
export function createHmacJsonAdapter(options: {
  kind: string;
  source: string;
  secret: string;
  signatureHeader?: string;
  deliveryHeader?: string;
  /** Generic routes bind the delivery id into the MAC by default. */
  signatureScope?: 'body' | 'delivery-body';
  thread?: (event: WebhookJson) => string | undefined;
}): WebhookAdapter {
  requireThat(typeof options.secret === 'string' && options.secret.trim().length >= 16, 'DENIED');
  return {
    verify({ headers, body }) {
      const deliveryId =
        options.signatureScope === 'body'
          ? undefined
          : header(headers, options.deliveryHeader ?? 'x-delivery-id');
      const signed =
        options.signatureScope === 'body'
          ? body
          : Buffer.concat([Buffer.from(`${deliveryId}\n`, 'utf8'), body]);
      verifyHmac(
        headers,
        body,
        options.secret,
        options.signatureHeader ?? 'x-signature-256',
        'sha256=',
        signed,
      );
      const event = parseJson(body);
      const thread = options.thread?.(event);
      const durableDeliveryId =
        options.signatureScope === 'body'
          ? `body-${createHash('sha256').update(body).digest('hex')}`
          : deliveryId;
      requireThat(typeof durableDeliveryId === 'string', 'INVALID');
      const result = snapshotWebhookDelivery({
        kind: options.kind,
        source: options.source,
        // A body-only MAC does not authenticate the delivery header. Derive
        // the durable identity from the bytes that were actually signed so a
        // redelivery with a changed header remains the same event.
        deliveryId: durableDeliveryId,
        ...(thread === undefined ? {} : { thread }),
        event,
        receivedAt: Date.now(),
      });
      return result;
    },
  };
}

/** GitHub Issues, Pull Request and other webhook events share this adapter. */
export function createGitHubWebhookAdapter(options: { source: string; secret: string }): WebhookAdapter {
  requireThat(typeof options.secret === 'string' && options.secret.trim().length >= 16, 'DENIED');
  return {
    verify({ headers, body }) {
      verifyHmac(headers, body, options.secret, 'x-hub-signature-256', 'sha256=');
      // Validate the provider header for protocol completeness, but never use
      // an unsigned value as durable event identity.
      header(headers, 'x-github-event');
      return repositoryDelivery('github', options.source, body);
    },
  };
}

// Gitee's Webhook password mode sends a bearer token in X-Gitee-Token.
// Terminate TLS at the trusted relay. Never persist the token or raw payload.
export function createGiteeWebhookAdapter(options: { source: string; secret: string }): WebhookAdapter {
  requireThat(typeof options.secret === 'string' && options.secret.trim().length >= 16, 'DENIED');
  return {
    verify({ headers, body }) {
      const password = headers['x-gitee-token'];
      requireThat(typeof password === 'string' && !password.includes(','), 'DENIED');
      const token = Buffer.from(password);
      const expected = Buffer.from(options.secret);
      requireThat(token.length === expected.length && timingSafeEqual(token, expected), 'DENIED');
      header(headers, 'x-gitee-event');
      return repositoryDelivery('gitee', options.source, body);
    },
  };
}

function repositoryDelivery(kind: 'github' | 'gitee', source: string, body: Buffer) {
  const payload = parseJson(body);
  requireThat(payload !== null && typeof payload === 'object' && !Array.isArray(payload), 'INVALID');
  const record = payload as Record<string, WebhookJson>;
  const repository = record['repository'];
  const repoName =
    repository && typeof repository === 'object' && !Array.isArray(repository)
      ? (repository as Record<string, WebhookJson>)['full_name']
      : undefined;
  const issue = record['issue'] ?? record['pull_request'];
  const issueRecord =
    issue && typeof issue === 'object' && !Array.isArray(issue)
      ? (issue as Record<string, WebhookJson>)
      : undefined;
  const comment = record['comment'];
  const commentRecord =
    comment && typeof comment === 'object' && !Array.isArray(comment)
      ? (comment as Record<string, WebhookJson>)
      : undefined;
  const rawNumber = issueRecord?.['number'] ?? (kind === 'gitee' ? record['number'] : undefined);
  const number =
    kind === 'gitee' && typeof rawNumber === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(rawNumber)
      ? rawNumber
      : typeof rawNumber === 'number'
        ? rawNumber
        : undefined;
  const title = issueRecord?.['title'];
  // Comment hooks carry both the original issue and the new comment. The
  // actionable text is the comment, so it must take precedence.
  const bodyText = commentRecord?.['body'] ?? issueRecord?.['body'];
  const sender = record['sender'];
  const senderRecord =
    sender && typeof sender === 'object' && !Array.isArray(sender)
      ? (sender as Record<string, WebhookJson>)
      : undefined;
  const normalized = {
    // GitHub signs the JSON body but not its event headers. Infer the
    // common event names from signed fields to keep replay identity stable
    // if an unsigned header is changed in transit.
    name: commentRecord
      ? 'issue_comment'
      : record['pull_request']
        ? 'pull_request'
        : issueRecord
          ? 'issues'
          : kind,
    ...(typeof record['action'] === 'string' ? { action: record['action'] } : {}),
    ...(typeof repoName === 'string' ? { repository: repoName } : {}),
    ...(number !== undefined ? { number } : {}),
    ...(typeof title === 'string' ? { title } : {}),
    ...(typeof bodyText === 'string' ? { body: bodyText } : {}),
    ...(typeof senderRecord?.['login'] === 'string' ? { sender: senderRecord['login'] } : {}),
  } satisfies WebhookJson;
  return snapshotWebhookDelivery({
    kind,
    source,
    // GitHub signs the body but not X-GitHub-Delivery. Use the body
    // digest as the durable identity so changing that header cannot
    // create a second run for the same signed event.
    deliveryId: 'body-' + createHash('sha256').update(body).digest('hex'),
    ...(typeof repoName === 'string' && number !== undefined ? { thread: `${repoName}#${number}` } : {}),
    event: normalized,
    receivedAt: Date.now(),
  });
}

export async function readBody(request: IncomingMessage, max: number) {
  const declared = request.headers['content-length'];
  if (declared !== undefined) {
    requireThat(typeof declared === 'string' && /^(?:0|[1-9]\d*)$/.test(declared), 'INVALID');
    requireThat(Number(declared) <= max, 'BUDGET');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += bytes.byteLength;
    requireThat(size <= max, 'BUDGET');
    chunks.push(bytes);
  }
  requireThat(request.complete, 'INVALID');
  return Buffer.concat(chunks, size);
}

function respond(response: ServerResponse, status: number, body?: unknown) {
  response.writeHead(status, body === undefined ? undefined : { 'content-type': 'application/json' });
  response.end(body === undefined ? undefined : JSON.stringify(body));
}

/**
 * Start an explicit external ingress listener. It is never started by the
 * normal daemon. Every route pins a project and an adapter, then forwards only
 * the verified envelope through the authenticated local IPC channel.
 */
export async function startWebhookGateway(options: WebhookGatewayOptions): Promise<WebhookGateway> {
  const root = options.root;
  const max = options.maxBodyBytes ?? 1024 * 1024;
  requireThat(Number.isSafeInteger(max) && max > 0 && max <= 4 * 1024 * 1024);
  const routes = new Map<string, WebhookRoute>();
  for (const route of options.routes) {
    requireThat(/^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]{1,240}$/.test(route.path), 'INVALID');
    requireThat(
      !routes.has(route.path) &&
        /^[a-z0-9][a-z0-9._-]{0,63}$/.test(route.project) &&
        typeof route.adapter?.verify === 'function',
      'CONFLICT',
    );
    // Copy route metadata and bind the verifier at startup. Callers may keep
    // and mutate their configuration objects after the gateway is running,
    // but an active listener must remain pinned to the reviewed project and
    // verifier.
    routes.set(
      route.path,
      Object.freeze({
        path: route.path,
        project: route.project,
        ...(route.rule ? { rule: route.rule } : {}),
        adapter: Object.freeze({ verify: route.adapter.verify.bind(route.adapter) }),
      }),
    );
  }
  requireThat(routes.size > 0, 'INVALID');
  const server = createServer(
    { requestTimeout: 15000, headersTimeout: 5000, maxHeaderSize: 8192 },
    (req, res) => {
      void (async () => {
        try {
          requireThat(
            req.method === 'POST' && typeof req.url === 'string' && !req.url.includes('?'),
            'INVALID',
          );
          const route = routes.get(req.url);
          requireThat(route, 'DENIED');
          const body = await readBody(req, max);
          const delivery = snapshotWebhookDelivery(
            await route.adapter.verify({ headers: req.headers, body }),
          );
          const key = createHash('sha256')
            .update(
              JSON.stringify([
                'webhook.v1',
                route.project,
                delivery.kind,
                delivery.source,
                delivery.deliveryId,
              ]),
            )
            .digest('hex');
          const request: WebhookRequest = webhookRequest({
            jsonrpc: '2.0',
            id: randomUUID(),
            method: 'webhook.v1',
            params: { project: route.project, key, ...(route.rule ? { rule: route.rule } : {}), delivery },
          });
          const receipt = await exchange(root, request);
          respond(res, 202, receipt);
        } catch (error) {
          const code = fault(error);
          respond(
            res,
            code === 'DENIED' ? 401 : code === 'BUDGET' ? 413 : code === 'UNAVAILABLE' ? 503 : 400,
            {
              error: code,
            },
          );
        }
      })();
    },
  );
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, options.host ?? '127.0.0.1', resolve);
  });
  const address = server.address();
  requireThat(address && typeof address === 'object', 'UNAVAILABLE');
  let closed = false;
  return {
    address: { host: address.address, port: address.port },
    async close() {
      if (closed) return;
      closed = true;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
