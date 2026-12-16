import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { basename, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { connect } from '@omnioperator/product-sdk';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { branchPage, modelScope, readiness, reply, threadPage, toolTrace } from '@omnioperator/wb-contracts';
import { decode, ensure, type Mode, pairing, RepeatedWrite, route, type Scope } from './security.js';

export { decode, pairing } from './security.js';

const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
function assets(dir: string) {
  const base = realpathSync(dir);
  const manifest = JSON.parse(readFileSync(join(base, 'manifest.json'), 'utf8')) as {
    build: string;
    files: Record<string, string>;
  };
  const table = new Map<string, { data: Buffer; type: string }>();
  for (const [path, hash] of Object.entries(manifest.files)) {
    ensure(path === 'index.html' || /^assets\/[a-zA-Z0-9_.-]+\.(js|css)$/.test(path), 'VERSION');
    const file = join(base, path);
    ensure(realpathSync(file) === file && lstatSync(file).isFile(), 'VERSION');
    const data = readFileSync(file);
    ensure(sha(data) === hash, 'VERSION');
    table.set(path === 'index.html' ? '/' : '/' + path, {
      data,
      type: path === 'index.html' ? 'text/html' : path.endsWith('.css') ? 'text/css' : 'text/javascript',
    });
  }
  ensure(table.has('/') && table.size >= 3 && /^[a-f0-9]{64}$/.test(manifest.build), 'VERSION');
  return { table, build: manifest.build };
}
function headers(res: ServerResponse) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'",
  );
}
async function body(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    const bytes = Buffer.from(part);
    size += bytes.length;
    ensure(size <= 65536, 'BUDGET');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}
