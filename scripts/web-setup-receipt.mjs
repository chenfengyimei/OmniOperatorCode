// Disposable browser fixtures only. Forward the real setup once, then lose
// its response. No approval or successful receipt is manufactured here.
import assert from 'node:assert/strict';

export async function loseSetupReply(page, mismatch = false) {
  let key,
    reads = 0,
    restored = false;
  const routeSetup = async (route) => {
    const { body, request } = route.request().postDataJSON();
    if (body.action === 'prepareBuild') {
      assert(!key, 'Automatic setup must not be submitted twice');
      key = body.key;
      const result = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
      assert((await result.json()).ok);
      await result.dispose();
      return route.abort();
    }
    if (body.action === 'lookup' && key && body.intent === key) {
      reads++;
      if (!mismatch && reads <= 3)
        return route.fulfill({
          status: 503,
          json: { request, ok: false, accepted: 'no', error: 'UNAVAILABLE' },
        });
      const result = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
      const reply = await result.json();
      assert.equal(reply.result.intent.state, 'accepted');
      assert.equal(reply.result.intent.key, key);
      if (mismatch && reads === 1) reply.result.intent.hash = '0'.repeat(64);
      else restored = true;
      await result.dispose();
      return route.fulfill({ json: reply });
    }
    if (['create', 'submit'].includes(body.action)) assert(restored, 'Sent before setup was confirmed');
    return route.continue();
  };
  // A failed route callback must not escape Playwright's event emitter
  // and skip normal gateway, browser and disposable profile cleanup.
  let failure;
  const handle = (route) =>
    routeSetup(route).catch((error) => {
      failure ??= error;
      console.error('Setup recovery fixture', error.message);
      return route.abort().catch(() => {});
    });
  await page.route('**/workbench/v1', handle);
  return async () => {
    await page.unroute('**/workbench/v1', handle);
    if (failure) throw failure;
    assert(restored);
    assert.equal(reads, mismatch ? 2 : 4);
    console.log('Setup recovered by original key after', reads, 'lookups, one write');
  };
}
