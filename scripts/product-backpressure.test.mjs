// Opt-in, finite SSE exercise for a packaged API and a private SQLite journal.
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const kit = realpathSync(process.argv[2]);
const moduleURL = (name) =>
  pathToFileURL(join(kit, 'lib/node_modules/@omnioperator', name, 'dist/index.js')).href;
const { startApi } = await import(moduleURL('product-api'));
const { openJournal } = await import(moduleURL('product-store'));
const temp = mkdtempSync(join(tmpdir(), 'product-cursor-'));
const path = join(temp, 'journal.sqlite');
const total = 1024,
  project = 'backpressure';
let db,
  api,
  cursor = 0,
  connections = 0,
  pages = 0;
async function open() {
  db = openJournal(path, project);
  api = await startApi(project, 20, async ({ method, params }) => {
    assert.equal(method, 'events.list');
    assert.equal(params.project, project);
    assert.equal(params.limit, 32);
    pages++;
    return db.page(params.after, params.limit);
  });
}
try {
  await open();
  db.atomic(() => {
    for (let n = 1; n <= total; n++) {
      db.event({ kind: `stream.${'a'.repeat(226)}`, subject: 'test', revision: n, text: 'private-message' });
    }
  });
  while (cursor < total) {
    const start = cursor;
    const r = await fetch(`${api.info.url}/events`, {
      headers: { Authorization: `Bearer ${api.token}`, 'Last-Event-ID': String(cursor) },
      signal: AbortSignal.timeout(4000),
    });
    assert.equal(r.status, 200);
    connections++;
    const reader = r.body.getReader();
    // Withhold consumption, then drain until the server closes or we
    // reach the final durable event. Resume on the last complete frame.
    await delay(40);
    const decoder = new TextDecoder();
    let tail = '';
    while (cursor < total) {
      const { value, done } = await reader.read();
      if (done) break;
      tail += decoder.decode(value, { stream: true });
      const frames = tail.split('\n\n');
      tail = frames.pop();
      for (const frame of frames) {
        if (frame.startsWith(':')) continue;
        const [id, type, line] = frame.split('\n');
        assert.equal(type, 'event: update');
        assert.equal(id, `id: ${cursor + 1}`);
        assert(line.startsWith('data: '));
        const data = JSON.parse(line.slice(6));
        assert.equal(data.sequence, cursor + 1);
        assert.equal(data.revision, data.sequence);
        assert(!('text' in data));
        cursor++;
      }
    }
    await reader.cancel();
    assert.equal(tail, '');
    assert(cursor > start && cursor <= total);
    if (connections === 1) {
      assert(cursor < total && pages <= Math.ceil(cursor / 32) + 1, 'slow stream must stop paging');
      api.close();
      db.close();
      await open();
      assert.equal(db.cursor(), total);
    }
  }
  assert(connections >= 2);
  console.log(
    JSON.stringify({
      platform: process.platform,
      connections,
      pages,
      events: cursor,
      contiguous: true,
      reopened: true,
    }),
  );
} finally {
  api?.close();
  db?.close();
  rmSync(temp, { force: true, recursive: true, maxRetries: 4 });
}
