// Loopback responses for the offline browser journey. Only request IDs
// returned by the actual Main tools. Compare their receipts to the Worker UI.
import assert from 'node:assert/strict';
import { digest } from '@omnioperator/product-store';
import { batchHandoff } from '../product/composition/dist/batch-handoff.js';
import { mainRecords } from '../product/composition/dist/main-records.js';
import { saveResult } from '../product/composition/dist/project-save.js';
import { projectReply } from '../services/web/dist/projection.js';

export function checkTeamVersions(team) {
  const { project, generation, trust, session, run } = team;
  const projectTeam = (version, record) =>
    projectReply(
      { project, generation, trust, version, body: { action: 'developmentTeam', session, run } },
      record,
    );
  const [first, second, last] = team.members;
  assert(!first.continuedIn && second.continuedIn && second.continuedIn === last.continuedIn);
  for (const version of ['1.24.0', '1.51.0', '1.52.0']) {
    const latest = version === '1.52.0';
    const result = projectTeam(version, team);
    assert.deepEqual(
      result.members,
      latest ? team.members : team.members.map(({ continuedIn, ...member }) => member),
    );
    for (const patch of [
      { project: 'other' },
      { trust: trust + 1 },
      { generation: generation + 1 },
      { session: 'other' },
      { run: 'other' },
      { members: [first, second, { ...last, continuedIn: 'other' }] },
      { members: [first, { ...second, continuedIn: run }, { ...last, continuedIn: run }] },
      { members: [first, second, { ...last, workerId: second.workerId }] },
      { members: [{ ...first, continuedIn: second.continuedIn }, second, last] },
    ])
      assert.throws(() => projectTeam(version, { ...team, ...patch }), /CONFLICT/);
    assert.throws(() => projectTeam(version, { ...team, members: [first, second, second] }), /INVALID/);
  }
}

// Read an actual reopened project. Corrupt only the returned copies, never
// the accepted receipts. Checks sharing a Worker ID must not share a grant.
export function checkBatchHistory(db, trust, views, change) {
  const [last, next, first] = views.map((row) => db.need('run', row.id));
  const links = (journal, run = first) =>
    batchHandoff(journal, run, trust, () => saveResult(journal, run) === 'saved');
  assert.deepEqual([...links(db).values()], [next.id, next.id]);
  assert.deepEqual([...links(db, next).values()], [last.id]);
  assert.equal(links(db, last), undefined);
  assert.equal(links(db, db.need('run', change)), undefined);
  const read = (runs) => mainRecords(db, first.session, trust, runs, (job) => saveResult(db, job));
  const subset = read([first, last]);
  assert(subset.length && subset.every((row) => !row.continuedIn));
  const snapshot = read([first, next, last]);
  assert.equal(snapshot.filter((r) => r.continuedIn).length, 3);
  for (const [kind, id, replace] of [
    ['module-next', first.id, () => change],
    ['module-source', next.id, () => undefined],
    ['module-source', next.id, (entry) => ({ ...entry, seal: '0'.repeat(64) })],
    [
      'module-source',
      next.id,
      ({ link }) => {
        link.inventory = '0'.repeat(64);
        return { link, seal: digest(link) };
      },
    ],
    [
      'module-source',
      next.id,
      ({ link }) => {
        link.units[0].files.push('unrelated.js');
        return { link, seal: digest(link) };
      },
    ],
    [
      'worker-roster',
      next.id,
      ({ roster }) => {
        roster.members[0].workerId = roster.members[1].workerId;
        return { roster, seal: digest(roster) };
      },
    ],
    ['run', next.id, (row) => ({ ...row, state: 'queued' })],
    ['run', next.id, (row) => ({ ...row, state: 'approval' })],
    ['run', next.id, (row) => ({ ...row, session: 'another' })],
    ['run', next.id, (row) => ({ ...row, project: 'other' })],
    ['binding', next.id, (row) => ({ ...row, trust: trust + 1 })],
    ['save-request', next.id, (row) => ({ ...row, trust: trust + 1 })],
    ['save-request', next.id, (row) => ({ ...row, approved: '0'.repeat(64) })],
    ['input', next.id, (row) => ({ ...row, text: 'other request' })],
    ['approval', next.id, (row) => ({ ...row, state: 'rejected' })],
    ['applied', first.id, () => undefined],
    ['worker-thread', next.id, () => undefined],
    ['conversation', first.session, (row) => ({ ...row, state: 'cleared' })],
  ]) {
    const get = (type, key) => {
      const data = db.get(type, key);
      return type === kind && key === id ? replace(data) : data;
    };
    assert.equal(links({ ...db, get, need: get }), undefined, kind);
  }
}

