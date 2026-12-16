import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'vitest';
import { watchWorkbench } from './bidi.ts';

// A plain echo fixture, with no project, signing material or product service.
// It deliberately labels a second delivery as denied, so both directions
// of the test observer can be checked independently of browser retries.
async function echo() {
  const seen = new Set<string>();
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const part of req) chunks.push(part);
      const { request } = JSON.parse(Buffer.concat(chunks).toString());
      if (seen.has(request)) {
        res.end(JSON.stringify({ request, ok: false, error: 'DENIED', accepted: 'unknown' }));
      } else {
        seen.add(request);
        res.end(JSON.stringify({ request, ok: true }));
      }
    } catch {
      res.writeHead(400).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  return {
    origin,
    send(request: string, { source = origin, path = '/workbench/v1', proof = 'fixture', value = 1 } = {}) {
      return fetch(origin + path, {
        method: 'POST',
        headers: { origin: source, 'x-omni-proof': proof, connection: 'close' },
        body: JSON.stringify({ request, value }),
      });
    },
    async close() {
      const closed = once(server, 'close');
      server.close();
      await closed;
    },
  };
}

test('Firefox observation stays within one temporary workbench and unsubscribes on close', async () => {
  const primary = await echo();
  const peer = await echo();
  const seen: unknown[] = [];
  const observe = () => {};
  for (const invalid of ['http://localhost:3100', 'http://127.0.0.1', primary.origin + '/path']) {
    assert.throws(() => watchWorkbench(invalid, observe));
  }
  const watcher = watchWorkbench(primary.origin, ({ packet }) => {
    seen.push(packet);
  });
  try {
    await primary.send('wrong-origin', { source: peer.origin });
    await primary.send('other', { path: '/other' });
    await peer.send('peer');
    await primary.send('one');
    watcher.close();
    await primary.send('closed');
    assert.deepEqual(seen, [{ request: 'one', value: 1 }]);
  } finally {
    watcher.close();
    await Promise.all([primary.close(), peer.close()]);
  }
});

test('BiDi keeps both dropped replies, counts only byte-identical repetitions and detects changed input', async () => {
  const gateway = await echo();
  const lost: boolean[] = [];
  const replies: unknown[] = [];
  const watcher = watchWorkbench(gateway.origin, ({ drop }) => {
    drop(
      (reply) => replies.push(reply),
      (closed) => lost.push(closed),
    );
  });
  try {
    await assert.rejects(gateway.send('one'));
    await assert.rejects(gateway.send('two'));
    assert.equal((await gateway.send('one', { proof: 'other' })).status, 400);
    assert.equal((await gateway.send('two', { value: 2 })).status, 400);
    assert.equal(watcher.repeats.length, 0);
    for (const request of ['one', 'two']) {
      const response = await gateway.send(request);
      assert.deepEqual(await response.json(), { request, ok: false, accepted: 'unknown', error: 'DENIED' });
    }
    assert.deepEqual(lost, [true, true]);
    assert.deepEqual(replies, [
      { request: 'one', ok: true },
      { request: 'two', ok: true },
    ]);
    assert.deepEqual(
      watcher.repeats,
      Array(2).fill({ samePacket: true, accepted: 'unknown', error: 'DENIED' }),
    );
  } finally {
    watcher.close();
    await gateway.close();
  }
});
