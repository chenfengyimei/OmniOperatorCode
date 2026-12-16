// Test assembly only. Firefox BiDi omits POST bodies in Playwright 1.61.
// Correlate the browser's actual replies with this disposable gateway at its
// own loopback port. Never proxy, sign or repeat a request.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { setTimeout as delay } from 'node:timers/promises';

export function bidiFaults(origin, reads) {
  const url = new URL(origin);
  assert(url.hostname === '127.0.0.1' && url.protocol === 'http:' && url.port);
  const incoming = channel('http.server.request.start');
  const actions = new Map();
  const targets = new Map();
  const dropped = Promise.withResolvers();
  const repeats = [];
  let original;
  let select;
  function capture({ request: req, response: res }) {
    if (
      req.socket.localPort !== Number(url.port) ||
      req.socket.remoteAddress !== '127.0.0.1' ||
      req.method !== 'POST' ||
      req.url !== '/workbench/v1' ||
      req.headers.origin !== origin ||
      req.headers.host !== url.host ||
      !(Number(req.headers['content-length']) <= 65536)
    )
      return;
    const read = req[Symbol.asyncIterator].bind(req);
    req[Symbol.asyncIterator] = async function* () {
      const chunks = [];
      for await (const part of { [Symbol.asyncIterator]: read }) chunks.push(part);
      const packet = Buffer.concat(chunks);
      const { request, body } = JSON.parse(packet);
      if (reads) {
        // Only the read-only recovery fixture uses this path. Hold either the
        // original delivery or its JSON reply, never issue another request.
        if (body.key) {
          reads.failed(true);
          throw Error('Unexpected write');
        }
        if (['recent', 'lookup', 'ticket'].includes(body.action)) {
          actions.set(request, body.action);
          targets.set(request, body.intent ?? body.after ?? body.ticket);
          const change = await reads.select(body);
          if (change) {
            const end = res.end;
            res.end = function (data, ...args) {
              const send = async () => {
                const reply = JSON.parse(data);
                assert(reply.request === request && reply.ok);
                await change(reply);
                end.call(this, JSON.stringify(reply), ...args);
              };
              void send().catch(() => {
                reads.failed(false);
                this.destroy();
              });
              return this;
            };
          }
        }
        yield* chunks;
        return;
      }
      if (['save', 'create', 'lookup'].includes(body.action)) actions.set(request, body.action);
      const fingerprint = () =>
        createHash('sha256').update(req.headers['x-omni-proof']).update(packet).digest('hex');
      // Some browsers transparently repeat a POST when a reused connection
      // closes before the headers. Let the gateway handle only the identical
      // envelope. A new request must still be counted by the UI trial.
      if (original && request === original.request) {
        assert(fingerprint() === original.digest, 'Changed signed packet reused a request ID');
        const end = res.end;
        res.end = function (data, ...args) {
          const reply = JSON.parse(data);
          assert(reply.request === request && !reply.ok);
          repeats.push({ samePacket: true, accepted: reply.accepted, error: reply.error });
          return end.call(this, data, ...args);
        };
        yield* chunks;
        return;
      }
      const cut = select?.(body);
      if (cut) {
        if (cut === 'unknown') {
          const writeHead = res.writeHead;
          res.writeHead = function (status, ...args) {
            assert.equal(status, 200);
            return writeHead.call(this, 409, ...args);
          };
        }
        const end = res.end;
        res.end = function (data, ...args) {
          const reply = JSON.parse(data);
          if (cut === 'refuse') {
            // No bytes were delivered to the decoder. The synthetic reply
            // supplies the correlation ID that the decoder never received.
            assert.equal(reply.accepted, 'no');
            assert.equal(reply.error, 'UNAVAILABLE');
            return end.call(this, JSON.stringify({ ...reply, request }), ...args);
          }
          assert.equal(reply.request, request);
          if (cut === 'unknown') {
            assert.equal(reply.ok, true);
            return end.call(
              this,
              JSON.stringify({ ok: false, request, error: 'BUDGET', accepted: 'unknown' }),
              ...args,
            );
          }
          original = { request, digest: fingerprint() };
          this.once('close', () => dropped.resolve(!this.writableFinished && body.key));
          cut(reply);
          this.destroy();
          return this;
        };
        if (cut === 'refuse') throw Error('UNAVAILABLE');
      }
      yield* chunks;
    };
  }
  incoming.subscribe(capture);
  return {
    repeats,
    async waitForLoss() {
      const key = await Promise.race([dropped.promise, delay(9000, undefined, { ref: false })]);
      assert(key, 'Expected the original connection to close without a complete reply');
      return key;
    },
    arm(plan) {
      select = plan;
    },
    async matches(response, action, target) {
      const { request } = await response.json();
      return actions.get(request) === action && (target === undefined || targets.get(request) === target);
    },
    close() {
      incoming.unsubscribe(capture);
      actions.clear();
      targets.clear();
    },
  };
}

// BiDi delivers the original signed packet to our test gateway. Other
// Playwright engines can intercept it directly. The fault plan is shared.
export async function recoveryReads(ctx, origin, moz, select, failed) {
  async function visit(route) {
    const req = route.request();
    assert.equal(new URL(req.url()).origin, origin);
    if (moz || req.method() !== 'POST') return route.continue();
    const { body } = req.postDataJSON();
    if (body.key) {
      failed(true);
      return route.abort();
    }
    const change = await select(body);
    if (!change) return route.continue();
    const res = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 7000 });
    try {
      const data = await res.json();
      assert(data.ok);
      await change(data);
      return await route.fulfill({ json: data });
    } finally {
      await res.dispose();
    }
  }
  await ctx.route('**/*', (route) =>
    visit(route).catch(async () => {
      failed(false);
      await route.abort().catch(() => {});
    }),
  );
  const bidi = moz && bidiFaults(origin, { select, failed });
  return {
    matches(response, action, target) {
      if (response.request().method() !== 'POST') return false;
      if (bidi) return bidi.matches(response, action, target);
      const { body } = response.request().postDataJSON();
      return (
        body.action === action &&
        (target === undefined || (body.intent ?? body.after ?? body.ticket) === target)
      );
    },
    close() {
      if (bidi) bidi.close();
    },
  };
}
