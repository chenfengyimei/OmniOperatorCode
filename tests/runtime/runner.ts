import { Runner } from '@omnioperator/rt-loop';
import { Book, fresh, get } from '@omnioperator/rt-session';
import { memory } from '@omnioperator/rt-persistence';
import { Feed } from '@omnioperator/rt-events';
import { gateway } from '@omnioperator/rt-gateway';
import { Catalog } from '@omnioperator/rt-tools';
import type { ModelSource, ToolPort, Limits, Clock } from '@omnioperator/rt-contracts';
import { definition, limits, price, session, port, tool } from './fixtures.ts';
export const clock: Clock = {
  now: Date.now,
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};
export function fixture(
  source: ModelSource,
  client: ToolPort = port,
  overrides: Partial<Limits> = {},
  requireToolUse: boolean | 'final' = false,
  toolNames: string[] = ['read'],
  requiredTools?: string[],
  parameters: Record<string, string> = {},
  continueOnLimit = false,
  store = memory(),
) {
  if (!store.read(session.id)) store.create(fresh(session, 'bind'));
  const feed = new Feed((after, n) => store.events(session.id, after, n));
  const book = new Book(store, session, clock.now, () => feed.notify());
  let count = 0;
  const runner = new Runner({
    book,
    feed,
    clock,
    gateway: gateway(source, { binding: 'fixture', allow: () => true }),
    id: () => String(++count),
    config: {
      definition: { ...definition, tools: toolNames },
      limits: { ...limits, ...overrides },
      ...(continueOnLimit ? { continueOnLimit: true } : {}),
      price,
      ...(requireToolUse === 'final' ? { requireFinalTool: true } : {}),
      ...(requireToolUse
        ? { requireToolUse: true, ...(requiredTools ? { requiredTools } : { requiredTool: 'read' }) }
        : {}),
    },
    catalog: new Catalog(
      toolNames.map((name) => ({
        spec: { ...tool, name, parameters: parameters[name] ?? tool.parameters },
        workspace: 'w',
        identity: 'test',
        mode: 'read' as const,
        port: client,
      })),
    ),
    checkpoint: () => ({
      id: 'c',
      runId: 'r',
      step: 1,
      seq: 1,
      generation: 1,
      count: 1,
      digest: 'a'.repeat(64),
    }),
  });
  return {
    runner,
    book,
    feed,
    run: (id: string) => get(book.read(), id),
    async close() {
      await runner.close();
      feed.close();
      store.close();
    },
  };
}
