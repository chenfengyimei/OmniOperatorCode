import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { bindWrite } from '../interfaces/workbench-ui/src/intent.ts';
import { layoutWriter } from '../interfaces/workbench-ui/src/workspace-layout.ts';
import {
  choose,
  decodeDesk,
  divide,
  encodeDesk,
  initialDesk,
  moveTab,
  newTab,
  removeGroup,
  removeTab,
  sameWorker,
  teamLayout,
  tileWorkers,
} from '../interfaces/workbench-ui/src/workspace-model.ts';

function check(desk) {
  const reached = new Set([desk.root]);
  for (const s of desk.splits) {
    assert(reached.has(s.parent) && !reached.has(s.id));
    reached.add(s.id);
  }
  assert.deepEqual(reached, new Set(desk.groups.map((g) => g.id)));
  assert(reached.has(desk.active));
  const ids = desk.groups.flatMap((g) => g.tabs.map((t) => t.id));
  assert(ids.includes(0));
  assert.equal(ids.length, new Set(ids).size);
  for (const g of desk.groups) assert(g.tabs.some((t) => t.id === g.selected));
}
// Inserting before a leaf must not rename it, even when the leaf owns
// earlier splits. Closing the added pane restores the exact old topology.
for (const parent of ['primary', 'side']) {
  const base = initialDesk();
  const inserted = divide(base, parent, 'vertical', newTab(2), true);
  check(inserted);
  assert.equal(inserted.splits.at(-1).parent, inserted.active);
  assert.equal(inserted.splits.at(-1).id, parent);
  const above = divide(inserted, inserted.active, 'horizontal', newTab(3), true);
  check(above);
  assert.equal(above.splits.at(-1).id, inserted.active);
  assert.deepEqual(decodeDesk(encodeDesk(above, '', true, false)).desk.splits, above.splits);
  const after = removeGroup(removeGroup(above, above.active, false), inserted.active, false);
  check(after);
  assert.deepEqual(after.splits, base.splits);
  assert.deepEqual(after.groups, base.groups);
  assert.equal(after.root, base.root);
  for (const g of above.groups) {
    check(removeGroup(above, g.id, true));
    for (const dest of above.groups) check(moveTab(above, g.selected, dest.id));
  }
}
let desk = initialDesk();
for (const parent of ['primary', 'side', 'pane-1', 'primary', 'pane-2', 'pane-5']) {
  desk = divide(desk, parent, desk.groups.length % 2 ? 'vertical' : 'horizontal', newTab(desk.groups.length));
  check(desk);
}
for (const { id, tabs } of desk.groups) {
  for (const merge of [false, true]) {
    const next = removeGroup(desk, id, merge);
    check(next);
    for (const other of next.groups) check(removeGroup(next, other.id, true));
  }
  for (const other of desk.groups) check(moveTab(desk, tabs[0].id, other.id));
  check(removeTab(desk, tabs[0].id));
}
desk = moveTab(moveTab(desk, 0, 'side'), 2, 'side');
desk = moveTab(desk, 1, 'side', 2);
assert.deepEqual(
  desk.groups.find((g) => g.id === 'side').tabs.map((t) => t.id),
  [0, 1, 2],
);
const session = randomUUID();
const chat = desk.groups[0].tabs.find((t) => t.id === 1);
chat.path = [
  {
    id: 5,
    page: 'worker',
    title: 'private title',
    source: { session, run: randomUUID(), workerId: randomUUID() },
    drafts: new Map([['secret', { text: 'secret' }]]),
  },
];
chat.at = 0;
const file = desk.groups[0].tabs.find((t) => t.id === 2);
file.path = [
  { id: 6, page: 'files', editor: 5, file: { index: 3, item: { file: 'a.ts', digest: 'f'.repeat(64) } } },
];
file.at = 0;
const bookmark = { id: randomUUID(), ordinal: 27, top: -92 };
chat.path[0].bookmark = { id: chat.path[0].source.run, ordinal: 0, top: -34 };
file.path[0].file.item.line = 212;
file.path[0].scroll = 336;
const original = encodeDesk(choose(desk, 'side', 2), session, true, true, bookmark);
const primary = original.groups.flatMap((g) => g.tabs).find((t) => t.kind === 'primary');
assert.deepEqual(primary.bookmark, bookmark);
const previous = encodeDesk(desk, session, true, true, bookmark, false);
assert.doesNotMatch(JSON.stringify(previous), /bookmark|line|reviewPoint/);
assert.deepEqual(decodeDesk(original).primary?.bookmark, bookmark);
assert.doesNotMatch(JSON.stringify(original), /secret|private title|drafts/);
const restored = decodeDesk(original).desk;
check(restored);
assert.equal(restored.groups[0].tabs[2].path[0].editor, restored.groups[0].tabs[1].path[0].id);
assert.deepEqual(restored.splits, desk.splits);
assert.deepEqual(restored.groups[0].tabs[1].path[0].bookmark, chat.path[0].bookmark);
assert.equal(restored.groups[0].tabs[2].path[0].file.item.line, 212);
assert.equal(restored.groups[0].tabs[2].path[0].scroll, 336);
check(
  decodeDesk({ root: 'primary', groups: [{ id: 'primary', tabs: [{ id: 'x', page: 'tasks' }] }], splits: [] })
    .desk,
);
const project = { id: randomUUID(), trust: 1 };
const first = Promise.withResolvers();
const writes = [];
const owner = {
  project,
  generation: 1,
  request: async (command) => {
    if (command.action === 'lookup') {
      assert.equal(command.intent, writes[1].key);
      return {
        intent: {
          key: command.intent,
          action: 'setLayout',
          state: 'accepted',
          revision: 4,
          trust: 1,
          at: 10,
          hash: await bindWrite(project, writes[1]).digest,
        },
      };
    }
    writes.push(command);
    if (writes.length === 1) await first.promise;
    if (writes.length === 2) throw Error('lost response');
    return { project: project.id, trust: 1, generation: 1, revision: command.revision + 1 };
  },
};
const writer = layoutWriter(owner, 2, JSON.stringify(original), assert.fail);
writer.queue({ ...original, visible: false });
const saved = writer.flush();
writer.queue({ ...original, collapsed: false });
writer.queue(original);
const leaving = writer.flush().then(() => writes.length);
await Promise.resolve();
assert.equal(writes.length, 1);
first.resolve();
await saved;
assert.equal(await leaving, 2, 'leaving must wait for the final queued layout');
assert.deepEqual(
  writes.map((w) => w.revision),
  [2, 3],
);
assert.equal(writes[1].layout, original);
writer.queue({ ...original, visible: false });
await writer.flush();
assert.equal(writes[2].revision, 4);
let failed = 0;
const attempts = [];
const conflict = layoutWriter(
  {
    ...owner,
    request: async (cmd) => {
      attempts.push(cmd.action);
      throw Error('CONFLICT');
    },
  },
  3,
  '',
  () => failed++,
);
conflict.queue(original);
await conflict.flush();
conflict.queue({ ...original, collapsed: false });
await conflict.flush();
assert.deepEqual(attempts, ['setLayout', 'lookup']);
assert.equal(failed, 1);
console.log('Workbench split, move, merge, restore and single-writer checks passed');

