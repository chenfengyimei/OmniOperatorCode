// Test transport only. Never emit a Playwright exception from a signed read.
import assert from 'node:assert/strict';

// Count until handoff to the browser. A new long poll can begin while
// Playwright is still disposing the previous reply. Each route releases only
// its own slot, even if fetch failed before returning a response.
export function trackReads(stream) {
  const pending = new Set();
  return async (after, read, handle) => {
    const slot = { after, start: performance.now() };
    if (pending.size) {
      stream.overlaps++;
      const prior = pending.values().next().value;
      stream.firstOverlap ??= {
        pending: pending.size,
        sameCursor: prior.after === after,
        elapsedMs: Math.round(slot.start - prior.start),
        batches: stream.batches,
        breaks: stream.breaks,
      };
    }
    pending.add(slot);
    const done = () => pending.delete(slot);
    let reply;
    try {
      reply = await read();
      return await handle(reply, done);
    } finally {
      done();
      await reply?.dispose();
    }
  };
}

export function probeRoutes(errors) {
  const readers = new WeakMap();
  function observe(page, handle) {
    assert(!readers.has(page));
    readers.set(page, { handle, pending: new Set() });
  }
  async function finish(page) {
    const reader = readers.get(page);
    readers.delete(page);
    if (reader) await Promise.all(reader.pending);
  }
  // Use one handler per context. Detaching a page route during an outstanding
  // fetch can also send its request through a second, fallback context route.
  function routeFor(page, origin) {
    return async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        errors.push('unexpected origin');
        return route.abort().catch(() => errors.push('route closed'));
      }
      const reader = url.pathname === '/workbench/v1' && readers.get(page);
      if (!reader) return route.continue().catch(() => errors.push('route closed'));
      const task = Promise.resolve()
        .then(() => reader.handle(route))
        .catch(async () => {
          errors.push('intercepted read failed');
          await route.abort().catch(() => errors.push('route closed'));
        });
      reader.pending.add(task);
      try {
        await task;
      } finally {
        reader.pending.delete(task);
      }
    };
  }
  return { observe, finish, routeFor };
}

// Date.now() readings are integral milliseconds. Account for one tick at
// either endpoint, keeping the unadjusted observations for inspection.
export function clockBounds(samples) {
  const low = Math.max(...samples.map(([a]) => a));
  const high = Math.min(...samples.map(([, b]) => b));
  assert(
    samples.length === 5 &&
      samples.every(([a, b]) => a <= b) &&
      low - 2 <= high + 2 &&
      low <= 3 &&
      high >= -3,
    'Check the local browser clock',
  );
  return { samples, low: low - 2, high: high + 2 };
}
