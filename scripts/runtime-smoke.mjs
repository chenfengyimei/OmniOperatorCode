import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { performance } from 'node:perf_hooks';
const guard = registerHooks({
  resolve(id, context, next) {
    if (
      id.startsWith('@omnioperator/') &&
      !id.startsWith('@omnioperator/rt-') &&
      id !== '@omnioperator/protocols'
    )
      throw Error('Unexpected integration dependency');
    return next(id, context);
  },
});
const { createRuntime } = await import('@omnioperator/rt-composition');
const { gateway } = await import('@omnioperator/rt-gateway');
const { defaults } = await import('@omnioperator/rt-budget');
const { context } = await import('@omnioperator/rt-context');
const buildContext = [];
const history = Array.from({ length: 64 }, (_, i) => ({
  runId: String(i),
  message: { role: i % 2 ? 'assistant' : 'user', content: 'Synthetic context ' + i },
}));
const elapsed = [],
  first = [],
  release = [],
  steps = [];
const before = process.memoryUsage().rss;
let tokens = 0;
for (let i = 0; i < 9; i++) {
  const started = performance.now();
  await context({
    system: 'Rules',
    runId: '63',
    step: 1,
    model: 'offline',
    history,
    tools: [],
    available: 4096,
  });
  buildContext.push(performance.now() - started);
  const begin = performance.now();
  const host = createRuntime({ memory: true });
  try {
    const source = {
      model: 'offline',
      async *stream() {
        first.push(performance.now() - begin);
        yield { kind: 'text', text: 'ok' };
        yield { kind: 'end', finish: 'stop' };
        yield { kind: 'usage', usage: { input: 7, output: 1, cached: 0, reasoning: 0 } };
        yield { kind: 'done' };
      },
    };
    const agent = await host.createAgent({
      id: 'demo',
      identity: { principalId: 'test', spaceId: 'local' },
      config: {
        definition: { id: 'demo', revision: 1, system: 'Reply once.', tools: [], model: source.model },
        limits: defaults,
        price: { revision: 1, input: 0, cached: 0, output: 0 },
      },
      gateway: gateway(source, { binding: 'local', allow: () => true }),
      bindings: [],
    });
    const s = agent.openSession();
    const start = performance.now();
    const run = await s.inspect(s.submit('Synthetic input'));
    assert.equal(run.answer, 'ok');
    steps.push(performance.now() - start);
    tokens += run.usage.tokens;
    elapsed.push(performance.now() - begin);
    const closing = performance.now();
    await s.close();
    await agent.close();
    await host.close();
    release.push(performance.now() - closing);
  } finally {
    await host.close();
  }
}
guard.deregister();
function pct(values) {
  values.sort((a, b) => a - b);
  return [0.5, 0.95, 0.99].map((p) => Number(values[Math.ceil(p * values.length) - 1].toFixed(3)));
}
console.log(
  JSON.stringify({
    sessions: elapsed.length,
    model: 'offline',
    tokens,
    ms: ['P50', 'P95', 'P99'],
    context64: pct(buildContext),
    first: pct(first),
    step: pct(steps),
    total: pct(elapsed),
    close: pct(release),
    rssBefore: before,
    rssAfter: process.memoryUsage().rss,
  }),
);
