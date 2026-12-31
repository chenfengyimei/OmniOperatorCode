// Optional cross-build test. Both inputs are operator-supplied, verified
// desktop builds. Never read an installed user profile or edit a journal.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from '@omnioperator/product-sdk';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { closeDesktop, launchDesktop, stopDesktopDaemon } from './app-fixture.mjs';
import { openModuleDesktop } from './app-module-fixture.mjs';
import { verifyKit } from './product-integrity.mjs';

const [prior, current] = process.argv.slice(2);
assert(
  prior && current && realpathSync(prior) !== realpathSync(current),
  'Supply the previous and current desktop executables',
);

async function previous(root, workspace) {
  const app = await launchDesktop(root, prior);
  let client;
  async function close() {
    try {
      await closeDesktop(app);
    } finally {
      await stopDesktopDaemon(root, client);
    }
  }
  try {
    const page = await app.firstWindow({ timeout: 30000 });
    await page.locator('main .composer textarea').waitFor();
    const kit = join(await app.evaluate(() => process.resourcesPath), 'product');
    console.log('Previous kit', verifyKit(kit).id);
    client = await connect({ root, start: false });
    const projects = await client.call('projects.list', {});
    assert.equal(projects.length, 1);
    const info = await client.call('projects.status', { project: projects[0].id });
    assert(info.trusted && info.path === workspace);
    return { page, client, project: info.id, trust: info.revision, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function upgrade(manual) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'omni-app-cross-budget-')));
  const root = join(base, 'state');
  const workspace = join(base, 'workspace');
  const replies = [];
  const inputs = [];
  const question = (i) =>
    i === 1 ? '只讨论第 1 轮订单图表方案。' : `请问第 ${i} 轮可以继续讨论订单图表方案吗？`;
  const answer = (i) => `第 ${i} 轮讨论已完成。`;
  const modelErrors = [];
  const model = createServer((req, res) => {
    void (async () => {
      try {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        assert.equal(req.url, '/v1/chat/completions');
        assert(!req.headers.authorization);
        const body = JSON.parse(raw);
        const turn = replies.length + 1;
        const last = body.messages.findLast((entry) => entry.role === 'user');
        assert(last?.content.includes(question(turn)));
        if (turn === 2) {
          const history = body.messages.map((entry) => entry.content).join('\n');
          assert(history.includes(question(1)) && history.includes(answer(1)), 'Missing previous turn');
        }
        replies.push(turn);
        const tokens = turn === 1 ? 12500 : 25000;
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'close',
        });
        res.flushHeaders();
        for (const frame of [
          { choices: [{ index: 0, delta: { content: answer(turn) }, finish_reason: 'stop' }] },
          { choices: [], usage: { prompt_tokens: tokens - 20, completion_tokens: 20, total_tokens: tokens } },
        ])
          res.write(`data: ${JSON.stringify(frame)}\n\n`);
        res.end('data: [DONE]\n\n');
      } catch (error) {
        modelErrors.push(error);
        if (!res.headersSent) res.writeHead(400, { 'content-type': 'text/plain' });
        if (!res.writableEnded) res.end('invalid test model request');
      }
    })();
  });
  let original, firstUsage;
  try {
    mkdirSync(root, { mode: 0o700 });
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    for (const old of [true, false]) {
      const desktop = old
        ? await previous(root, workspace)
        : await openModuleDesktop(root, current, workspace);
      const { page, project, trust } = desktop;
      let call;
      try {
        original ??= project;
        assert.equal(project, original);
        const { generation } = await workbench(
          { project, trust, generation: 0, body: { action: 'open' } },
          root,
        );
        call = (body) => workbench({ project, trust, generation, body }, root);
        if (old) {
          await call({
            action: 'modelConfigure',
            key: randomUUID(),
            revision: 0,
            name: 'Offline',
            provider: 'local',
            model: 'offline',
            port: model.address().port,
          });
          await page.reload();
        }
        page.setDefaultTimeout(12000);
        page.on('request', (request) => {
          if (!request.url().endsWith('/workbench/v1')) return;
          const { body } = request.postDataJSON();
          if (body.action === 'submit')
            inputs.push({ family: body.family, session: body.session, mode: body.mode });
        });
        const scope = await call({ action: 'modelScope' });
        const capped = old || manual;
        assert.equal(scope.model.tokens, capped ? 1000000 : 0);
        assert.equal(scope.model.cost, capped ? 1000000 : 0);
        assert.equal(scope.model.rate, 1000000);
        if (!old) assert.deepEqual(scope.usage, firstUsage);
        await page.locator('.profile-trigger').click();
        await page.getByRole('menuitem', { name: '预算中心' }).click();
        const dialog = page.locator('.settings-dialog');
        assert.equal(await dialog.locator('input[name=tokens]').inputValue(), capped ? '1000000' : '0');
        assert.equal(await dialog.locator('input[name=cost]').inputValue(), capped ? '1' : '0');
        if (process.env.OMNI_WEB_SCREENSHOTS) {
          const label = (manual ? 'manual' : 'default') + (old ? '-old' : '-new');
          await page.screenshot({ path: join(process.env.OMNI_WEB_SCREENSHOTS, `${label}.png`) });
        }
        if (old && manual) {
          // Saving the identical values explicitly must protect them on upgrade.
          await dialog.getByRole('button', { name: '保存预算', exact: true }).click();
          await dialog.getByText('已保存项目预算').waitFor();
        }
        if (await dialog.isVisible().catch(() => false))
          await dialog.getByRole('button', { name: '关闭设置' }).click();
        if (!old) {
          await page.locator(`.rail [data-session="${inputs[0].session}"]`).first().click();
          await page.getByText(answer(1), { exact: true }).first().waitFor();
        }
        const end = old ? 1 : manual ? 2 : 41;
        for (let n = old ? 1 : 2; n <= end; n++) {
          await page.locator('main .composer textarea').fill(question(n));
          await page.locator('main .composer .send').click();
          await page
            .locator('main .turn')
            .filter({ hasText: answer(n) })
            .locator('.response-actions')
            .waitFor();
          assert.equal(replies.length, n);
          assert.equal(inputs.length, n);
          assert.deepEqual(inputs.at(-1), { session: inputs[0].session, family: 'super', mode: 'ask' });
        }
        const { usage, model: saved } = await call({ action: 'modelScope' });
        for (const key of ['tokens', 'cost', 'rate']) assert.equal(saved[key], scope.model[key]);
        assert.equal(usage.requests, end);
        assert.equal(usage.tokens, 12500 + (end - 1) * 25000);
        assert.equal(usage.cost, usage.tokens);
        assert.equal(usage.unknown + usage.reserved, 0);
        const thread = await call({ action: 'thread', session: inputs[0].session, after: 0, watermark: 0 });
        assert.equal(thread.total, end);
        assert.equal(thread.items.find((row) => row.input === question(end))?.state, 'completed');
        firstUsage ??= usage;
        console.log(
          manual ? 'manual' : 'automatic',
          old ? 'previous' : 'current',
          'caps',
          scope.model.tokens,
          scope.model.cost,
          'requests',
          end,
          'tokens',
          usage.tokens,
        );
      } catch (error) {
        if (call && inputs.length) {
          const session = inputs.at(-1).session;
          const thread = await call({ action: 'thread', session, after: 0, watermark: 0 }).catch(() => {});
          const scope = await call({ action: 'modelScope' }).catch(() => {});
          const { state, reason } = thread?.items.find((row) => row.input === question(inputs.length)) ?? {};
          console.error({ state, reason, usage: scope?.usage, modelErrors });
        }
        console.error(
          'Submissions',
          inputs,
          'replies',
          replies.length,
          (await page.locator('main').textContent())?.slice(-520),
        );
        if (process.env.OMNI_WEB_SCREENSHOTS)
          await page.screenshot({ path: join(process.env.OMNI_WEB_SCREENSHOTS, 'failure.png') });
        throw error;
      } finally {
        await desktop.close();
      }
    }
    assert.equal(modelErrors.length, 0, String(modelErrors[0]));
  } finally {
    model.close();
    model.closeAllConnections();
    rmSync(base, { recursive: true, force: true });
  }
}
await upgrade(false);
await upgrade(true);