export function moduleHistory(motion, { session, run, frontend, calls, batches }) {
  const expected = calls.flatMap((item, i) => (frontend.files.includes(item.file) ? [i + 1] : []));
  const question =
    '请问最初那次前端 Worker 的个人调用一共有多少条？请核对完整工具记录和检查状态。图表模块后来在哪一批完成的？';
  const answer =
    '已核对最初的前端任务，共有 ' +
    expected.length +
    ' 条个人工具调用记录。检查返回退出码 0。图表由同一个 Worker 接续到第三批并保存。';
  let step = 0,
    offset = 0,
    workerId,
    chart,
    job;
  const activity = () => motion('get_worker_activity', { ...job, offset });
  const decide = (body) => {
    assert(body.messages.findLast((m) => m.role === 'user').content.includes(question));
    assert.equal(body.tools?.length, 7);
    if (!step++) return motion('list_super_sessions', {});
    const last = body.messages.at(-1);
    assert.equal(last.role, 'tool');
    assert(!last.content.includes('frontend/index.html'));
    const page = JSON.parse(last.content);
    assert(!page.omitted);
    if (step === 2) {
      assert.equal(page.records[0].session, session);
      return motion('get_super_records', { session: page.records[0].session });
    }
    if (step === 3) {
      const origin = page.records.find((row) => row.run === run);
      assert(origin.workerIds.includes(frontend.workerId));
      assert.equal(origin.state, 'completed');
      return motion('list_worker_sessions', {});
    }
    if (step === 4) {
      workerId = page.records.find((row) => row.module === 'frontend').workerId;
      assert.equal(workerId, frontend.workerId);
      chart = page.records.find((row) => row.module === 'visualization').workerId;
      return motion('get_worker_records', { workerId: chart });
    }
    if (step === 5) {
      assert.deepEqual(
        page.records.map((r) => r.run),
        batches,
      );
      assert.deepEqual(
        page.records.map((r) => r.continuedIn),
        [undefined, batches[0], batches[1]],
      );
      assert(
        page.records.every((r) => r.session === session && r.workerId === chart && r.delivery === 'saved'),
      );
      assert(page.records.slice(1).every((r) => r.workerState === 'failed' && !r.needsIntervention));
      return motion('get_worker_records', { workerId });
    }
    if (step === 6) {
      const origin = page.records.find((row) => row.run === run);
      assert.equal(origin.delivery, 'saved');
      assert.equal(origin.continuedIn, undefined);
      job = { workerId, run: origin.run };
      return activity();
    }
    if (offset < expected.length) {
      assert.equal(page.available, true);
      assert.equal(page.total, expected.length);
      assert(page.records.length);
      for (const row of page.records) {
        assert.equal(row.ordinal, expected[offset++]);
        assert.equal(row.returned, true);
      }
      if (page.next !== null) {
        assert.equal(page.next, offset);
        return activity();
      }
      assert.equal(offset, expected.length);
      return motion('get_worker_checks', job);
    }
    assert.equal(page.available, true);
    assert(page.records.some((row) => row.name === 'test' && row.exit === 0));
    return answer;
  };
  return { question, answer, decide };
}
