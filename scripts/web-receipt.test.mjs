// N173 / N199–203. Check the browser correlation rules without a daemon or
// an engine. Physical outcomes are tested separately on disposable projects.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mock } from 'node:test';
import { checkedClaim, matchesSource } from '../interfaces/workbench-ui/src/channel.ts';
import {
  bindWrite,
  deliveryHint,
  linkedTicket,
  matchesInspection,
  matchesRecent,
  matchesRun,
  matchesSave,
  matchesTicket,
  recoverIntent,
  resolvedIntent,
  validRecent,
  verifiedIntent,
} from '../interfaces/workbench-ui/src/intent.ts';
import { assertCorrection } from './web-recheck.mjs';
import { projectReply } from '../services/web/dist/projection.js';

// A policy refusal for Work is not a permission to dispatch a Super run.
// Downlevel projections retain the old blocking value without changing the source.
{
  const view = {
    kind: 'change',
    issue: 'superRequired',
    environment: 'unavailable',
    check: 'none',
    files: [],
    writable: [],
    required: [],
    covered: [],
    requests: 0,
    tools: 0,
    available: 0,
    tokens: 1,
    cost: 0,
  };
  const project = (version, mode = 'work', value = view) =>
    projectReply({ version, body: { action: 'turnPreview', mode, text: 'Update homepage' } }, value);
  for (const v of ['1.19.0', '1.38.0', '1.42.0']) assert.equal(project(v).issue, 'environment');
  assert.equal(project('1.43.0').issue, 'superRequired');
  assert.throws(() => project('1.43.0', 'build'), /CONFLICT/);
  assert.throws(() => project('1.43.0', 'work', { ...view, kind: 'inspect' }), /CONFLICT/);
  assert.throws(() => project('1.43.0', 'work', { ...view, issue: 'unknown' }), /INVALID/);
}

for (const kinds of [[], ['apply'], ['undo', 'commit']]) {
  const hint = { kinds, pendingUntil: 0 };
  assert.deepEqual(deliveryHint(hint), hint);
}
for (const kinds of ['apply', null, ['apply', 'commit'], ['apply', 'undo'], ['undo', 'undo'], ['push']])
  assert.equal(deliveryHint({ kinds, pendingUntil: 0 }), undefined);
for (const pendingUntil of [undefined, null, -1, '1', 1.5, Infinity, 2 ** 53])
  assert.equal(deliveryHint({ kinds: ['apply'], pendingUntil }), undefined);
assert.equal(deliveryHint(undefined), undefined);

const source = { index: 3, file: 'example.mjs', digest: 'f'.repeat(64) };
// E10. A later successful build in the same conversation is insufficient.
{
  const run = randomUUID();
  const change = {
    file: 'packages/math/add.cjs',
    base: '1'.repeat(64),
    candidate: '2'.repeat(64),
    digest: '3'.repeat(64),
    line: 1,
    end: 1,
    side: 'candidate',
  };
  const old = { action: 'feedback', mode: 'ask', session: randomUUID(), key: randomUUID(), run, change };
  const build = { ...old, key: randomUUID(), mode: 'build' };
  const next = randomUUID();
  const receipt = { key: build.key, state: 'accepted', action: 'feedback', reference: next };
  assertCorrection(old, build, receipt, next);
  for (const invalid of [
    { action: 'submit' },
    { mode: 'ask' },
    { session: randomUUID() },
    { key: old.key },
    { run: next },
    { change: { ...change, line: 2 } },
    { change: { ...change, side: 'base' } },
    { change: { ...change, candidate: change.base } },
  ])
    assert.throws(() => assertCorrection(old, { ...build, ...invalid }, receipt, next));
  for (const bad of [{ action: 'submit' }, { key: old.key }, { reference: run }, { state: 'checking' }])
    assert.throws(() => assertCorrection(old, build, { ...receipt, ...bad }, next));
  assert.throws(() => assertCorrection(old, build, { ...receipt, reference: run }, run));
}
const lines = { ...source, items: ['a', 'b'], total: 202, next: null };
assert(matchesSource(source, 200, 202, lines));
assert(matchesSource(source, 200, 201, { ...lines, total: 203, next: 202 }));
for (const change of [
  { file: 'other.mjs' },
  { index: 2 },
  { digest: 'e'.repeat(64) },
  { total: 201 },
  { total: 202.5 },
  { next: 202 },
  { items: [] },
  { items: ['a'] },
  { items: null },
  { items: ['a', 1] },
])
  assert(!matchesSource(source, 200, 202, { ...lines, ...change }));
