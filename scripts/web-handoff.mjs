// WF25–26. Only the child of this disposable project has
// in-memory observation points. Nothing is written into the installed kit.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { verifyKit } from './product-integrity.mjs';

const marker = (tmp, name) => join(tmp, `handoff-${name}`);
function signal(tmp, name) {
  writeFileSync(marker(tmp, name), '1', { flag: 'wx', mode: 0o600 });
}
async function wait(tmp, name) {
  const end = performance.now() + 18000;
  while (!existsSync(marker(tmp, name))) {
    assert(performance.now() < end, `Missing handoff marker ${name}`);
    await delay(15);
  }
}
let prior;
export async function beforeHandoff(db, scheduler, assignment, result, proof, intervention) {
  assert(!prior);
  assert.equal(assignment.generation, 1);
  assert.equal(result.id, assignment.runId);
  assert.equal(result.state, 'cancelled');
  assert.deepEqual(result.operations, []);
  assert.equal(db.need('frozen', assignment.id), intervention);
  assert.equal(db.get('handoff', intervention), undefined);
  assert(
    proof.revoked && proof.stopped && proof.workspaceFree && proof.effectsSettled && proof.replacementGranted,
  );
  assert.equal(proof.assignmentId, assignment.id);
  assert.equal(proof.generation, 1);
  const task = scheduler.reg.getTask(assignment.taskId);
  assert.equal(task.profile, 'reviewer');
  assert.equal(task.assignment, assignment.id);
  prior = {
    db,
    scheduler,
    assignment,
    proof: structuredClone(proof),
    report: structuredClone({ ...result, runId: result.id }),
    intervention,
  };
  signal(directory, 'stopped');
  await wait(directory, 'offline');
  assert.deepEqual(scheduler.reg.getTask(assignment.taskId), task);
  assert.equal(db.get('handoff', intervention), undefined);
}

// Deliver the first worker's actual stopped report, once just after the new
// assignment starts and once after the replacement has settled.
export function deliver(scheduler, allocation, state) {
  if (!prior || prior.scheduler !== scheduler || prior.assignment.taskId !== allocation.taskId) return;
  const { db, assignment, report, intervention } = prior;
  assert.equal(allocation.generation, 2);
  assert.notEqual(allocation.id, assignment.id);
  const packet = db.need('handoff', intervention);
  assert.equal(packet.previous, assignment.id);
  assert.equal(packet.taskId, assignment.taskId);
  assert.equal(packet.generation, 1);
  assert.deepEqual(packet.operations, []);
  assert.deepEqual(db.list('handoff'), [packet]);
  assert.deepEqual(db.list('transfer-proof'), [prior.proof]);
  assert.deepEqual(db.need('transfer-proof', intervention), prior.proof);
  assert.equal(db.need('allocation', assignment.id).state, 'cancelled');
  assert.equal(db.need('allocation', allocation.id).state, state);
  const snapshot = () => ({
    cursor: db.tail(),
    task: scheduler.reg.getTask(allocation.taskId),
    usage: scheduler.accounts.usage(),
    allocations: scheduler.all(),
    outputs: db.list('output'),
    receipts: db.list('receipts'),
    handoffs: db.list('handoff'),
    proofs: db.list('transfer-proof'),
  });
  const before = snapshot();
  assert.equal(before.task.generation, 2);
  assert.equal(before.task.assignment, allocation.id);
  assert.throws(() => scheduler.report(assignment.id, report), { message: 'STALE' });
  assert.deepEqual(snapshot(), before);
  signal(directory, state);
}

let directory;
export function install({ kit, tmp, root, pins }) {
  assert.equal(process.argv[2], root);
  assert.equal(process.platform, 'linux');
  assert.equal(realpathSync(root), join(tmp, 'profile'));
  directory = tmp;
  const intervention = pathToFileURL(join(kit, pins[0].name)).href;
  const project = pathToFileURL(join(kit, pins[1].name)).href;
  const once = (src, target, replacement) => {
    assert.equal(src.split(target).length, 2, 'Unexpected handoff code');
    return src.replace(target, () => replacement);
  };
  registerHooks({
    load(url, context, nextLoad) {
      const content = nextLoad(url, context);
      if (url !== intervention && url !== project) return content;
      const raw = Buffer.from(content.source);
      assert.equal(createHash('sha256').update(raw).digest('hex'), pins[Number(url === project)].sha);
      let src = raw.toString('utf8');
      const ref = JSON.stringify(import.meta.url);
      if (url === intervention) {
        const boundary = 'const packet = db.command(';
        src = once(src, boundary, `await beforeHandoff(db,s,a,result,proof,id);\n${boundary}`);
        src = `import {beforeHandoff} from ${ref};\n${src}`;
      } else {
        const start = 's.start(a.id, h.run);\n            h.activate();';
        const observed = 's.report(a.id, { ...r, runId: r.id });';
        const tick = 'if (monitor.check(';
        const pos = src.indexOf(tick);
        assert(pos > 0);
        src =
          src.slice(0, pos) +
          once(src.slice(pos), observed, `${observed}\nif(r.state==='completed') deliver(s,a,'settled');`);
        src = once(src, start, `${start}\ndeliver(s,a,'running');`);
        src = `import {deliver} from ${ref};\n${src}`;
      }
      return { ...content, source: src };
    },
  });
}

