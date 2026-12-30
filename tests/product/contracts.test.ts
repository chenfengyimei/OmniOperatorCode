import { validateTurn } from '@omnioperator/pd-contracts/turn-v1';
import { expect, test } from 'vitest';
import { validate, transition, type RecordsByProtocol } from '@omnioperator/pd-contracts';
import { parseRequest, cleanText, publicPath, safeText } from '@omnioperator/product-core';
import { withTempDirectory } from '@omnioperator/testing';
import { realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { address, decoder, frame, request, exchange, listen } from '@omnioperator/product-transport';
const mocks: RecordsByProtocol = {
  pd01: {
    code: 'FAILED',
    request: 'sample',
  },
  pd02: {
    version: '1.0.0',
    platform: 'darwin',
    arch: 'arm64',
    digest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  },
  pd03: {
    revision: 1,
    locale: 'zh',
    schema: '1.0.0',
  },
  pd04: {
    id: 'sample',
    project: 'sample',
    scope: 'read',
    expires: 1,
  },
  pd05: {
    jsonrpc: '2.0',
    id: 'sample',
    method: 'daemon.status',
    params: {},
  },
  pd06: {
    id: 'sample',
    pid: 1,
    started: 1,
    version: '1.0.0',
    hosts: 0,
  },
  pd07: {
    id: 'sample',
    path: 'text',
    identity: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    revision: 1,
    trusted: true,
  },
  pd08: {
    id: 'sample',
    project: 'sample',
    revision: 1,
    title: 'text',
    state: 'open',
    created: 1,
  },
  pd09: {
    project: 'sample',
    session: 'sample',
    mode: 'ask',
    text: 'text',
    key: 'sample',
  },
  pd10: {
    id: 'sample',
    project: 'sample',
    session: 'sample',
    mode: 'ask',
    state: 'queued',
    revision: 1,
    created: 1,
    key: 'sample',
  },
  pd11: {
    sequence: 1,
    project: 'sample',
    kind: 'text',
    at: 1,
    revision: 1,
    subject: 'sample',
  },
  pd12: {
    id: 'sample',
    project: 'sample',
    run: 'sample',
    action: 'disclose',
    digest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    expires: 1,
    revision: 1,
    state: 'pending',
  },
  pd13: {
    project: 'sample',
    revision: 1,
    provider: 'go',
    model: 'text',
    endpoint: 'text',
    tokens: 1,
    cost: 1,
    rate: 1,
  },
  pd14: {
    project: 'sample',
    session: 'sample',
    content: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    model: 'sample',
    expires: 1,
    approved: true,
  },
  pd15: {
    file: 'text',
    size: 0,
    digest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  },
  pd16: {
    id: 'sample',
    platform: 'linux',
    state: 'absent',
  },
  pd17: {
    project: 'sample',
    owner: 'sample',
    generation: 1,
    expires: 1,
    operation: 'sample',
  },
  pd18: {
    id: 'sample',
    project: 'sample',
    port: 80,
    lease: 'sample',
    state: 'pending',
  },
  pd19: {
    id: 'sample',
    project: 'sample',
    base: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    candidate: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    evidence: [],
    state: 'requested',
  },
  pd20: {
    id: 'sample',
    project: 'sample',
    base: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    candidate: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    approval: 'sample',
    state: 'prepared',
  },
  pd21: {
    id: 'sample',
    project: 'sample',
    remote: 'sample',
    commit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    previous: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    state: 'pending',
  },
  pd22: {
    id: 'sample',
    project: 'sample',
    kind: 'skill',
    revision: 1,
    enabled: true,
    digest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  },
  pd23: {
    project: 'sample',
    tokens: 0,
    cost: 0,
    requests: 0,
    reserved: 0,
    unknown: 0,
  },
  pd24: {
    component: 'sample',
    status: 'ok',
    detail: 'text',
  },
  pd25: {
    project: 'sample',
    cursor: 0,
    generation: 1,
    digest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    unresolved: [],
  },
  pd26: {
    locale: 'zh',
    width: 1,
    height: 1,
    view: 'chat',
  },
};
for (const id of Object.keys(mocks) as (keyof RecordsByProtocol)[]) {
  test(id + ' validates and isolates data and rejects field or version smuggling', () => {
    const value = mocks[id];
    const copy = validate(id, value);
    expect(copy).toEqual(value);
    expect(copy).not.toBe(value);
    expect(() => validate(id, value, '1.0.1')).toThrow('VERSION');
    expect(() => validate(id, { ...value, root: true })).toThrow('INVALID');
    expect(() => validate(id, {})).toThrow('INVALID');
  });
}
test('state graph quarantines unknown effects and prevents approval reuse', () => {
  expect(transition('RunStatus', 'queued', 'running')).toBe('running');
  expect(() => transition('RunStatus', 'review', 'queued')).toThrow();
  expect(() => transition('DecisionStatus', 'approved', 'pending')).toThrow();
  expect(() => transition('DeliveryStatus', 'review', 'applying')).toThrow();
});
test('framing handles every split and rejects invalid size and duplicate fields', () => {
  const req = request('daemon.status', {});
  const data = frame(req);
  for (let i = 0; i <= data.length; i++) {
    const seen: unknown[] = [];
    const feed = decoder((x) => seen.push(x));
    feed(data.subarray(0, i));
    feed(data.subarray(i));
    expect(seen).toEqual([req]);
  }
  expect(() => decoder(() => {})(Buffer.alloc(4, 255))).toThrow();
  const raw = Buffer.from('{"a":1,"a":2}');
  expect(() => decoder(() => {})(Buffer.concat([Buffer.from([0, 0, 0, raw.length]), raw]))).toThrow();
  expect(() => parseRequest({ ...req, params: { grant: 'admin' } })).toThrow();
  expect(() => parseRequest({ ...req, method: 'kernel.grant' })).toThrow();
  expect(() => request('events.list', { project: 'ok', after: -1 })).toThrow();
});
test('credentials, terminal control sequences and private paths are excluded', () => {
  expect(() => cleanText('password=example')).toThrow('DENIED');
  expect(safeText('A\x1b\u202eB')).toBe('AB');
  for (const file of [
    '../etc',
    '.git/config',
    'x/.env',
    'a.pem',
    'xuexi/source',
    'a\\b',
    'C:/test',
    'aux.TXT',
    'lpt2',
    'sub/CON',
    'file.',
    'src/folder /a',
    'a|b',
    's:stream',
    'COM¹.foo',
  ])
    expect(publicPath(file)).toBe(false);
  expect(publicPath('src/计算.ts')).toBe(true);
});

test('incremental framing preserves split UTF-8, packed frames and a reused network buffer', () => {
  const large = { text: '多字节\u{1F642}'.repeat(3100) };
  const second = { ok: true };
  const result: unknown[] = [];
  const decode = decoder((value) => result.push(value));
  const bytes = Buffer.concat([frame(large), frame(second)]);
  const slab = Buffer.alloc(13);
  for (let i = 0; i < bytes.length; i += slab.length) {
    const n = bytes.copy(slab, 0, i, i + slab.length);
    decode(slab.subarray(0, n));
    slab.fill(0);
  }
  expect(result).toEqual([large, second]);
  expect(() => decoder(() => {})(Buffer.from([0, 0, 0, 1, 255]))).toThrow();
});

test('a dropped initial greeting reconnects without delivering the business request twice', async () => {
  await withTempDirectory(async (dir) => {
    const root = realpathSync(dir);
    const secret = Buffer.alloc(32, 7);
    const input = request('daemon.status', {});
    const greetings: Buffer[] = [];
    const busy = createServer((socket) => {
      socket.on('error', () => {});
      socket.once('data', (bytes) => {
        greetings.push(bytes);
        socket.end();
        busy.close();
      });
    });
    busy.listen(address(root));
    await once(busy, 'listening');
    const closed = once(busy, 'close');
    const result = exchange(root, input, secret).catch((error: unknown) => error);
    await closed;
    let calls = 0;
    const stop = await listen(root, secret, async (received) => {
      calls++;
      expect(received.id).toBe(input.id);
      return 'ready';
    });
    try {
      expect(await result).toBe('ready');
      expect(calls).toBe(1);
      expect(greetings).toHaveLength(1);
      expect(greetings[0]?.toString()).not.toContain(input.id);
    } finally {
      await stop();
    }
  });
});

test('lost authenticated replies and explicit application errors never start another request', async () => {
  await withTempDirectory(async (dir) => {
    const root = realpathSync(dir);
    const secret = Buffer.alloc(32, 7);
    const input = request('daemon.status', {});
    let calls = 0;
    const stop = await listen(root, secret, async () => {
      if (++calls === 1) throw Error('UNAVAILABLE');
      await stop();
      return 'lost';
    });
    try {
      await expect(exchange(root, input, secret)).rejects.toThrow('UNAVAILABLE');
      expect(calls).toBe(1);
      await expect(exchange(root, input, secret)).rejects.toThrow('REVIEW');
      expect(calls).toBe(2);
    } finally {
      if (calls < 2) await stop();
    }
  });
});

test('a greeting can be retried once, a partial or rejected challenge never can', async () => {
  await withTempDirectory(async (dir) => {
    const root = realpathSync(dir);
    const secret = Buffer.alloc(32, 8);
    let reply: Buffer = Buffer.alloc(0);
    let connections = 0;
    const server = createServer((socket) => {
      connections++;
      socket.on('error', () => {});
      socket.once('data', () => socket.end(reply));
    });
    server.listen(address(root));
    await once(server, 'listening');
    try {
      const check = () =>
        expect(exchange(root, request('daemon.status', {}), secret)).rejects.toThrow('UNAVAILABLE');
      await check();
      expect(connections).toBe(2);
      reply = Buffer.from([0, 0]);
      await check();
      expect(connections).toBe(3);
      reply = frame({ challenge: 'e'.repeat(48), proof: '0'.repeat(64) });
      await check();
      expect(connections).toBe(4);
    } finally {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }
  });
});

test('large local replies fit without increasing the unauthenticated or request frame limit', async () => {
  await withTempDirectory(async (dir) => {
    const root = realpathSync(dir),
      secret = Buffer.alloc(32, 7);
    const value = { patch: '+中文🌧\n'.repeat(195000) };
    expect(Buffer.byteLength(JSON.stringify(value))).toBeGreaterThan(2 * 1024 * 1024);
    expect(() => frame(value)).toThrow('BUDGET');
    let calls = 0;
    const close = await listen(root, secret, async () => {
      calls++;
      return value;
    });
    try {
      const req = request('daemon.status', {});
      await expect(exchange(root, req, Buffer.alloc(32, 9))).rejects.toThrow();
      expect(calls).toBe(0);
      expect(await exchange(root, req, secret)).toEqual(value);
      expect(calls).toBe(1);
    } finally {
      await close();
    }
  });
});

test('product turn fields use their own schema while metadata remains closed', () => {
  const text = '问🌐'.repeat(16384);
  const input = { ...mocks.pd09, text };
  expect(validateTurn('pd09', input)).toEqual(input);
  expect(validateTurn('pd10', { ...mocks.pd10, answer: text }).answer).toBe(text);
  expect(validateTurn('pd11', { ...mocks.pd11, text }).text).toBe(text);
  const request = { ...mocks.pd05, method: 'runs.submit', params: input };
  expect(parseRequest(request).params).toEqual(input);
  expect(() => parseRequest({ ...request, params: { ...input, text: text + 'x' } })).toThrow('INVALID');
  expect(() => validateTurn('pd09', { ...input, text: text + '\ud800' })).toThrow('INVALID');
  expect(() => validateTurn('pd09', { ...input, extra: true })).toThrow('INVALID');
  expect(() => validateTurn('pd09', { ...input, key: text })).toThrow('INVALID');
  let read = false;
  expect(() =>
    validateTurn('pd09', {
      ...input,
      get key() {
        read = true;
        return 'id';
      },
    }),
  ).toThrow('INVALID');
  expect(() =>
    parseRequest({
      ...request,
      get params() {
        read = true;
        return input;
      },
    }),
  ).toThrow('INVALID');
  expect(read).toBe(false);
});
