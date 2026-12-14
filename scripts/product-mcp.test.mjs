// Short opt-in TLS fault suite. Uses a fresh loopback certificate per endpoint.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { httpsFixture } from '../tests/product/https-fixture.ts';
import { projectMcp, httpsSettings } from '../product/composition/dist/mcp.js';
import { openJournal } from '@omnioperator/product-store';
const dir = mkdtempSync(join(tmpdir(), 'product-https-'));
const path = join(dir, 'state.sqlite');
let db = openJournal(path, 'tls');
const receipt = { status: 'ok', digest: '2'.repeat(64), untrustedData: 'hello' };
const message = {
  messages: [
    { role: 'assistant', calls: [{ id: 'a', name: 'mcp_query', arguments: '{"value":"hello"}' }] },
    { role: 'tool', callId: 'a', content: JSON.stringify(receipt) },
  ],
};
try {
  for (const mode of ['normal', 'redirect', 'wait', 'disconnect', 'wrong-tool', 'wrong-pin']) {
    const service = await httpsFixture(dir, mode);
    let allowed = true;
    try {
      let route = service.route;
      for (const bad of [
        { ca: route.ca + 'private' },
        { endpoint: route.endpoint + '/other' },
        { endpoint: route.endpoint.replace('https:', 'http:') },
        { token: 'extra' },
        { value: 'different target' },
      ])
        assert.throws(() => httpsSettings({ ...route, ...bad }));
      if (mode === 'wrong-tool') route = { ...route, descriptor: 'a'.repeat(64) };
      if (mode === 'wrong-pin') {
        const other = await httpsFixture(dir);
        other.close();
        route = { ...route, ca: other.route.ca };
      }
      db.atomic(() => db.put('approval', mode, { expires: Date.now() + 15000 }));
      const invoke = (req = message) =>
        projectMcp(
          req,
          { https: route, extensions: [{ id: 'echo', revision: 1, kind: 'https' }] },
          db,
          mode,
          () => allowed,
          new AbortController().signal,
        );
      for (const wrong of [
        { digest: '' },
        { effect: 'unknown' },
        { untrustedData: 'bad' },
        { status: 'denied' },
      ]) {
        const bad = structuredClone(message);
        bad.messages[1].content = JSON.stringify({ ...receipt, ...wrong });
        await assert.rejects(invoke(bad), /DENIED/);
      }
      assert(!db.get('https-mcp', mode));
      assert.deepEqual(service.seen, []);
      if (mode === 'normal') {
        const result = await invoke();
        assert.equal(JSON.parse(result.messages[1].content).untrustedData, 'verified-hello');
        assert.equal(db.need('https-mcp', mode).state, 'completed');
        assert(!JSON.stringify(db.need('https-mcp', mode)).includes('hello'));
      } else {
        const rejection = assert.rejects(invoke(), /REVIEW/);
        if (mode === 'wait') {
          for (let i = 0; i < 100 && !service.seen.includes('tools/call'); i++) await delay(10);
          allowed = false;
        }
        await rejection;
        allowed = true;
        assert.equal(db.need('https-mcp', mode).state, 'pending');
      }
      db.close();
      db = openJournal(path, 'tls');
      const seen = [...service.seen];
      await assert.rejects(invoke(), /REVIEW/);
      assert.deepEqual(service.seen, seen);
      assert.equal(seen.filter((x) => x === 'tools/call').length, mode.startsWith('wrong-') ? 0 : 1);
      console.log(mode, 'passed');
    } finally {
      service.close();
    }
  }
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