const assigned = Array.from({ length: 8 }, (_, i) => ({
  ...newTab(i + 10),
  at: 0,
  path: [{ id: i + 100, page: 'worker', source: { workerId: randomUUID(), session, run: randomUUID() } }],
}));
for (let n = 2; n <= 8; n++) {
  const selected = assigned.slice(0, n);
  const tiled = tileWorkers(initialDesk(), selected);
  check(tiled);
  assert.equal(tiled.groups.filter((g) => g.selected).length, n);
  assert.deepEqual(tileWorkers(tiled, selected).groups, tiled.groups);
  const roundTrip = decodeDesk(encodeDesk(tiled, session, true, false)).desk;
  check(roundTrip);
  const visible = (layout) =>
    layout.groups
      .filter((g) => g.selected)
      .map((g) => g.tabs.find((t) => t.id === g.selected).path[0].source.workerId);
  assert.deepEqual(visible(roundTrip), visible(tiled));
  assert.deepEqual(visible(tiled).sort(), selected.map((t) => t.path[0].source.workerId).sort());
}
const worker = assigned[0].path[0];
assert(sameWorker(worker, { ...worker.source, run: randomUUID() }));
for (const patch of [{ session: randomUUID() }, { reviewer: true }, { workerId: randomUUID() }]) {
  assert(!sameWorker(worker, { ...worker.source, ...patch }));
}

