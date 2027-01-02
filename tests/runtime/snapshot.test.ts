import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { Journal } from '@omnioperator/rt-contracts';
import { callFacts, verifyFacts } from '@omnioperator/rt-contracts/facts-v1';
import { memory, sqlite } from '@omnioperator/rt-persistence';
import { answer, calls, event, fixtures, mock, port, session } from './fixtures.ts';
import { fixture } from './runner.ts';

function records(data: Journal) {
  const run = data.runs[0];
  const intent = run?.intents[0];
  const fact = run && callFacts(run)?.[0];
  const attempt = run?.attempts[0];
  const charge = run?.charges[0];
  const message = data.history.find((h) => h.message.calls)?.message;
  const call = message?.calls?.[0];
  const audit = data.audit[0];
  const checkpoint = data.checkpoints[0];
  if (
    !run ||
    !intent?.result ||
    !fact ||
    !attempt ||
    !charge?.usage ||
    !message ||
    !call ||
    !audit ||
    !checkpoint
  )
    throw Error('missing settled history');
  return {
    run,
    intent,
    result: intent.result,
    fact,
    attempt,
    charge,
    usage: charge.usage,
    message,
    call,
    audit,
    checkpoint,
  };
}

test.each(['memory', 'sqlite'])(
  '%s keeps approved snapshots private and rechecks edited history',
  async (mode) => {
    const directory = mkdtempSync(join(tmpdir(), 'rt-snapshot-'));
    const store = mode === 'memory' ? memory() : sqlite(directory);
    const plan = [calls('read'), answer()];
    const f = fixture(
      mock(() => plan.shift() ?? answer()),
      port,
      {},
      false,
      ['read'],
      undefined,
      {},
      false,
      store,
    );
    try {
      const id = f.runner.submit('read');
      await f.runner.idle();
      expect(f.run(id).view.state).toBe('completed');
      const saved = f.book.change((data, emit) => {
        data.checkpoints.push({ ...fixtures.rt13, runId: id });
        emit(id, 'checkpoint');
        return data;
      });
      const before = f.book.read();
      const originalEvents = store.events(session.id, 0, 1024);
      expect(saved).toEqual(before);
      for (const copy of [saved, f.book.read()]) {
        const row = records(copy);
        row.call.arguments = 'changed';
        row.result.status = 'failed';
        row.fact.step++;
        row.usage.input++;
        row.attempt.step++;
        row.audit.step++;
        row.checkpoint.step++;
        copy.session.owner.principalId = 'another';
      }
      const listed = store.list()[0],
        first = store.events(session.id, 0, 1)[0];
      if (!listed || !first) throw Error();
      listed.owner.principalId = 'another';
      first.step++;
      expect(f.book.read()).toEqual(before);
      expect(store.events(session.id, 0, 1024)).toEqual(originalEvents);

      let accessed = false;
      const getter = {
        enumerable: true,
        get() {
          accessed = true;
          return 'ok';
        },
      };
      const faults: ((d: Journal, row: ReturnType<typeof records>) => void)[] = [
        (_, r) => Object.assign(r.call, { name: '' }),
        (_, r) => Object.assign(r.result, { callId: 'other' }),
        (_, r) => Object.assign(r.attempt, { step: r.attempt.step + 1 }),
        (_, r) => Object.assign(r.charge, { status: 'reserved' }),
        (_, r) => Object.assign(r.usage, { input: -1 }),
        (_, r) => Object.assign(r.fact, { argumentBytes: r.fact.argumentBytes + 1 }),
        (_, r) => Object.assign(r.checkpoint, { digest: 'invalid' }),
        (_, r) => Object.assign(r.audit, { step: -0 }),
        (_, r) => Object.assign(r.message, { callId: 'invalid' }),
        (_, r) => Object.defineProperty(r.intent.call, 'name', getter),
        (_, r) => Object.defineProperty(r.fact, 'hidden', { value: true }),
        (_, r) => Object.defineProperty(r.attempt, Symbol('extra'), { value: true }),
        (_, r) => Object.setPrototypeOf(r.charge, { other: 1 }),
        (_, r) => Object.defineProperty(r.run.attempts, '0', getter),
        (d) => Reflect.deleteProperty(d.audit, '0'),
        (d) => Object.defineProperty(d, 'session', getter),
        (d) => Object.defineProperty(d.session, 'id', getter),
        (d) => Object.assign(d, { history: new Proxy(d.history, {}) }),
        (d) => {
          Object.assign(d, {
            toJSON: () => {
              accessed = true;
              return {};
            },
          });
        },
      ];
      for (const mutate of faults) {
        const next = f.book.read();
        const revision = next.session.revision++;
        const tail = [{ ...event, runId: id, seq: ++next.seq }];
        mutate(next, records(next));
        expect(() => store.commit(next, revision, tail)).toThrow();
        expect(accessed).toBe(false);
        expect(f.book.read()).toEqual(before);
        expect(store.events(session.id, 0, 1024)).toEqual(originalEvents);
      }

      const old = records(f.book.read());
      verifyFacts(old.run);
      old.intent.call.id = 'different';
      expect(() => verifyFacts(old.run)).toThrow('CORRUPT');
      old.intent.call.id = old.result.callId;
      verifyFacts(old.run);
      old.run.view.id = 'another';
      expect(() => verifyFacts(old.run)).toThrow('CORRUPT');

      // A legitimate change after multiple failed transactions must survive
      // even when the number of fields and the message length stay the same.
      f.book.change((d, emit) => {
        const first = d.history[0];
        if (!first) throw Error();
        first.message.content = 'next';
        emit(id, 'message');
      });
      const after = f.book.read();
      expect(after.history[0]?.message.content).toBe('next');
      expect(after.seq).toBe(before.seq + 1);
      if (mode === 'sqlite') {
        await f.close();
        const reopened = sqlite(directory);
        try {
          expect(reopened.read(session.id)).toEqual(after);
          expect(reopened.events(session.id, before.seq, 1)).toMatchObject([{ seq: after.seq }]);
        } finally {
          reopened.close();
        }
      }
    } finally {
      await f.close();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