export function handoffProbe({ kit, tmp, root, path }) {
  assert.equal(realpathSync(path), join(tmp, 'project'));
  assert(!process.env.CI && !process.env.OPENCODE_GO_API_KEY);
  const { m, id } = verifyKit(kit);
  const builds = JSON.parse(
    readFileSync(new URL('../docs/acceptance/web-candidate.json', import.meta.url)),
  ).builds;
  assert(Object.values(builds).some((build) => build[m.platform]?.manifestSha256 === id));
  const pins = ['intervention', 'index'].map((file) => {
    const name = `lib/node_modules/@omnioperator/owa-composition/dist/${file}.js`;
    assert(m.files[name]);
    return { name, sha: m.files[name] };
  });
  const child = attachProject({ kit, tmp, root, path }, import.meta.url, { pins });
  return {
    restore: child.restore,
    async inspect(page, response, run) {
      const { result } = await response.json();
      const row = result.cases.recent.find((r) => r.run === run);
      assert.equal(row.unresolved, false);
      const transfers = row.tasks.flatMap((t) => t.governance.transfers);
      assert.deepEqual(transfers, [
        {
          generation: 1,
          checkpoint: true,
          artifacts: 0,
          operations: 0,
          completed: 0,
          remaining: 1,
          risks: 1,
        },
      ]);
      const records = page.locator('.contents article.record');
      await records.locator('.node').first().waitFor();
      const named = !!(await records.first().getAttribute('data-task'));
      const task = (role) =>
        !named
          ? records.filter({
              has: page.locator('.bar strong').filter({ hasText: new RegExp('^' + role + '$') }),
            })
          : records.and(page.locator('[data-task="' + row.tasks.find((t) => t.profile === role).id + '"]'));
      const reviewer = task('reviewer');
      const developer = task('developer');
      const check = async (record, generation, state, previous) => {
        const node = !named
          ? record.locator('.node').filter({ hasText: '· G' + generation + ' ·' })
          : record.locator('.node[data-generation="' + generation + '"]');
        assert.equal(await node.count(), 1);
        assert.equal(await node.locator('.status').getAttribute('data-state'), state);
        assert.equal((await node.textContent()).includes(named ? '此前的工作会话' : '其他代次'), previous);
      };
      assert.equal(await records.locator('.node').count(), 3);
      if (named) {
        assert.equal(await reviewer.getAttribute('data-generation'), '2');
        assert.equal(await developer.getAttribute('data-generation'), '1');
      } else {
        assert.match(await reviewer.locator(':scope > code').textContent(), /· G2 ·/);
        assert.match(await developer.locator(':scope > code').textContent(), /· G1 ·/);
      }
      await check(reviewer, 1, 'cancelled', true);
      await check(reviewer, 2, 'settled', false);
      await check(developer, 1, 'settled', false);
      const facts = page.locator('.contents details').filter({ hasText: '介入、交接与验收事实' });
      await facts.locator('summary').click();
      if (named) {
        const cases = row.tasks.flatMap((t) => t.governance.cases);
        assert.equal(cases.filter((c) => c.state === 'resolved').length, 8);
        assert(cases.some((c) => c.kind === 'takeover'));
        await facts.getByText('工作交接 · 已完成 0 项 · 剩余 1 项 · 风险 1 项', { exact: true }).waitFor();
        await facts
          .getByText(/接手任务 · 已解决/)
          .first()
          .waitFor();
        assert(!(await facts.textContent()).includes(run));
        return;
      }
      assert.equal(await facts.locator('dt:text-is("checkpoint") + dd').textContent(), 'true');
      await facts.getByText('takeover', { exact: true }).waitFor();
      assert.equal(await facts.getByText('resolved', { exact: true }).count(), 8);
    },
    async cut(page) {
      child.confirm();
      await wait(tmp, 'stopped');
      await page.context().setOffline(true);
      await page.locator('.curtain').waitFor();
      assert.equal(await page.locator('main[inert]').count(), 1);
      assert.equal(await page.locator('dialog[open]').count(), 0);
      signal(tmp, 'offline');
      await wait(tmp, 'running');
      await wait(tmp, 'settled');
      assert(await page.locator('.curtain').isVisible());
      await page.context().setOffline(false);
      await page.locator('.curtain').waitFor({ state: 'hidden' });
    },
  };
}

// Arm only the one project child started by this test. Restore fork before
// opening any subsequent project, including read-only recovery.
export function attachProject({ kit, tmp, root, path }, observer, settings) {
  assert.equal(realpathSync(path), join(tmp, 'project'));
  assert.equal(root, join(tmp, 'profile'));
  assert(!process.env.CI && !process.env.OPENCODE_GO_API_KEY);
  const moduleFile = join(tmp, 'handoff.mjs');
  const init =
    'import {install} from ' +
    JSON.stringify(observer) +
    ';install(' +
    JSON.stringify({ kit, tmp, root, ...settings }) +
    ');';
  writeFileSync(moduleFile, init, { flag: 'wx', mode: 0o600 });
  const original = childProcess.fork;
  let attached = 0;
  childProcess.fork = (url, args, options) => {
    assert.equal(
      url.href,
      pathToFileURL(join(kit, 'lib/node_modules/@omnioperator/product-daemon/dist/child.js')).href,
    );
    assert.equal(args[0], root);
    assert.equal(options.cwd, root);
    assert.deepEqual(options.execArgv, []);
    assert(!options.env.OPENCODE_GO_API_KEY);
    assert.equal(JSON.parse(args[1]).path, path);
    assert.equal(++attached, 1);
    return original(url, args, { ...options, execArgv: ['--import', pathToFileURL(moduleFile).href] });
  };
  syncBuiltinESMExports();
  return {
    restore() {
      childProcess.fork = original;
      syncBuiltinESMExports();
    },
    confirm() {
      assert.equal(attached, 1);
    },
  };
}
