// Short opt-in TLS fault suite. Uses a fresh loopback certificate per endpoint.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openJournal } from '@omnioperator/product-store';
import { httpsSettings, projectMcp } from '../product/composition/dist/mcp.js';
import { httpsFixture } from '../tests/product/https-fixture.ts';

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
  for (const mode of ['normal', 'redirect', 'wait', 'cancel', 'disconnect', 'wrong-tool', 'wrong-pin']) {
    const service = await httpsFixture(dir, mode === 'cancel' ? 'wait' : mode);
    const controller = new AbortController();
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
      const invoke = (req = message, signal = controller.signal) =>
        projectMcp(
          req,
          { https: route, extensions: [{ id: 'echo', revision: 1, kind: 'https' }] },
          db,
          mode,
          () => allowed,
          signal,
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
        if (mode === 'wait' || mode === 'cancel') {
          await Promise.race([
            service.waiting,
            delay(3000, undefined, { ref: false }).then(() => {
              throw Error('call not observed');
            }),
          ]);
          if (mode === 'cancel') controller.abort();
          else allowed = false;
          assert(await Promise.race([service.disconnected, delay(1500, false, { ref: false })]));
        }
        await rejection;
        allowed = true;
        assert.equal(db.need('https-mcp', mode).state, 'pending');
      }
      const seen = [...service.seen];
      const original = db.need('https-mcp', mode);
      for (let boot = 0; boot < 2; boot++) {
        db.close();
        db = openJournal(path, 'tls');
        assert.deepEqual(db.need('https-mcp', mode), original);
        // A new caller with a live signal must still hit the original intent.
        await assert.rejects(invoke(message, new AbortController().signal), /REVIEW/);
        assert.deepEqual(service.seen, seen);
        assert.deepEqual(db.need('https-mcp', mode), original);
      }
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
