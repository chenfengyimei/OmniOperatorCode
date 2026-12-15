// Only used by the synthetic two-file driver. No preload in any shipped package.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkDelivery } from './web-manual.mjs';

async function arm({ kit, path, root, cuts }, target) {
  const moduleFile = join(cuts.tmp, randomUUID() + '.mjs');
  writeFileSync(
    moduleFile,
    [
      "import fs from 'node:fs';",
      "import {syncBuiltinESMExports} from 'node:module';",
      'const rename=fs.renameSync;',
      'fs.renameSync=(from,to)=>{ rename(from,to); if(to===' +
        JSON.stringify(target) +
        ') process.exit(86); };',
      'syncBuiltinESMExports();',
    ].join('\n'),
    { flag: 'wx', mode: 0o600 },
  );
  const fork = childProcess.fork;
  let exited;
  childProcess.fork = (url, args, options) => {
    assert(!exited);
    assert.equal(
      url.href,
      pathToFileURL(join(kit, 'lib/node_modules/@omnioperator/product-daemon/dist/child.js')).href,
    );
    assert.equal(args[0], root);
    assert.equal(JSON.parse(args[1]).path, path);
    const child = fork(url, args, { ...options, execArgv: ['--import', pathToFileURL(moduleFile).href] });
    exited = once(child, 'exit');
    return child;
  };
  try {
    syncBuiltinESMExports();
    const current = await cuts.restart();
    assert(exited);
    return { ...current, exited };
  } finally {
    childProcess.fork = fork;
    syncBuiltinESMExports();
  }
}
export async function recoverDeliveries(options) {
  const {
    cuts,
    pkg,
    path,
    root,
    project,
    git,
    parent,
    file,
    original,
    browser,
    run,
    assets,
    before,
    review,
  } = options;
  assert(!process.env.CI && !process.env.OPENCODE_GO_API_KEY);
  assert.equal(realpathSync(path), join(cuts.tmp, 'project'));
  assert.equal(realpathSync(root), join(cuts.tmp, 'profile'));
  const { startWeb } = await pkg('web-gateway');
  const { operate } = await pkg('product-sdk', 'operator-v1');
  const { workbench } = await pkg('product-sdk', 'workbench-v1');
  const local = (command) => operate(project, command, root);
  const first = join(path, file),
    second = join(path, cuts.secondFile);
  const changed = original.replace('a-b', 'a+b');
  const other = cuts.secondOriginal.replace('add(a,b)' + cuts.surcharge, 'add(a,b)');
  const index = join(path, '.git/index');
  const result = [];
  let web,
    page,
    confirmations = 0;
  const button = (label, scope = page) => scope.getByRole('button', { name: label, exact: true }).first();
  const response = (action) =>
    page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.request().postDataJSON()?.body.action === action,
    );
  async function close() {
    await page?.close();
    await web?.close();
  }
  async function open() {
    let code;
    web = await startWeb({
      root,
      assets,
      notice: (v) => {
        code = v;
      },
    });
    await web.register(path);
    page = await browser.newPage({
      locale: 'zh-CN',
      viewport: { width: 1440, height: 920 },
      serviceWorkers: 'block',
    });
    page.setDefaultTimeout(8500);
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.postDataJSON()?.body.action === 'confirm') confirmations++;
    });
    await page.route('**/*', (r) =>
      new URL(r.request().url()).origin === web.origin ? r.continue() : r.abort(),
    );
    await page.goto(web.origin);
    const pin = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
    await pin.waitFor();
    assert.equal(await pin.textContent(), code);
    web.allow(code, 'work', [project]);
    await page.locator('.rail').waitFor();
  }
  async function send(label, action) {
    const reply = response(action);
    await button(label).click();
    if (action === 'confirm') await button(label, page.getByRole('dialog')).click();
    const r = await reply;
    return { cmd: r.request().postDataJSON().body, data: await r.json() };
  }
  async function inspect(id) {
    await button('核查与恢复').click();
    const card = page.locator('article.record').filter({ hasText: id.slice(0, 10) });
    await card.waitFor();
    assert.equal(await card.getByRole('button', { name: /确认|拒绝/ }).count(), 0);
    const res = response('ticket');
    await button('按原单据核查', card).click();
    const reply = await (await res).json();
    assert(reply.ok && reply.result.id === id);
    return reply.result;
  }
  try {
    for (const [kind, name, settled, crash] of [
      ['apply', '写回', 'applied', true],
      ['undo', '撤销', 'restored', true],
      ['apply', '写回', 'applied', false],
      ['commit', '提交', 'committed', true],
    ]) {
      const commit = kind === 'commit',
        undo = kind === 'undo';
      const armed = crash ? await arm(options, commit ? index : first) : await cuts.restart();
      await open();
      await button('Engineering acceptance').click();
      await button('审查差异与证据').click();
      await page.locator('.inspector .patch').first().waitFor();
      if (commit) {
        const originalIndex = readFileSync(index);
        git('add', '--', file);
        const staged = readFileSync(index);
        const rejected = await send('准备提交', 'prepare');
        assert.equal(rejected.data.ok, false);
        assert.equal(git('diff', '--cached', '--name-only'), file);
        assert.equal(git('rev-parse', 'HEAD'), parent);
        assert.deepEqual(readFileSync(index), staged);
        writeFileSync(index, originalIndex);
        result.push({ cut: 'staged-index', refused: rejected.data.error });
      }
      const prepared = await send('准备' + name, 'prepare');
      assert(prepared.data.ok, prepared.data.error);
      const ticket = prepared.data.result;
      assert.equal(ticket.run, run);
      assert.equal(ticket.kind, kind);
      assert.equal(ticket.candidate, review.decision.candidate);
      const { data, cmd } = await send(commit ? '确认本地提交' : '确认' + name, 'confirm');
      assert.equal(cmd.ticket, ticket.id);
      assert.equal(cmd.digest, ticket.digest);
      if (!crash) {
        assert.equal(data.result.state, settled);
        await close();
        continue;
      }
      assert.equal(data.accepted, 'unknown');
      assert.equal(data.error, 'REVIEW');
      assert.equal((await armed.exited)[0], 86);
      await close();
      const head = git('rev-parse', 'HEAD');
      assert.equal(head === parent, !commit);
      const resolve = (key) => local({ action: 'resolve', key, ticket: ticket.id, digest: ticket.digest });
      const observations = [];
      for (let restart = 1; restart <= 2; restart++) {
        const { p, client } = await cuts.restart();
        const trust = p.info.revision;
        const { generation } = await workbench(
          { project, trust, generation: 0, body: { action: 'open' } },
          root,
        );
        const { intent } = await workbench(
          { project, trust, generation, body: { action: 'lookup', intent: cmd.key } },
          root,
        );
        assert.equal(intent.state, 'checking');
        assert.equal(intent.reference, ticket.id);
        await open();
        const held = await inspect(ticket.id);
        assert.equal(held.digest, ticket.digest);
        assert.equal(held.state, 'review');
        assert.equal(held.gitVerified, commit);
        assert.equal(held.observed.length, 2);
        assert.equal(git('rev-parse', 'HEAD'), head);
        assert.equal(readFileSync(first, 'utf8'), undo ? original : changed);
        assert.equal(readFileSync(second, 'utf8'), undo || commit ? other : cuts.secondOriginal);
        await assert.rejects(local({ action: 'prepare', kind: 'apply', run, key: randomUUID() }), /REVIEW/);
        if (!commit) await assert.rejects(resolve(randomUUID()));
        assert.deepEqual(await client.call('usage.get', { project }), before);
        observations.push({ restart, originalKey: true, review: true, gitVerified: commit });
        await close();
      }
      // Independent owner repair only in this synthetic workspace. Never replay a lost approval.
      if (!commit) writeFileSync(second, undo ? cuts.secondOriginal : other);
      const resolution = randomUUID();
      const accepted = await resolve(resolution);
      assert.equal(accepted.state, settled);
      assert.deepEqual(await resolve(resolution), accepted);
      assert.equal(git('rev-parse', 'HEAD'), head);
      await open();
      assert.equal((await inspect(ticket.id)).state, settled);
      await close();
      result.push({ cut: kind, observations, settled, syntheticOwnerRepair: !commit });
    }
    const { client, p } = await cuts.restart();
    const proof = await checkDelivery({ ...options, client, p }, true);
    assert.equal(confirmations, 4);
    console.log(JSON.stringify({ ...proof, browser: browser.version(), confirmations, result }));
  } finally {
    await close();
  }
}
