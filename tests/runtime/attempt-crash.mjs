// Test child only. Exit without calling close at one durable model boundary.
import { randomUUID } from 'node:crypto';
import { RuntimeFault } from '@omnioperator/rt-contracts';
import { RateRejection } from '@omnioperator/rt-contracts/rejection-v1';
import { Feed } from '@omnioperator/rt-events';
import { gateway } from '@omnioperator/rt-gateway';
import { Runner } from '@omnioperator/rt-loop';
import { sqlite } from '@omnioperator/rt-persistence';
import { checkpoint } from '@omnioperator/rt-recovery';
import { Book, fresh } from '@omnioperator/rt-session';
import { Catalog } from '@omnioperator/rt-tools';
import { answer, calls, definition, limits, mock, price, session } from './fixtures.ts';
import { clock } from './runner.ts';

const [, , directory, scenario, steps] = process.argv;
const db = sqlite(directory);
db.create(fresh(session, 'bind'));
const feed = new Feed((after, n) => db.events(session.id, after, n));
const book = new Book(
  {
    ...db,
    commit(data, revision, events) {
      db.commit(data, revision, events);
      if (data.runs.at(-1)?.view.turnId !== 'next') return;
      if (events.some((e) => e.kind === 'usage')) process.exit(73);
    },
  },
  session,
  clock.now,
  () => feed.notify(),
);
const model = mock((request) => {
  if (request.messages.at(-1)?.content === 'a'.repeat(480)) return answer('original');
  if (scenario.endsWith('-backoff')) throw new RateRejection('transient');
  if (request.messages[0]?.content.startsWith('Summarize')) {
    if (scenario === 'summary-sent') process.exit(73);
    if (scenario === 'summary-done') return answer('project facts');
    if (scenario === 'summary-refused') throw new RateRejection('quota');
    throw Error('Unexpected summary');
  }
  if (scenario === 'decision-failed') throw new RuntimeFault('UNAVAILABLE');
  if (scenario === 'decision-refused') throw new RateRejection('unclassified');
  if (scenario === 'decision-denied') return calls('not_allowed');
  throw Error('Unexpected decision');
});
const runner = new Runner({
  book,
  feed,
  clock,
  gateway: gateway(model, { binding: 'test', allow: () => true }),
  id: randomUUID,
  config: { definition, limits: { ...limits, output: 128, window: 1200, steps: Number(steps) }, price },
  catalog: new Catalog([]),
  summarize: scenario.startsWith('summary'),
  checkpoint: (d, r, emit) => checkpoint(d, r, randomUUID(), emit),
});
runner.submit('a'.repeat(480), 'original');
await runner.idle();
runner.submit('b'.repeat(460), 'next');
await runner.idle();
throw Error('The expected crash boundary was not reached');
