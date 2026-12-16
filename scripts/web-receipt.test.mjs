// N173 / N199–203. Check the browser correlation rules without a daemon or
// an engine. Physical outcomes are tested separately on disposable projects.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { matchesRun, matchesTicket, resolvedIntent } from '../interfaces/web/src/intent.ts';

const session = randomUUID();
const run = { session, id: randomUUID() };
assert(matchesRun(session, run));
for (const invalid of [undefined, '', 7, false, {}, []]) {
  assert(!matchesRun(session, { ...run, id: invalid }));
  assert(!matchesRun(session, { ...run, session: invalid }));
}
assert(!matchesRun(randomUUID(), run));
const cleanup = { action: 'save', key: randomUUID(), base: 1 };
const saved = { key: cleanup.key, action: 'save', state: 'accepted', revision: 2 };
assert.equal(resolvedIntent(cleanup, saved), saved);
for (const revision of [1, 3, '2', undefined]) assert(!resolvedIntent(cleanup, { ...saved, revision }));
assert(!resolvedIntent(cleanup, { ...saved, action: 'submit' }));
assert(!resolvedIntent(cleanup, { ...saved, key: randomUUID() }));

const ticket = {
  id: randomUUID(),
  kind: 'apply',
  run: randomUUID(),
  candidate: 'a'.repeat(64),
  digest: 'b'.repeat(64),
  state: 'pending',
};
const prepare = {
  action: 'prepare',
  key: randomUUID(),
  kind: ticket.kind,
  run: ticket.run,
  candidate: ticket.candidate,
  proof: 'c'.repeat(64),
};
const confirm = {
  action: 'confirm',
  key: randomUUID(),
  ticket: ticket.id,
  digest: ticket.digest,
  decision: 'approve',
};
const decide = { action: 'decide', key: randomUUID(), approval: ticket.run };
assert(matchesTicket(prepare, ticket));
for (const field of ['run', 'kind', 'candidate'])
  assert(!matchesTicket(prepare, { ...ticket, [field]: 'other' }));
for (const field of ['id', 'digest']) {
  assert(!matchesTicket(prepare, { ...ticket, [field]: '' }));
  assert(!matchesTicket(confirm, { ...ticket, [field]: 'other' }));
}
// A review result is correlated, but still requires local investigation.
assert(matchesTicket(confirm, { ...ticket, state: 'review' }));
assert(matchesTicket({ ...confirm, decision: 'reject' }, { ...ticket, state: 'rejected' }));
for (const command of [
  prepare,
  confirm,
  decide,
  { action: 'scan', key: randomUUID() },
  { action: 'ar.publish', key: randomUUID() },
  { action: 'create', key: randomUUID() },
  { action: 'submit', key: randomUUID() },
  { action: 'feedback', key: randomUUID() },
]) {
  const original = { action: command.action, key: command.key };
  const chat = ['create', 'submit', 'feedback'].includes(command.action);
  const reference =
    command === decide
      ? { reference: ticket.run }
      : command === prepare || command === confirm || chat
        ? { reference: ticket.id }
        : {};
  if (chat) {
    for (const invalid of [undefined, '', false, 7, {}])
      assert.equal(
        resolvedIntent(command, { ...original, state: 'accepted', reference: invalid }),
        undefined,
      );
    assert.equal(resolvedIntent(command, { ...original, state: 'declined' })?.state, 'declined');
  }
  for (const state of ['accepted', 'declined']) {
    const reply = { ...original, ...reference, state };
    assert.equal(resolvedIntent(command, reply), reply);
    for (const invalid of [
      null,
      { key: randomUUID() },
      { action: 'save' },
      { state: 'checking' },
      { state: 'applied' },
    ])
      assert.equal(resolvedIntent(command, invalid && { ...reply, ...invalid }), undefined);
    if (command === confirm || command === decide) {
      assert.equal(resolvedIntent(command, { ...reply, reference: randomUUID() }), undefined);
      assert.equal(resolvedIntent(command, { ...original, state }), undefined);
      assert.equal(resolvedIntent(original, reply), undefined);
    }
  }
}
assert.equal(resolvedIntent(prepare, { ...prepare, state: 'accepted' }), undefined);
assert.equal(
  resolvedIntent(prepare, { ...prepare, state: 'declined', reference: ticket.run })?.state,
  'declined',
);
console.log('Web intent and delivery receipt correlation passed');