function emptyCursor(value: unknown, after: number) {
  return (
    !!value &&
    typeof value === 'object' &&
    'cursor' in value &&
    value.cursor === after &&
    'more' in value &&
    value.more === false &&
    'events' in value &&
    Array.isArray(value.events) &&
    value.events.length === 0
  );
}
function refused(error: unknown) {
  return error instanceof Error && (error.message === 'CONFLICT' || error.message === 'DENIED');
}
// Canonical paths belong to the local launcher. Only the nested scope can
// enter a page grant.
type Registration = { path: string; scope: Scope };
function projection(body: import('@omnioperator/wb-contracts').WebCommand, value: unknown) {
  switch (body.action) {
    case 'modelScope':
      return modelScope(value);
    case 'thread':
      return threadPage(value);
    case 'branchHistory':
      return branchPage(value);
    case 'readiness':
      return readiness(value);
    case 'toolTrace': {
      const t = toolTrace(value);
      ensure(body.run === t.run, 'CONFLICT');
      return t;
    }
    default:
      return value;
  }
}
export async function startWeb(options: {
  assets: string;
  root?: string;
  notice: (code: string) => void;
  requestDirectory?: () => void;
  invalidated?: (project: string) => void;
}) {
  const { table, build } = assets(options.assets);
  const client = await connect(options.root ? { root: options.root } : {});
  const projects = new Map<string, Registration>();
  const sessions = pairing(build, Date.now, options.notice);
  const daemon = (await client.call('daemon.status', {})).id;
  let origin = '';
  let closing: Promise<void> | undefined;
  let nextHint = 0;
  const waiting = new Map<string, AbortController>();
  function invalidate(entry: Registration) {
    // A delayed check must not remove a later registration, even when the
    // original directory has returned with the same trust revision.
    const { id } = entry.scope;
    if (projects.get(id) !== entry) return;
    projects.delete(id);
    sessions.forget(id);
    options.invalidated?.(id);
  }
  async function status(project: string, entry: Registration | undefined) {
    try {
      const info = await client.call('projects.status', { project });
      ensure(projects.get(project) === entry, 'LOCKED');
      if (entry && (!info.trusted || entry.scope.trust !== info.revision)) invalidate(entry);
      return info;
    } catch (error) {
      // A temporary I/O or transport failure cannot establish revocation.
      if (entry && refused(error)) invalidate(entry);
      throw error;
    }
  }
  async function register(path: string, trust = false, check?: (canonical: string) => void) {
    const target = resolve(path);
    const known = [...projects.values()].find((entry) => relative(entry.path, target) === '');
    const p = await client.projects.open({ path: target }).catch((error) => {
      if (known && refused(error)) invalidate(known);
      throw error;
    });
    if (known && known.scope.id !== p.info.id) {
      invalidate(known);
      throw Error('CONFLICT');
    }
    check?.(p.info.path);
    if (!p.info.trusted && trust) await p.trust(true);
    const previous = projects.get(p.info.id);
    const info = await status(p.info.id, previous);
    ensure(info.trusted);
    check?.(info.path);
    const current = projects.get(info.id);
    if (current) return { ...current.scope };
    const scope = {
      id: info.id,
      name: basename(info.path)
        .replace(/[\p{Cc}\p{Cf}]/gu, '')
        .slice(0, 128),
      trust: info.revision,
    };
    projects.set(info.id, { path: info.path, scope });
    return { ...scope };
  }
  const checkDaemon = async () => {
    ensure(!closing, 'LOCKED');
    if ((await client.call('daemon.status', {})).id !== daemon) {
      sessions.revoke();
      throw Error('LOCKED');
    }
  };
  async function request(req: IncomingMessage, res: ServerResponse) {
    let id: string = randomUUID(),
      sent = false;
    headers(res);
    function json(value: unknown, status = 200) {
      const data = JSON.stringify(value);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(data);
    }
    try {
      ensure(!closing && req.headers.host === origin.slice(7) && req.socket.remoteAddress === '127.0.0.1');
      ensure(
        !req.headers['x-forwarded-for'] && !req.headers['forwarded'] && !req.headers['x-forwarded-host'],
      );
      if (req.method === 'GET') {
        if (req.url === '/info')
          return json({
            instance: sessions.instance,
            version: '1.0.0',
            versions: ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0', '1.5.0', '1.6.0'],
            build,
          });
        const asset = table.get(req.url ?? '');
        if (!asset) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': asset.type + '; charset=utf-8' });
        res.end(asset.data);
        return;
      }
      ensure(
        req.method === 'POST' &&
          req.url === route &&
          req.headers.origin === origin &&
          req.headers['content-type'] === 'application/json' &&
          (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin') &&
          !req.headers['content-encoding'] &&
          !req.headers['transfer-encoding'] &&
          Number(req.headers['content-length']) <= 65536,
      );
      const raw = await body(req);
      ensure(!closing, 'LOCKED');
      const e = decode(raw);
      id = e.request;
      const message = sessions.accept(e, origin, req.headers['x-omni-proof']?.toString(), raw);
      if ('response' in message) return json(reply({ ok: true, request: id, result: message.response }));
      const { scope } = message;
      const entry = projects.get(scope.id);
      ensure(entry && entry.scope.trust === scope.trust, 'LOCKED');
      await checkDaemon();
      const checkProject = async () => {
        try {
          await status(scope.id, entry);
        } catch (error) {
          ensure(projects.get(scope.id) === entry, 'LOCKED');
          throw error;
        }
        checkSession();
      };
      function checkSession() {
        ensure(
          !closing &&
            projects.get(scope.id) === entry &&
            sessions.list().some((row) => row.id === e.connection && row.claimed),
          'LOCKED',
        );
      }
      async function dispatch(params: Parameters<typeof workbench>[0]) {
        try {
          return await workbench(params, options.root);
        } catch (error) {
          // A root change may race dispatch. Only a separate status check
          // distinguishes it from an ordinary command revision conflict.
          if (refused(error)) await checkProject();
          throw error;
        }
      }
      await checkProject();
      if ('selection' in message) {
        ensure(options.requestDirectory, 'UNAVAILABLE');
        const now = Date.now();
        ensure(now >= nextHint, 'BUDGET');
        nextHint = now + 10000;
        options.requestDirectory();
        return json(reply({ ok: true, request: id, result: { notified: true } }));
      }
      if (message.params.body.action === 'confirm' && message.mode !== 'work') {
        const t = (await dispatch({
          ...message.params,
          body: { action: 'ticket', ticket: message.params.body.ticket },
        })) as { kind: string };
        ensure((t.kind === 'commit' ? 'git' : 'delivery') === message.mode);
        checkSession();
      }
      sent = 'key' in e.body;
      let value = await dispatch(message.params);
      const command = message.params.body;
      // Only the time of the response is negotiable. Never wait on a write,
      // a session body, an advancing watermark or another reader's request.
      if (
        req.headers['prefer'] === 'wait=2' &&
        command.action === 'events' &&
        command.session === undefined &&
        emptyCursor(value, command.after) &&
        !waiting.has(e.connection) &&
        !closing &&
        !res.destroyed
      ) {
        const controller = new AbortController();
        const cancel = () => controller.abort();
        waiting.set(e.connection, controller);
        res.once('close', cancel);
        try {
          const deadline = performance.now() + 2000;
          for (let round = 0; round < 9; round++) {
            if (performance.now() + 200 > deadline) break;
            await delay(200, undefined, { signal: controller.signal });
            checkSession();
            await checkDaemon();
            await checkProject();
            if (controller.signal.aborted || performance.now() >= deadline) break;
            // The same signed project, trust revision and host generation are
            // required on every read. There is no cache or detached subscriber.
            value = await dispatch(message.params);
            if (!emptyCursor(value, command.after)) break;
          }
        } finally {
          res.off('close', cancel);
          waiting.delete(e.connection);
        }
      }
      await checkDaemon();
      await checkProject();
      const checked = projection(e.body, value);
      const result = message.finish(checked);
      return json(reply({ ok: true, request: id, result }));
    } catch (error) {
      if (res.destroyed) return;
      const reason = closing && !sent ? 'LOCKED' : error instanceof Error ? error.message : '';
      const code = [
        'LOCKED',
        'DENIED',
        'CONFLICT',
        'BUDGET',
        'VERSION',
        'INVALID',
        'UNAVAILABLE',
        'APPROVAL',
        'REVIEW',
        'INTERRUPTED',
      ].includes(reason)
        ? reason
        : 'FAILED';
      return json(
        reply({
          ok: false,
          request: id,
          error: code,
          accepted: sent || error instanceof RepeatedWrite ? 'unknown' : 'no',
        }),
        code === 'LOCKED' ? 401 : code === 'DENIED' ? 403 : 409,
      );
    }
  }
  const server = createServer(
    { maxHeaderSize: 8192, requestTimeout: 12000, headersTimeout: 6000, keepAliveTimeout: 2500 },
    (req, res) => void request(req, res).catch(() => res.destroy()),
  );
  server.maxConnections = 32;
  await new Promise<void>((ok, no) => {
    server.once('error', no);
    server.listen(0, '127.0.0.1', ok);
  });
  const addr = server.address();
  ensure(addr && typeof addr === 'object');
  origin = 'http://127.0.0.1:' + addr.port;
  return {
    origin,
    instance: sessions.instance,
    register,
    localProjects: () => new Map([...projects].map(([id, entry]) => [id, entry.path])),
    forget(id: string) {
      ensure(projects.delete(id));
      sessions.forget(id);
    },
    list: sessions.list,
    revoke: sessions.revoke,
    allow: (code: string, mode: Mode, ids?: string[]) => {
      const scopes = [...projects.values()]
        .map((entry) => entry.scope)
        .filter((s) => !ids || ids.includes(s.id));
      ensure(scopes.length > 0 && (!ids || ids.length === scopes.length));
      sessions.allow(code, mode, scopes);
    },
    close() {
      if (closing) return closing;
      sessions.revoke();
      for (const controller of waiting.values()) controller.abort();
      // Drain finished responses briefly. A half-open browser connection must
      // not retain the profile lock. Accepted operations belong to the daemon.
      closing = new Promise<void>((resolve) => {
        server.close(() => {
          clearTimeout(deadline);
          resolve();
        });
        const deadline = setTimeout(() => server.closeAllConnections(), 250);
      }).finally(() => client.close());
      return closing;
    },
  };
}
