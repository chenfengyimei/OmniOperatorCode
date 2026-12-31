// Loopback responses for the offline browser journey. Only request IDs
// returned by the actual Main tools. Compare their receipts to the Worker UI.
import assert from 'node:assert/strict';

export function moduleHistory(motion, { session, run, frontend, calls }) {
  const expected = calls.flatMap((item, i) => (frontend.files.includes(item.file) ? [i + 1] : []));
  const question = '请问最初那次前端 Worker 的个人调用一共有多少条？请核对完整工具记录和检查状态。';
  const answer = '已核对最初的前端任务，共有 ' + expected.length + ' 条个人工具调用记录。检查返回退出码 0。';
  let step = 0,
    offset = 0,
    workerId,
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
      return motion('get_worker_records', { workerId });
    }
    if (step === 5) {
      const origin = page.records.find((row) => row.run === run);
      assert.equal(origin.delivery, 'saved');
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