assert(!matchesSource(source, 200, 203, lines));
assert(!matchesSource(source, 200, 200, lines));

const claimProject = { id: randomUUID(), name: 'sample', trust: 1 };
const grant = {
  waiting: false,
  mode: 'read',
  projects: [claimProject, { ...claimProject, id: randomUUID() }],
};
assert.deepEqual(checkedClaim({ waiting: true }), { waiting: true });
assert.equal(checkedClaim(grant), grant);
for (const change of [
  { waiting: true },
  { waiting: undefined },
  { waiting: 0 },
  { mode: '' },
  { mode: ['work'] },
  { projects: undefined },
  { projects: [] },
  { projects: [claimProject, claimProject] },
  { projects: [null] },
  ...[{ id: 'wrong' }, { id: [claimProject.id] }, { name: {} }, { trust: 0 }, { trust: 1.5 }].map((bad) => ({
    projects: [claimProject, { ...claimProject, id: randomUUID(), ...bad }],
  })),
])
  assert.throws(() => checkedClaim({ ...grant, ...change }), /REVIEW/);

const session = randomUUID();
const run = { session, id: randomUUID() };
const recent = {
  action: 'save',
  hash: 'a'.repeat(64),
  key: randomUUID(),
  trust: 2,
  at: 1000,
  state: 'accepted',
  revision: 3,
};
const page = { items: [recent], total: 2, next: 1 };
assert(validRecent(page, 0, 2));
assert(validRecent({ ...page, next: null }, 1, 2, 2));
assert(validRecent({ items: [], total: 0, next: null }, 0, 2));
assert(!validRecent(page, 0, 3));
assert(!validRecent(page, 0, 2, 3));
for (const invalid of [
  { total: 1 },
  { total: 1.5 },
  { next: 0 },
  { next: null },
  { items: [] },
  { items: [recent, recent], next: null },
  ...[{ key: '' }, { hash: '' }, { at: '1000' }, { action: null }, { state: 'invalid' }].map((change) => ({
    items: [{ ...recent, ...change }],
  })),
])
  assert(!validRecent({ ...page, ...invalid }, 0, 2));
assert(matchesRecent(recent, { ...recent }));
assert(!matchesRecent(recent, null));
const inProgress = { ...recent, state: 'checking', revision: undefined };
assert(matchesRecent(inProgress, inProgress));
assert(matchesRecent(inProgress, recent));
const refused = { ...inProgress, state: 'declined', reason: 'CONFLICT' };
assert(matchesRecent(inProgress, refused));
assert(matchesRecent(refused, refused));
assert(!matchesRecent(refused, { ...refused, reason: 'DENIED' }));
for (const change of [
  { key: randomUUID() },
  { action: 'change' },
  { at: 1 },
  { trust: 3 },
  { hash: 'b'.repeat(64) },
  { state: 'other' },
  { revision: '3' },
  { reference: 4 },
]) {
  assert(!matchesRecent(recent, { ...recent, ...change }));
  assert(!matchesRecent(inProgress, { ...recent, ...change }));
}
for (const change of [
  { revision: 4 },
  { reference: randomUUID() },
  { state: 'checking' },
  { state: 'declined' },
])
  assert(!matchesRecent(recent, { ...recent, ...change }));
assert(matchesRun(session, run));
for (const invalid of [undefined, '', 7, false, {}, []]) {
  assert(!matchesRun(session, { ...run, id: invalid }));
  assert(!matchesRun(session, { ...run, session: invalid }));
}
assert(!matchesRun(randomUUID(), run));
for (const action of [
  'control',
  'change',
  'clearSession',
  'pinSession',
  'renameSession',
  'setSessionPermission',
]) {
  const key = randomUUID();
  const target = action === 'control' ? run.id : session;
  const original = { action, key, target, base: 3 };
  const accepted = { action, key, reference: target, state: 'accepted', revision: 4 };
  const declined = {
    action,
    key,
    state: 'declined',
    reason: 'CONFLICT',
    ...(action !== 'change' && { reference: target }),
  };
  for (const reply of [accepted, declined]) {
    assert.equal(resolvedIntent(original, reply), reply);
    for (const change of [
      { key: randomUUID() },
      { action: 'save' },
      { state: 'checking' },
      { reference: randomUUID() },
    ])
      assert.equal(resolvedIntent(original, { ...reply, ...change }), undefined);
    for (const base of [undefined, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER, '3'])
      assert.equal(resolvedIntent({ ...original, base }, reply), undefined);
    assert.equal(resolvedIntent({ ...original, target: '' }, reply), undefined);
  }
  assert.equal(resolvedIntent(original, { ...accepted, reference: undefined }), undefined);
  if (action !== 'change')
    assert.equal(resolvedIntent(original, { ...declined, reference: undefined }), undefined);
  for (const revision of [3, 5, '4', undefined])
    assert.equal(resolvedIntent(original, { ...accepted, revision }), undefined);
}
const cleanup = { action: 'save', key: randomUUID(), base: 1 };
const saved = { key: cleanup.key, action: 'save', state: 'accepted', revision: 2 };
assert.equal(resolvedIntent(cleanup, saved), saved);
for (const revision of [1, 3, '2', undefined]) assert(!resolvedIntent(cleanup, { ...saved, revision }));
assert(!resolvedIntent(cleanup, { ...saved, action: 'submit' }));
assert(!resolvedIntent(cleanup, { ...saved, key: randomUUID() }));