// The same tab can have visited both Workers. Comparing them must preserve
// both places, each local draft and the inactive non-Worker history.
const combined = initialDesk();
const historyTab = combined.groups[1].tabs[0];
const pair = assigned.slice(0, 2).map((t, i) => ({
  ...t.path[0],
  drafts: new Map([['', { text: 'local-' + i, dirty: true }]]),
  workerSession: randomUUID(),
  bookmark: { id: t.path[0].source.run, ordinal: 2, top: -1 },
}));
historyTab.path = [pair[0], { id: 500, page: 'tasks' }, pair[1]];
historyTab.at = 2;
const both = pair.map((_p, at) => ({ ...historyTab, at: at * 2 }));
const invalid = tileWorkers(combined, both);
assert.equal(invalid, undefined, 'a tab cannot be displayed in two groups at once');
const large = Array.from({ length: 12 }, (_, i) => ({
  ...newTab(i + 40),
  at: 0,
  path: [{ id: i + 1000, page: 'worker', source: { workerId: randomUUID(), session, run: randomUUID() } }],
}));
const many = tileWorkers(initialDesk(), large);
assert(many, 'larger teams must remain accessible as tabs');
check(many);
assert.equal(many.groups.length, 8);
assert.equal(many.groups.flatMap((g) => g.tabs).filter((t) => t.path.length).length, 12);
assert.deepEqual(tileWorkers(many, large).groups, many.groups);
check(decodeDesk(encodeDesk(many, session, true, false)).desk);

let next = 2000;
const fresh = () => ++next;
const members = pair.map((place, i) => ({ workerId: place.source.workerId, module: 'm' + i }));
const nextRun = randomUUID();
const separated = teamLayout(combined, session, nextRun, members, fresh, fresh);
check(separated);
const places = separated.groups.flatMap((g) => g.tabs).flatMap((t) => t.path);
assert.equal(places.filter((p) => p.page === 'tasks').length, 1);
for (const original of pair) {
  const matches = places.filter((p) => p.id === original.id);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].source.run, nextRun);
  assert.equal(matches[0].workerSession, original.workerSession);
  assert.equal(matches[0].drafts, original.drafts);
  assert.equal(matches[0].bookmark, undefined);
}
assert.equal(historyTab.path.length, 3);
assert.deepEqual(teamLayout(separated, session, nextRun, members, fresh, fresh), separated);
assert.equal(teamLayout(combined, session, nextRun, [members[0], members[0]], fresh, fresh), undefined);
const encoded = encodeDesk(separated, session, true, false);
assert.doesNotMatch(JSON.stringify(encoded), /local-|drafts/);
const reloaded = decodeDesk(encoded).desk;
check(reloaded);
assert.deepEqual(
  reloaded.groups
    .flatMap((g) => g.tabs)
    .flatMap((t) => t.path.map((p) => p.restoredSession))
    .sort(),
  pair.map((p) => p.workerSession).sort(),
);
console.log('Worker history, editor identity, overflow tabs and restore passed');
