import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digest, openJournal } from '@omnioperator/product-store';
import { workerPageSize } from '@omnioperator/wb-contracts';
import { observeMessages } from '../product/composition/dist/worker-thread.js';
import { readWorkerStep, terminalCalls } from '../product/composition/dist/worker-steps.js';
import { saveMessages, storedMessages, workerPage } from '../product/composition/dist/worker-pages.js';
import { projectReply } from '../services/web/dist/projection.js';

const source = 'backend/app.js';
const companion = 'backend/app.test.js';
const files = [companion, source];
const project = 'project';
const run = 'run';
const session = 'session';
const thread = {
  project,
  run,
  session,
  trust: 1,
  generation: 1,
  cursor: 1,
  input: 'check',
  mode: 'build',
  state: 'running',
  created: 1,
  files: [],
  developer: { assignment: null, report: null },
  reviewer: null,
  operations: [],
};

for (const shell of ['bash', 'powershell']) {
  test(shell + ' requested, returned, historical and downgraded through the same bound call', () => {
    const db = openJournal(':memory:', project);
    try {
      const spec = { project, files, writable: [source], diagnostic: shell + '-v1' };
      db.atomic(() => db.put('disclosure', run, { spec }));
      const observe = observeMessages(db, run, files);
      const args = JSON.stringify({ command: 'node -', cwd: 'backend', stdin: 'private-string' });
      const invoke = (name, owner) =>
        observe(
          'developer',
          { messages: [] },
          [
            { kind: 'call', index: 0, name, id: 'id', arguments: args },
            { kind: 'end', finish: 'tool_calls' },
            { kind: 'done' },
          ],
          owner,
        );
      const stored = () => storedMessages(db, run);
      const list = () => terminalCalls(db, run, stored(), 0, true);
      const detail = () => readWorkerStep(db, { ...thread, calls: stored().calls }, 1);
      invoke('bash');
      assert.equal(list()[0].shell, shell);
      assert.equal(list()[0].file, source);
      assert.equal(detail().status, 'requested');
      assert.equal(detail().exit, null);
      assert.equal(detail().command, null);
      const response = {
        candidate: 'a'.repeat(64),
        kind: 'bash',
        status: 'failed',
        exit: 7,
        output: 'private-output',
        truncated: false,
      };
      observe('developer', {
        messages: [
          { role: 'assistant', calls: [{ id: 'id', name: 'bash', arguments: args }] },
          {
            role: 'tool',
            callId: 'id',
            content: JSON.stringify({
              callId: 'id',
              status: 'ok',
              effect: 'none',
              untrustedData: JSON.stringify(response),
            }),
          },
        ],
      });
      invoke('unknown');
      assert.equal(list()[1].shell, undefined);
      assert.equal(detail().exit, 7);
      assert.equal(detail().status, 'returned');
      assert.match(detail().command, /cwd="backend".*stdin=…\nnode -/);
      assert.doesNotMatch(JSON.stringify([stored(), db.need('worker-steps', run)]), /private-/);
      const reply = { ...thread, calls: list() };
      const envelope = { project, trust: 1, generation: 1, body: { action: 'workerThread', session, run } };
      for (const version of ['1.45.0', '1.46.0']) {
        const view = projectReply({ ...envelope, version }, reply);
        assert.deepEqual(view.calls, version === '1.46.0' ? reply.calls : stored().calls);
      }
      assert.equal(reply.calls[0].shell, shell);
      // Remove the index to exercise a verified old receipt without replay.
      const { terminals, ...payload } = stored();
      assert.deepEqual(terminals, [0]);
      db.atomic(() => db.put('worker-thread', run, { payload, seal: digest(payload) }));
      assert.deepEqual(list(), reply.calls);
      const mismatch = structuredClone(payload);
      mismatch.calls[0].at++;
      assert.throws(() => terminalCalls(db, run, mismatch, 0, true), /CONFLICT/);
      db.atomic(() => db.put('disclosure', run, { spec: { ...spec, verification: 'check' } }));
      assert.equal(list()[0].shell, undefined);
      assert.equal(detail().command, null);
    } finally {
      db.close();
    }
  });
}

test('multiple editable files leave shared calls unassigned and preserve page-relative shell indices', () => {
  const db = openJournal(':memory:', project);
  try {
    const spec = { project, files, writable: files, diagnostic: 'bash-v1' };
    db.atomic(() => db.put('disclosure', run, { spec }));
    const observe = observeMessages(db, run, files);
    for (const owner of [undefined, source, 'outside.js'])
      observe(
        'developer',
        { messages: [] },
        [
          { kind: 'call', index: 0, name: 'bash', id: 'id', arguments: '{"command":"pwd"}' },
          { kind: 'end', finish: 'tool_calls' },
          { kind: 'done' },
        ],
        owner,
      );
    const entry = storedMessages(db, run);
    assert.deepEqual(
      terminalCalls(db, run, entry, 0, true).map((c) => [c.file, c.shell]),
      [
        [null, 'bash'],
        [source, 'bash'],
        [null, 'bash'],
      ],
    );
    const calls = Array.from({ length: workerPageSize + 2 }, (_, i) => ({
      name: 'other',
      file: null,
      at: i + 1,
    }));
    const data = { developer: thread.developer, reviewer: null, calls };
    db.atomic(() => saveMessages(db, run, data, 0, new Set([1, workerPageSize])));
    const index = storedMessages(db, run);
    const page = workerPage(db, index, workerPageSize);
    assert.deepEqual(index.terminals, [1]);
    assert.deepEqual(page.terminals, [0]);
    assert.deepEqual(
      terminalCalls(db, run, page, workerPageSize, false).map((c) => c.shell),
      ['bash', undefined],
    );
    assert.throws(() => terminalCalls(db, run, { ...page, terminals: [3] }, workerPageSize, false), /REVIEW/);
  } finally {
    db.close();
  }
});