// WB05 binds project, trust, original command and revision. Cross-check
// with the host's actual digest through the browser fixture as well.
const saveProject = { id: randomUUID(), trust: 2 };
const manual = { ...cleanup, text: 'Draft · 文本' };
const hash = createHash('sha256')
  .update(
    JSON.stringify([
      saveProject.id,
      saveProject.trust,
      { action: 'save', key: manual.key, revision: manual.base, session, text: manual.text },
    ]),
  )
  .digest('hex');
const acceptedSave = { ...saved, hash, trust: saveProject.trust, at: 1000 };
const declinedSave = { ...acceptedSave, state: 'declined', reason: 'CONFLICT', revision: undefined };
for (const receipt of [acceptedSave, declinedSave]) {
  assert(await matchesSave(saveProject, session, manual, receipt));
  for (const bad of [
    null,
    { ...receipt, key: randomUUID() },
    { ...receipt, action: 'submit' },
    { ...receipt, state: 'checking' },
    { ...receipt, trust: 1 },
    { ...receipt, hash: 'a'.repeat(64) },
    { ...receipt, reference: session },
    { ...receipt, revision: 3 },
  ])
    assert(!(await matchesSave(saveProject, session, manual, bad)));
  assert(!(await matchesSave(saveProject, randomUUID(), manual, receipt)));
  assert(!(await matchesSave({ ...saveProject, id: randomUUID() }, session, manual, receipt)));
  assert(!(await matchesSave(saveProject, session, { ...manual, text: '' }, receipt)));
  assert(!(await matchesSave(saveProject, session, { ...manual, base: 0 }, receipt)));
}
assert(!(await matchesSave(saveProject, session, manual, { ...acceptedSave, state: 'declined' })));
assert(!(await matchesSave(saveProject, session, manual, { ...acceptedSave, reason: 'CONFLICT' })));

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
const decisionRow = { ...inProgress, action: 'confirm', reference: ticket.id };
assert.equal(linkedTicket(decisionRow), ticket.id);
assert.equal(linkedTicket({ ...decisionRow, action: 'prepare', reference: ticket.run }), undefined);
assert.equal(linkedTicket({ ...decisionRow, action: 'prepare', state: 'declined' }), undefined);
assert.equal(linkedTicket({ ...decisionRow, action: 'prepare', state: 'accepted' }), ticket.id);
assert.equal(linkedTicket({ ...decisionRow, action: 'submit', state: 'accepted' }), undefined);
assert(matchesRecent(decisionRow, { ...decisionRow, state: 'declined' }));
for (const reference of [undefined, '', randomUUID()]) {
  assert(!matchesRecent(decisionRow, { ...decisionRow, state: 'accepted', reference }));
}

