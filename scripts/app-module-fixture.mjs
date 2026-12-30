// Explicit local test. The installed product owns the gateway, daemon and
// default project. A second bundled launcher only borrows that gateway.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connect } from '@omnioperator/product-sdk';
import { closeDesktop, desktopEnvironment, launchDesktop, stopDesktopDaemon } from './app-fixture.mjs';
import { verifyKit } from './product-integrity.mjs';

async function checkWeb({ root, workspace, kit, gateway, browser, verify }) {
  const reader = fork(
    join(kit, 'lib/node_modules/@omnioperator/web-gateway/dist/app-entry.js'),
    [workspace],
    {
      execPath: join(kit, 'bin', process.platform === 'win32' ? 'node.exe' : 'node'),
      execArgv: [],
      env: desktopEnvironment(root, true),
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    },
  );
  try {
    const [grant] = await once(reader, 'message', { signal: AbortSignal.timeout(15000) });
    assert.equal(grant.type, 'ready');
    assert.equal(grant.owned, false);
    for (const key of ['origin', 'instance', 'build']) assert.equal(grant[key], gateway[key]);
    const tab = await browser.newPage({ viewport: { width: 1440, height: 970 } });
    try {
      await tab.goto(pathToFileURL(grant.file).href, { waitUntil: 'commit' });
      await tab.locator('main .composer textarea').waitFor();
      assert.equal(await tab.evaluate(() => typeof window.omniHost), 'undefined');
      await verify(tab, 'web');
    } finally {
      await tab.close();
    }
  } finally {
    if (reader.exitCode === null && reader.signalCode === null) {
      const exited = once(reader, 'exit', { signal: AbortSignal.timeout(8000) });
      if (reader.connected) reader.disconnect();
      try {
        assert.deepEqual(await exited, [0, null]);
      } finally {
        if (reader.exitCode === null && reader.signalCode === null) reader.kill();
      }
    }
  }
}

export async function openModuleDesktop(root, executable, workspace) {
  const build = JSON.parse(readFileSync('interfaces/cli/dist/web/manifest.json')).build;
  let app, client;
  const close = async () => {
    try {
      await closeDesktop(app);
    } finally {
      await stopDesktopDaemon(root, client);
    }
  };
  async function start() {
    app = await launchDesktop(root, executable);
    const page = await app.firstWindow({ timeout: 30000 });
    await page.locator('main .composer textarea').waitFor({ timeout: 30000 });
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
    const gateway = JSON.parse(readFileSync(join(root, 'web.json')));
    assert.equal(new URL(page.url()).origin, gateway.origin);
    assert.equal(gateway.build, build);
    assert.equal(await page.evaluate(async () => (await window.omniHost.capabilities()).appBuild), build);
    return { page, gateway };
  }
  try {
    const { page, gateway } = await start();
    const kit = join(await app.evaluate(() => process.resourcesPath), 'product');
    const { id } = verifyKit(kit);
    client = await connect({ root, start: false });
    const projects = await client.call('projects.list', {});
    assert.equal(projects.length, 1);
    const info = await client.call('projects.status', { project: projects[0].id });
    assert(info.trusted && info.path === workspace);
    assert.deepEqual(readdirSync(workspace), ['.omnioperator-default-workspace-v1']);
    console.log(
      'Packaged Electron',
      await app.evaluate(() => process.versions.electron),
      'kit',
      id,
      'web',
      build,
    );
    async function reopen(browser, turn, summary, capture, expected) {
      async function verify(tab, source) {
        assert.equal(await tab.locator('meta[name=workbench]').getAttribute('content'), build);
        const session = tab.locator('.rail [data-session="' + turn.session + '"]');
        await session.waitFor();
        if ((await session.getAttribute('aria-current')) !== 'page') await session.click();
        const current = tab.locator('main .chat [data-turn="' + turn.run + '"]');
        const answer = current.getByText(summary, { exact: false });
        await answer.waitFor({ timeout: 12000 });
        // Main's answer may arrive before either the file summary or the
        // independently restored Worker pane. Verify the actual assignment.
        const changes = current.locator('.change-summary li bdi');
        await changes.first().waitFor({ timeout: 12000 });
        if (expected.files)
          assert.deepEqual((await changes.allTextContents()).sort(), [...expected.files].sort());
        const worker = tab.locator('#inspector .pane-worker:visible .worker-chat');
        await worker.locator('.worker-identity').getByTitle(expected.workerId, { exact: true }).waitFor();
        const assignment = worker.locator('[data-turn="' + expected.run + '"]');
        const report = expected.checkDetails
          ? assignment.locator(':scope > .text')
          : assignment.getByText(expected.report);
        await report.waitFor({ timeout: 12000 });
        await worker.locator('.composer textarea:enabled').waitFor();
        await report.scrollIntoViewIfNeeded();
        const latest = tab.locator('main button.latest');
        if (await latest.isVisible()) await latest.click();
        await answer.scrollIntoViewIfNeeded();
        if (expected.checkDetails) await expected.checkDetails(current, assignment);
        await capture(tab, source + '-restored');
      }
      await checkWeb({ root, workspace, kit, gateway, browser, verify });
      await closeDesktop(app);
      app = undefined;
      const restored = await start();
      assert.notEqual(restored.gateway.instance, gateway.instance);
      await verify(restored.page, 'app');
      const current = await client.call('projects.status', { project: info.id });
      assert(current.trusted && current.revision === info.revision && current.path === workspace);
      return restored.page;
    }
    async function reopenModules(browser, batches, members, capture) {
      const initial = batches.at(-1);
      const latest = batches[0];
      const turn = page.locator('main .chat [data-turn="' + initial.id + '"]');
      const links = turn.locator('.worker-links button');
      await links.nth(members.length - 1).waitFor();
      assert.equal(await links.count(), members.length);
      const checkEdits = async (assignment, files) => {
        const toggle = assignment.locator('.tool-disclosure').first();
        if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
        const edits = assignment.locator('.tool-step').filter({ hasText: '编辑文件' }).locator('bdi');
        await edits.first().waitFor({ timeout: 10000 });
        assert.deepEqual([...new Set(await edits.allTextContents())].sort(), [...files].sort());
      };
      let report;
      for (const { workerId, files } of members) {
        await links.filter({ hasText: workerId.slice(0, 8) }).click();
        const pane = page.locator('#inspector .pane-worker:visible .worker-chat');
        await pane.locator('.worker-identity').getByTitle(workerId, { exact: true }).waitFor();
        const assignment = pane.locator('[data-turn="' + initial.id + '"]');
        const answer = assignment.locator(':scope > .text');
        await answer.waitFor();
        report = await answer.textContent();
        assert(report.trim());
        await checkEdits(assignment, files);
        await pane.locator('.composer textarea:enabled').waitFor();
      }
      await capture(page, 'module-workers');
      return reopen(browser, { session: latest.session, run: latest.id }, '已在当前项目修改', capture, {
        workerId: members.at(-1).workerId,
        run: initial.id,
        async checkDetails(_current, assignment) {
          assert.equal(await assignment.locator(':scope > .text').textContent(), report);
          await checkEdits(assignment, members.at(-1).files);
        },
        files: batches.length === 1 ? members.flatMap((m) => m.files) : undefined,
      });
    }
    return { client, page, project: info.id, trust: info.revision, reopen, reopenModules, close };
  } catch (error) {
    await close();
    throw error;
  }
}
