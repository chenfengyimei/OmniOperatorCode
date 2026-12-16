// Test assembly only. Firefox BiDi omits POST bodies in Playwright 1.61.
// Correlate the browser's actual replies with this disposable gateway at its
// own loopback port. Never proxy, sign or repeat a request.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { watchWorkbench } from '../tests/web/bidi.ts';

export function bidiFaults(origin, reads) {
  const actions = new Map();
  const targets = new Map();
  const dropped = Promise.withResolvers();
  let select;
  const watcher = watchWorkbench(origin, async ({ packet, response: res, drop }) => {
    const { request, body } = packet;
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
      return;
    }
    if (['save', 'create', 'lookup'].includes(body.action)) actions.set(request, body.action);
    const cut = select?.(body);
    if (cut) {
      if (typeof cut === 'function') {
        drop(cut, (lost) => dropped.resolve(lost && body.key));
        return;
      }
      assert(cut === 'refuse' || cut === 'unknown');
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
      };
      if (cut === 'refuse') throw Error('UNAVAILABLE');
    }
  });
  return {
    repeats: watcher.repeats,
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
      watcher.close();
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