// Lexicographic proposal fields, with the host's file order unchanged.
// web-ticket-history.mjs also obtains this digest from the actual store.
const project = { id: randomUUID(), trust: 3 };
{
  const action = 'externalTask',
    key = randomUUID();
  const command = { action, key, session: randomUUID(), operation: 'review', event: '1'.repeat(64) };
  const binding = bindWrite(project, command);
  const accepted = {
    action,
    key,
    hash: await binding.digest,
    at: 1,
    trust: 3,
    state: 'accepted',
    reference: randomUUID(),
    revision: 5,
  };
  assert.equal(await verifiedIntent(command, binding, accepted), accepted);
  for (const invalid of [
    { revision: undefined },
    { revision: 0 },
    { revision: -1 },
    { reference: undefined },
    { state: 'declined', revision: undefined, reason: 'CONFLICT' },
  ])
    assert.equal(await verifiedIntent(command, binding, { ...accepted, ...invalid }), undefined);
  assert.equal(
    await verifiedIntent(command, bindWrite(project, { ...command, operation: 'test' }), accepted),
    undefined,
  );
}
// Reference bytes use the journal's canonical order. The UI sees the
// same nested fields in dispatch order, including line anchors.
for (const action of ['create', 'submit', 'feedback']) {
  const key = randomUUID();
  const anchor = { file: 'two.txt', line: 3, index: 9, end: 4, digest: '3'.repeat(64) };
  const change = {
    file: 'two.txt',
    line: 7,
    end: 7,
    digest: '4'.repeat(64),
    side: 'base',
    candidate: '5'.repeat(64),
    base: '6'.repeat(64),
  };
  const message = { key, action, session, text: '改动 · change', mode: 'ask', revision: 2 };
  const command =
    action === 'create'
      ? { key, title: '分支', action, parent: session }
      : action === 'submit'
        ? { ...message, anchor }
        : { ...message, run: run.id, change };
  const canonical =
    action === 'create'
      ? { action, key, parent: session, title: '分支' }
      : action === 'submit'
        ? {
            action,
            anchor: { digest: anchor.digest, end: 4, file: 'two.txt', index: 9, line: 3 },
            key,
            mode: 'ask',
            revision: 2,
            session,
            text: message.text,
          }
        : {
            action,
            change: {
              base: change.base,
              candidate: change.candidate,
              digest: change.digest,
              end: 7,
              file: 'two.txt',
              line: 7,
              side: 'base',
            },
            key,
            mode: 'ask',
            revision: 2,
            run: run.id,
            session,
            text: message.text,
          };
  const binding = bindWrite(project, command);
  const hash = createHash('sha256')
    .update(JSON.stringify([project.id, project.trust, canonical]))
    .digest('hex');
  const base = { key, action, at: 1, hash, trust: project.trust };
  const accepted = { ...base, state: 'accepted', reference: randomUUID(), revision: 1 };
  const declined = {
    ...base,
    state: 'declined',
    reason: 'CONFLICT',
    ...(action === 'feedback' && { reference: run.id }),
  };
  for (const entry of [accepted, declined]) {
    assert.equal(await verifiedIntent(command, binding, entry), entry);
    for (const invalid of [
      { hash: '0'.repeat(64) },
      { hash: undefined },
      { trust: 4 },
      { key: randomUUID() },
      { at: null },
      { action: 'control' },
      { state: 'checking' },
      { revision: 2 },
      { revision: '1' },
      { reference: 7 },
      ...(entry === accepted
        ? [{ revision: undefined }, { reason: 'DENIED' }, { state: 'declined', reason: 'CONFLICT' }]
        : [{ reason: undefined }, { reason: '' }, { revision: 1 }]),
    ])
      assert.equal(await verifiedIntent(command, binding, { ...entry, ...invalid }), undefined);
    assert.equal(
      await verifiedIntent(command, bindWrite({ ...project, id: randomUUID() }, command), entry),
      undefined,
    );
    assert.equal(
      await verifiedIntent(command, { ...binding, digest: Promise.resolve(undefined) }, entry),
      undefined,
    );
  }
  if (command.anchor) command.anchor.line++;
  else if (command.change) command.change.side = 'candidate';
  else command.parent = randomUUID();
  assert.equal(await verifiedIntent(command, binding, accepted), accepted);
  assert.equal(await verifiedIntent(command, bindWrite(project, command), accepted), undefined);
}
const proposal = {
  base: 'd'.repeat(64),
  branch: null,
  candidate: ticket.candidate,
  expires: 123456,
  files: ['two.txt', 'one.txt'],
  id: ticket.id,
  kind: ticket.kind,
  parent: null,
  project: project.id,
  run: ticket.run,
  scope: 'e'.repeat(64),
  trust: project.trust,
};
const pending = {
  ...proposal,
  digest: createHash('sha256').update(JSON.stringify(proposal)).digest('hex'),
  state: 'pending',
};
const held = {
  ...pending,
  state: 'review',
  observed: proposal.files.map((file) => ({ file, digest: null })),
  gitVerified: false,
};
assert(await matchesInspection(pending, project, ticket.id));
assert(await matchesInspection(held, project, ticket.id, pending));
assert(await matchesInspection({ ...pending, state: 'applied' }, project, ticket.id));
assert(!(await matchesInspection(null, project, ticket.id)));
assert(!(await matchesInspection(held, project, randomUUID())));
assert(!(await matchesInspection(held, project, ticket.id, { ...pending, digest: ticket.digest })));
for (const change of [
  { scope: 'a'.repeat(64) },
  { files: proposal.files.toReversed() },
  { project: randomUUID() },
  { trust: project.trust + 1 },
  { observed: held.observed.toReversed() },
  { observed: [] },
  { gitVerified: undefined },
  { state: 'committed' },
  { commit: randomUUID() },
])
  assert(!(await matchesInspection({ ...held, ...change }, project, ticket.id)));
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

