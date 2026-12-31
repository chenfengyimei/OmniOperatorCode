import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { connect, createServer, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { RpcRequest } from '@omnioperator/pd-contracts';
import type { LocalRequest } from '@omnioperator/product-core';
import { fault, frameLimit, parseLocal, parseRequest, requireThat } from '@omnioperator/product-core';

export function privateDirectory(path: string) {
  requireThat(isAbsolute(path), 'DENIED');
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const st = lstatSync(path);
  requireThat(
    st.isDirectory() &&
      (process.platform === 'win32' || (st.uid === process.getuid?.() && !(st.mode & 0o077))),
    'DENIED',
  );
  return realpathSync(path);
}
export function home() {
  const explicit = process.env['OMNICODE_HOME'];
  const base =
    process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support')
      : process.platform === 'win32'
        ? (process.env['LOCALAPPDATA'] ?? homedir())
        : (process.env['XDG_STATE_HOME'] ?? join(homedir(), '.local', 'state'));
  return privateDirectory(explicit ?? join(base, 'OmniOperatorCode'));
}
export function address(root: string) {
  const tag = createHash('sha256').update(resolve(root)).digest('hex').slice(0, 32);
  if (process.platform === 'win32') return '\\\\.\\pipe\\omnicode-' + tag;
  const path = join(root, 'control.sock');
  if (Buffer.byteLength(path) < 100) return path;
  return join(privateDirectory('/tmp/omnicode-' + tag), 'control.sock');
}
// Only the daemon holding the exclusive registry lock publishes an identity.
// The SDK may poll concurrently while the daemon is starting. An incomplete
// file at the final path would be indistinguishable from a damaged identity.
function publishIdentity(file: string) {
  const staged = file + '.' + randomUUID() + '.tmp';
  const fd = openSync(staged, 'wx', 0o600);
  let published = false;
  try {
    try {
      writeFileSync(fd, randomBytes(32));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    requireThat(!lstatSync(file, { throwIfNoEntry: false }), 'CONFLICT');
    renameSync(staged, file);
    published = true;
  } finally {
    if (!published) unlinkSync(staged);
  }
}
export function key(root: string, create = false) {
  const file = join(root, 'identity');
  if (create && !lstatSync(file, { throwIfNoEntry: false })) publishIdentity(file);
  const s = lstatSync(file, { throwIfNoEntry: false });
  requireThat(s, 'UNAVAILABLE');
  requireThat(
    s.isFile() &&
      s.nlink === 1 &&
      s.size === 32 &&
      (process.platform === 'win32' || (s.uid === process.getuid?.() && !(s.mode & 0o077))),
    'DENIED',
  );
  return readFileSync(file);
}
// The existing single-frame format also carries large code reviews when a
// local client opts in. Server input and the public codec keep the PD bound.
const responseLimit = 16 * 1024 * 1024;
function encode(value: unknown, limit: number) {
  const data = Buffer.from(JSON.stringify(value));
  requireThat(data.length > 0 && data.length <= limit, 'BUDGET');
  const header = Buffer.alloc(4);
  header.writeUInt32BE(data.length);
  return Buffer.concat([header, data]);
}
export function frame(value: unknown) {
  return encode(value, frameLimit);
}
export function decoder(accept: (value: unknown) => void) {
  return decodeFrames(accept, () => frameLimit);
}
function decodeFrames(accept: (value: unknown) => void, limit: () => number) {
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const header = Buffer.allocUnsafe(4);
  let filled = 0,
    expected = 0;
  let partial: Buffer | undefined;
  return (data: Buffer) => {
    requireThat(filled + data.length <= limit() + 4);
    let offset = 0;
    while (offset < data.length) {
      if (filled < 4) {
        const n = Math.min(4 - filled, data.length - offset);
        data.copy(header, filled, offset, offset + n);
        filled += n;
        offset += n;
        if (filled < 4) return;
        expected = header.readUInt32BE();
        requireThat(expected > 0 && expected <= limit());
      }
      const remaining = expected + 4 - filled;
      const n = Math.min(remaining, data.length - offset);
      // Decode a complete frame in place. Fragmented frames grow geometrically
      // so a slow peer cannot force quadratic copies or reserve by header alone.
      let bytes: Buffer;
      if (!partial && n === expected) bytes = data.subarray(offset, offset + n);
      else {
        const used = filled - 4;
        if (!partial || partial.length < used + n) {
          const next = Buffer.allocUnsafe(Math.min(expected, Math.max(256, used * 2, used + n)));
          partial?.copy(next, 0, 0, used);
          partial = next;
        }
        data.copy(partial, used, offset, offset + n);
        bytes = partial;
      }
      filled += n;
      offset += n;
      if (n < remaining) return;
      filled = 0;
      partial = undefined;
      const text = utf8.decode(bytes);
      const v: unknown = JSON.parse(text);
      requireThat(text === JSON.stringify(v));
      accept(v);
    }
  };
}
function reader(socket: Socket, accept: (v: unknown) => void, limit = () => frameLimit) {
  const decode = decodeFrames(accept, limit);
  socket.setTimeout(15000, () => socket.destroy());
  socket.on('data', (data) => {
    try {
      decode(data);
    } catch {
      socket.destroy();
    }
  });
}
const nonce = () => randomBytes(24).toString('hex');
function mac(secret: Buffer, ...parts: unknown[]) {
  return createHmac('sha256', secret).update(JSON.stringify(parts)).digest('hex');
}
function authentic(signature: unknown, expected: string) {
  return (
    typeof signature === 'string' &&
    /^[a-f0-9]{64}$/.test(signature) &&
    timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
  );
}
function fields(v: unknown) {
  requireThat(v !== null && typeof v === 'object' && !Array.isArray(v));
  return v as Record<string, unknown>;
}
// Only authenticated owner publication commands can wait on both HTTPS hosts.
function requestTimeout(request: unknown) {
  const r = fields(request);
  // Large workspace verification can delay even read-only progress
  // queries on the project host. Keep the initial handshake short.
  if (r['method'] === 'workbench.v1' || r['method'] === 'workspace.scan') return 65000;
  return r['method'] === 'operator.v1' &&
    ['send', 'reconcile', 'repair'].includes(String(fields(r['params'])['action']))
    ? 150000
    : 15000;
}
export async function listen(root: string, secret: Buffer, dispatch: (r: LocalRequest) => Promise<unknown>) {
  const peers = new Set<Socket>();
  const server = createServer((socket) => {
    if (peers.size >= 64) {
      socket.destroy();
      return;
    }
    peers.add(socket);
    socket.on('close', () => peers.delete(socket)).on('error', () => socket.destroy());
    const challenge = nonce();
    let used = false;
    let hello = false;
    let replyLimit = frameLimit;
    reader(socket, (v) => {
      requireThat(!used, 'DENIED');
      const msg = fields(v);
      if (!hello) {
        const client = msg['nonce'];
        requireThat(typeof client === 'string' && /^[0-9a-f]{48}$/.test(client), 'DENIED');
        if (msg['replyLimit'] === responseLimit) replyLimit = responseLimit;
        hello = true;
        socket.write(frame({ challenge, proof: mac(secret, 'hello', client, challenge) }));
        return;
      }
      used = true;
      const request = msg['request'];
      requireThat(authentic(msg['proof'], mac(secret, 'request', challenge, request)), 'DENIED');
      socket.setTimeout(requestTimeout(request));
      const send = (payload: unknown) => {
        const encoded = encode(
          { payload, proof: mac(secret, 'result', challenge, request, payload) },
          replyLimit,
        );
        if (!socket.destroyed) socket.end(encoded);
      };
      const id = fields(request)['id'];
      void Promise.resolve()
        .then(() => dispatch(parseLocal(request)))
        .then((result) => send({ jsonrpc: '2.0', id, result }))
        .catch((e) => send({ jsonrpc: '2.0', id, error: { code: -32000, message: fault(e) } }));
    });
  });
  const socketPath = address(root);
  await new Promise<void>((ok, no) => {
    server.once('error', no);
    server.listen(socketPath, ok);
  });
  if (process.platform !== 'win32') chmodSync(socketPath, 0o600);
  return async () => {
    for (const socket of peers) socket.destroy();
    await new Promise<void>((done) => server.close(() => done()));
    if (process.platform !== 'win32' && socketPath !== join(root, 'control.sock')) {
      // Remove only an empty long-path socket directory. Never follow a replacement.
      try {
        rmdirSync(dirname(socketPath));
      } catch {
        /* A concurrent client may still be using it. */
      }
    }
  };
}
// Only the unauthenticated greeting is repeatable. Once the peer has sent
// any bytes, even a partial or invalid challenge, this connection is final.
const greetingLost = Symbol('greeting lost');
export async function exchange(root: string, request: LocalRequest, secret = key(root)): Promise<unknown> {
  const path = address(root);
  const result = await attempt(path, request, secret);
  if (result !== greetingLost) return result;
  await wait(50);
  const retry = await attempt(path, request, secret);
  if (retry === greetingLost) throw Error('UNAVAILABLE');
  return retry;
}
function attempt(path: string, request: LocalRequest, secret: Buffer): Promise<unknown> {
  return new Promise((ok, no) => {
    const socket = connect(path);
    const client = nonce();
    socket.write(frame({ nonce: client, replyLimit: responseLimit }));
    let challenge = '';
    let settled = false;
    const disconnected = (error?: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      if (
        !challenge &&
        socket.bytesRead === 0 &&
        !timedOut &&
        (!error || ['EBUSY', 'EAGAIN', 'ECONNRESET', 'EPIPE'].includes(error.code ?? ''))
      ) {
        ok(greetingLost);
        return;
      }
      no(Error(challenge ? 'REVIEW' : 'UNAVAILABLE'));
    };
    let timedOut = false;
    socket.once('timeout', () => {
      timedOut = true;
    });
    socket.on('error', disconnected);
    socket.once('close', () => disconnected());
    reader(
      socket,
      (v) => {
        requireThat(!settled, 'DENIED');
        const msg = fields(v);
        if (!challenge) {
          const c = msg['challenge'];
          requireThat(typeof c === 'string' && /^[0-9a-f]{48}$/.test(c), 'DENIED');
          requireThat(authentic(msg['proof'], mac(secret, 'hello', client, c)), 'DENIED');
          challenge = c;
          socket.setTimeout(requestTimeout(request));
          socket.write(frame({ request, proof: mac(secret, 'request', challenge, request) }));
          return;
        }
        const res = fields(msg['payload']);
        requireThat(
          authentic(msg['proof'], mac(secret, 'result', challenge, request, res)) &&
            res['id'] === request.id &&
            res['jsonrpc'] === '2.0',
          'DENIED',
        );
        const error = res['error'] ? fault(Error(String(fields(res['error'])['message']))) : undefined;
        socket.end();
        settled = true;
        if (error) no(Error(error));
        else ok(res['result']);
      },
      () => (challenge ? responseLimit : frameLimit),
    );
  });
}
export function request(method: RpcRequest['method'], params: unknown) {
  return parseRequest({ jsonrpc: '2.0', id: randomUUID(), method, params });
}