// First-launch configuration may settle after a short gateway interruption.
{
  const command = { action: 'prepareBuild', key: randomUUID(), stamp: 'a'.repeat(64) };
  const binding = bindWrite({ id: randomUUID(), trust: 2 }, command);
  const row = { action: command.action, key: command.key, at: 1, trust: 2, hash: await binding.digest };
  let reads = 0;
  const receipt = await recoverIntent(
    async (body) => {
      assert.deepEqual(body, { action: 'lookup', intent: command.key });
      if (++reads === 1) throw Error('UNAVAILABLE');
      return { intent: { ...row, state: reads === 2 ? 'checking' : 'accepted' } };
    },
    command,
    binding,
  );
  assert.equal(reads, 3);
  assert.equal(receipt?.state, 'accepted');
  // The setup-specific window must reach a late receipt beyond the previous
  // seven-offset schedule without issuing a second prepareBuild command.
  mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  try {
    let lateReads = 0;
    const lateReceipt = recoverIntent(
      async () => ({ intent: { ...row, state: ++lateReads < 8 ? 'checking' : 'accepted' } }),
      command,
      binding,
      new AbortController().signal,
    );
    for (let i = 0; i < 20; i++) {
      for (let j = 0; j < 10; j++) await Promise.resolve();
      mock.timers.tick(5000);
      for (let j = 0; j < 10; j++) await Promise.resolve();
    }
    assert.equal((await lateReceipt)?.state, 'accepted');
    assert.equal(lateReads, 8);

    let unavailableReads = 0;
    const unavailable = recoverIntent(
      async () => {
        unavailableReads++;
        throw Error('UNAVAILABLE');
      },
      command,
      binding,
      new AbortController().signal,
    );
    for (let i = 0; i < 20; i++) {
      for (let j = 0; j < 10; j++) await Promise.resolve();
      mock.timers.tick(5000);
      for (let j = 0; j < 10; j++) await Promise.resolve();
    }
    assert.equal(await unavailable, undefined);
    assert.equal(unavailableReads, 11);
  } finally {
    mock.timers.reset();
  }
  const setup = new AbortController();
  for (const mismatch of [
    { trust: 3 },
    { action: 'scan' },
    { key: randomUUID() },
    { hash: '0'.repeat(64) },
    { at: null },
  ]) {
    let attempts = 0;
    const refused = await recoverIntent(
      async () => {
        assert.equal(++attempts, 1);
        return { intent: { ...row, state: 'checking', ...mismatch } };
      },
      command,
      binding,
      setup.signal,
    );
    assert.equal(refused, undefined);
  }
  let networkReads = 0;
  const accepted = await recoverIntent(
    async (body) => {
      assert.deepEqual(body, { action: 'lookup', intent: command.key });
      if (++networkReads === 1) throw new TypeError('Failed to fetch');
      return { intent: { ...row, state: 'accepted' } };
    },
    command,
    binding,
    setup.signal,
  );
  assert.equal(networkReads, 2);
  assert.equal(accepted?.state, 'accepted');
  // Closing the project while a lookup is in flight invalidates even an
  // accepted result and must not continue reading from a different window.
  const late = await recoverIntent(
    async () => {
      setup.abort();
      return { intent: { ...row, state: 'accepted' } };
    },
    command,
    binding,
    setup.signal,
  );
  assert.equal(late, undefined);
  assert.equal(
    await recoverIntent(async () => assert.fail('read after close'), command, binding, setup.signal),
    undefined,
  );
  assert.equal(
    await recoverIntent(async () => ({ intent: { ...row, state: 'accepted', trust: 3 } }), command, binding),
    undefined,
  );
  await assert.rejects(
    recoverIntent(
      async () => {
        throw Error('DENIED');
      },
      command,
      binding,
    ),
    /DENIED/,
  );
}
