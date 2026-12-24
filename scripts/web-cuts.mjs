// Only used by the synthetic two-file driver. No preload in any shipped package.
import assert from 'node:assert/strict';
import { reviewControls } from './web-review-controls.mjs';
import childProcess, { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkDelivery } from './web-manual.mjs';

// The first interrupted apply can cross a local candidate upgrade. The old
// process is stopped before starting the new daemon against the same profile.
function installed(kit) {
  const folder = join(kit, 'lib/node_modules/@omnioperator');
  const assets = join(folder, 'omnicode/dist/web');
  const pins = JSON.parse(
    readFileSync(new URL('../docs/acceptance/web-candidate.json', import.meta.url), 'utf8'),
  ).builds;
  const build = JSON.parse(readFileSync(join(assets, 'manifest.json'), 'utf8')).build;
  const platform = process.platform + '-' + process.arch;
  const digest = createHash('sha256')
    .update(readFileSync(join(kit, 'manifest.json')))
    .digest('hex');
  const matches = Object.keys(pins).filter((name) => {
    const pin = pins[name]?.[platform];
    return (
      /^R[1-9][0-9]*$/.test(name) &&
      pin?.web === build &&
      (pin.manifestSha256 === undefined || pin.manifestSha256 === digest)
    );
  });
  assert.equal(matches.length, 1, 'Expected a single pinned Web kit');
  const revision = matches[0];
  execFileSync(
    join(kit, 'bin', process.platform === 'win32' ? 'node.exe' : 'node'),
    [join(kit, 'verify.mjs')],
    { windowsHide: true, timeout: 30000 },
  );
  const pkg = (name, file = 'index') => import(pathToFileURL(join(folder, name, 'dist', file + '.js')).href);
  return { kit, pkg, assets, build, revision };
}
async function arm({ kit, path, root, cuts, pkg }, target) {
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
    const current = await cuts.restart(pkg);
    assert(exited);
    return { ...current, exited };
  } finally {
    childProcess.fork = fork;
    syncBuiltinESMExports();
  }
}
export async function recoverDeliveries(options) {
  const { cuts, path, root, project, git, parent, file, original, browser, run, before, review } = options;
  assert(!process.env.CI && !process.env.OPENCODE_GO_API_KEY);
  assert.equal(realpathSync(path), join(cuts.tmp, 'project'));
  assert.equal(realpathSync(root), join(cuts.tmp, 'profile'));
  let current = options;
  const predecessor = cuts.upgradeCuts ? installed(options.kit) : null;
  const successor = predecessor ? installed(realpathSync(process.env.OMNI_WEB_SUCCESSOR)) : null;
  if (successor) {
    assert(Number(predecessor.revision.slice(1)) >= 7);
    assert.equal(
      successor.revision,
      'R' + (Number(predecessor.revision.slice(1)) + 1),
      'Nonconsecutive kits',
    );
  }
  const local = async (command) =>
    (await current.pkg('product-sdk', 'operator-v1')).operate(project, command, root);
  const guards = [];
  const refusals = [];
  const first = join(path, file),
    second = join(path, cuts.secondFile);
  const changed = original.replace('a-b', 'a+b');
  const other = cuts.secondOriginal.replace('add(a,b)' + cuts.surcharge, 'add(a,b)');
  const index = join(path, '.git/index');
  const result = [];
  let web,
    page,
    refusedBeforeDispatch,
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
  async function open(clock = false) {
    let code;
    const { startWeb } = await current.pkg('web-gateway');
    web = await startWeb({
      root,
      assets: current.assets,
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
    if (clock) await page.clock.install();
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.postDataJSON()?.body.action === 'confirm') confirmations++;
    });
    await page.route('**/*', (r) => {
      const req = r.request();
      if (new URL(req.url()).origin !== web.origin) return r.abort();
      if (refusedBeforeDispatch && req.method() === 'POST') {
        const { request, body, trust, generation } = req.postDataJSON();
        if (body.action === 'prepare') {
          refusedBeforeDispatch.push({ key: body.key, trust, generation });
          return r.fulfill({ status: 409, json: { request, ok: false, accepted: 'no', error: 'BUDGET' } });
        }
      }
      return r.continue();
    });
    await page.goto(web.origin);
    const pin = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
    await pin.waitFor();
    assert.equal(await pin.textContent(), code);
    web.allow(code, 'work', [project]);
    await page.locator('.rail').waitFor();
  }
  async function showReview() {
    const masked =
      current === successor &&
      Number(predecessor.revision.slice(1)) < 10 &&
      Number(successor.revision.slice(1)) >= 10;
    const label = masked ? '… ' + options.session.slice(0, 8) : 'Engineering acceptance';
    await button(label).click();
    if (masked) assert.equal(await button('Engineering acceptance').count(), 0);
    await button('审查差异与证据').click();
    await page.locator('.inspector .patch').first().waitFor();
    await reviewControls(page);
  }
  async function send(label, action) {
    const [r] = await Promise.all([
      response(action),
      (async () => {
        await button(label).click();
        if (action === 'confirm') await button(label, page.getByRole('dialog')).click();
      })(),
    ]);
    return { cmd: r.request().postDataJSON().body, data: await r.json() };
  }
  async function checkRefusal(original) {
    // Older installed clients have no receipt notice. Keep them usable as
    // predecessors, without counting them as evidence for this check.
    if (!(await page.locator('.inspector .delivery-heading').count())) return;
    const check = button('核查原交付请求');
    await check.waitFor();
    const controls = page
      .locator('.inspector footer > button')
      .filter({ hasText: /^(准备|确认|拒绝|复验原候选)/ });
    assert(await controls.evaluateAll((list) => list.length > 0 && list.every((b) => b.disabled)));
    const { cmd, data } = await send('核查原交付请求', 'lookup');
    assert.equal(cmd.intent, original.key);
    assert(data.ok);
    const { intent } = data.result;
    assert.equal(intent.key, original.key);
    assert.equal(intent.action, original.action);
    assert.equal(intent.state, 'declined');
    if (original.action === 'confirm') assert.equal(intent.reference, original.ticket);
    await page.getByText(/原交付请求已拒绝/).waitFor();
    refusals.push(original.action);
  }
  async function beforeDispatch() {
    refusedBeforeDispatch = [];
    try {
      const { cmd, data } = await send('准备写回', 'prepare');
      assert.equal(data.accepted, 'no');
      await page
        .getByRole('alert')
        .filter({ hasText: /超过请求或执行预算/ })
        .waitFor();
      assert.equal(await button('核查原交付请求').count(), 0);
      assert(await button('准备写回').isEnabled());
      const { workbench } = await current.pkg('product-sdk', 'workbench-v1');
      const { key, trust, generation } = refusedBeforeDispatch[0];
      assert.equal(cmd.key, key);
      const { intent } = await workbench(
        { project, trust, generation, body: { action: 'lookup', intent: key } },
        root,
      );
      assert.equal(intent, null);
      await button('Dismiss').click();
      assert.equal(refusedBeforeDispatch.length, 1);
      guards.push('prepare-not-dispatched');
      return key;
    } finally {
      refusedBeforeDispatch = undefined;
    }
  }
  const linked = [];
  async function inspect(id, key) {
    await button('核查与恢复').click();
    const records = page.locator('article.record');
    await records.first().waitFor();
    const named = !!(await records.first().getAttribute('data-ticket'));
    const card = !named
      ? records.filter({ hasText: id.slice(0, 10) })
      : page.locator('article.record[data-ticket="' + id + '"]');
    await card.waitFor();
    assert.equal(await card.getByRole('button', { name: /确认|拒绝/ }).count(), 0);
    const res = response('ticket');
    await button('按原单据核查', card).click();
    const reply = await (await res).json();
    assert(reply.ok && reply.result.id === id);
    if (cuts.checkTickets) {
      const { state } = reply.result;
      const verified = (scope) =>
        named
          ? scope.locator('[data-verified-ticket="' + id + '"]')
          : scope.getByText(reply.result.digest, { exact: true });
      await verified(card).waitFor();
      const intent = !named
        ? page.locator('.recent-row button.nav').filter({ hasText: key.slice(0, 10) })
        : page.locator('.recent-row button.nav[data-intent="' + key + '"]');
      await intent.click();
      const detail = page.getByTestId('intent-detail');
      await (named
        ? detail.locator('.receipt-result[data-intent="' + key + '"]')
        : detail.getByText(key, { exact: true })
      ).waitFor();
      const desktop = page.viewportSize();
      await page.setViewportSize({ width: 320, height: 480 });
      const link = button('核查关联单据', detail);
      await link.scrollIntoViewIfNeeded();
      await link.focus();
      const pending = response('ticket');
      await page.keyboard.press('Enter');
      const actual = await pending;
      assert.equal(actual.request().postDataJSON().body.ticket, id);
      assert.deepEqual((await actual.json()).result, reply.result);
      await verified(detail).waitFor();
      await detail.locator('.status[data-state=' + state + ']').waitFor();
      assert.equal(await detail.getByRole('button').count(), 1);
      assert(
        await link.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          return (
            el === document.activeElement &&
            rect.top >= 0 &&
            rect.bottom <= innerHeight &&
            document.documentElement.scrollWidth <= innerWidth
          );
        }),
      );
      await page.setViewportSize(desktop);
      linked.push(state);
    }
    if (cuts.guardCuts && reply.result.state === 'review') {
      await card.locator('.status[data-state=review]').waitFor();
      await card.getByText(/交付结果未确认/).waitFor();
      await showReview();
      const buttons = page.locator('.inspector').getByRole('button', { name: /^准备(写回|提交|撤销)$/ });
      assert.equal(await buttons.count(), 3);
      for (const b of await buttons.all()) assert(await b.isDisabled());
    }
    return reply.result;
  }
  async function conflicts() {
    const { workbench } = await current.pkg('product-sdk', 'workbench-v1');
    const note = join(path, 'new-owner-note.txt'),
      marker = 'synthetic: keep this local change';
    const baselineIndex = readFileSync(index);
    const states = [];
    const reject = async (t) => {
      const answer = await local({ action: 'reject', key: randomUUID(), ticket: t.id, digest: t.digest });
      assert.equal(answer.state, 'rejected');
    };
    const unchanged = (content, right) => {
      assert.equal(readFileSync(first, 'utf8'), content);
      assert.equal(readFileSync(second, 'utf8'), right);
      assert.deepEqual(readFileSync(index), baselineIndex);
      assert.equal(git('rev-parse', 'HEAD'), parent);
    };
    let last;
    for (const scenario of ['new-file', 'other-client', 'apply', 'owner-edited']) {
      const undo = scenario === 'owner-edited';
      const label = undo ? '撤销' : '写回';
      await open();
      await showReview();
      const prepared = await send('准备' + label, 'prepare');
      assert.equal(prepared.data.ok, true);
      const t = prepared.data.result;
      assert.equal(t.kind, undo ? 'undo' : 'apply');
      assert(t.run === run && t.candidate === review.decision.candidate);
      await button('确认' + label).waitFor();
      assert(await button('准备' + label).isDisabled());
      if (scenario === 'new-file') writeFileSync(note, marker, { flag: 'wx' });
      if (undo) writeFileSync(first, changed + '\n// ' + marker);
      let won = false;
      if (scenario === 'other-client') {
        await page.route('**/workbench/v1', async (route) => {
          const body = route.request().postDataJSON().body;
          if (body?.action !== 'confirm') return route.fallback();
          assert.equal(body.ticket, t.id);
          await reject(t);
          won = true;
          await route.fallback();
        });
      }
      const { data, cmd } = await send('确认' + label, 'confirm');
      assert.equal(cmd.ticket, t.id);
      if (scenario === 'apply') {
        assert(data.ok && data.result.state === 'applied');
        unchanged(changed, other);
      } else {
        assert.equal(data.error, 'CONFLICT', scenario);
        await checkRefusal(cmd);
        if (scenario === 'other-client') assert(won);
        else {
          assert.equal((await local({ action: 'inspect', ticket: t.id })).state, 'pending');
          await reject(t);
        }
        unchanged(undo ? changed + '\n// ' + marker : original, undo ? other : cuts.secondOriginal);
        if (scenario === 'new-file') {
          assert.equal(readFileSync(note, 'utf8'), marker);
          unlinkSync(note);
        }
      }
      states.push({
        scenario,
        decision: scenario === 'apply' ? 'accepted' : 'declined',
        key: cmd.key,
        ticket: t.id,
      });
      await close();
    }
    for (let i = 0; i < 2; i++) {
      const { client, p } = await cuts.restart(current.pkg);
      const trust = p.info.revision;
      const { generation } = await workbench(
        { project, trust, generation: 0, body: { action: 'open' } },
        root,
      );
      for (const s of states) {
        const { intent } = await workbench(
          { project, trust, generation, body: { action: 'lookup', intent: s.key } },
          root,
        );
        assert.equal(intent.reference, s.ticket);
        assert.equal(intent.state, s.decision);
        assert.equal(
          (await local({ action: 'inspect', ticket: s.ticket })).state,
          s.scenario === 'apply' ? 'applied' : 'rejected',
        );
      }
      unchanged(changed + '\n// ' + marker, other);
      assert.deepEqual(await client.call('usage.get', { project }), before);
      last = await checkDelivery({ ...options, client, p }, false);
    }
    assert.equal(confirmations, 4);
    assert.deepEqual(last.tickets, [
      ['apply', 'rejected'],
      ['apply', 'rejected'],
      ['apply', 'applied'],
      ['undo', 'rejected'],
    ]);
    assert(last.unknown === 0 && last.reserved === 0);
    console.log(
      JSON.stringify({
        ...last,
        refusals,
        browser: browser.version(),
        confirmations,
        restarts: 2,
        checks: states.map((s) => s.scenario),
        ownerChangePreserved: true,
        headAndIndexUnchanged: true,
      }),
    );
  }
  try {
    if (cuts.conflicts) return await conflicts();
    for (const [kind, name, settled, crash] of [
      ['apply', '写回', 'applied', true],
      ['undo', '撤销', 'restored', true],
      ['apply', '写回', 'applied', false],
      ['commit', '提交', 'committed', true],
    ]) {
      const commit = kind === 'commit',
        undo = kind === 'undo';
      const armed = crash
        ? await arm({ ...options, ...current }, commit ? index : first)
        : await cuts.restart(current.pkg);
      await open(cuts.guardCuts && !crash);
      await showReview();
      const unsent =
        cuts.guardCuts && !crash && (await page.locator('.inspector .delivery-heading').count())
          ? await beforeDispatch()
          : undefined;
      if (commit) {
        const originalIndex = readFileSync(index);
        git('add', '--', file);
        const staged = readFileSync(index);
        const rejected = await send('准备提交', 'prepare');
        assert.equal(rejected.data.ok, false);
        assert.equal(rejected.data.error, 'CONFLICT');
        await checkRefusal(rejected.cmd);
        assert.equal(git('diff', '--cached', '--name-only'), file);
        assert.equal(git('rev-parse', 'HEAD'), parent);
        assert.deepEqual(readFileSync(index), staged);
        writeFileSync(index, originalIndex);
        result.push({ cut: 'staged-index', refused: rejected.data.error });
      }
      const prepared = await send('准备' + name, 'prepare');
      assert.notEqual(prepared.cmd.key, unsent);
      assert(prepared.data.ok, prepared.data.error);
      const ticket = prepared.data.result;
      assert.equal(ticket.run, run);
      assert.equal(ticket.kind, kind);
      assert.equal(ticket.candidate, review.decision.candidate);
      if (cuts.guardCuts && !crash) {
        const count = confirmations;
        await button('确认写回').click();
        const dialog = page.getByRole('dialog');
        await dialog.waitFor();
        const reread = cuts.checkTickets && response('review');
        await page.clock.fastForward(125000);
        await dialog.getByText('单据已过期，不能继续确认。').waitFor();
        assert(await button('确认写回', dialog).isDisabled());
        if (reread) {
          const snapshot = (await (await reread).json()).result;
          assert.equal(snapshot.delivery.pendingUntil, ticket.expires);
          assert.equal(snapshot.decision.id, run);
          const controls = page.locator('.inspector button').filter({ hasText: /^(准备|复验原候选)/ });
          assert(
            await controls.evaluateAll((buttons) => buttons.length === 4 && buttons.every((b) => b.disabled)),
          );
          guards.push('browser-expired-host-pending');
        }
        assert.equal(confirmations, count);
        assert.equal(readFileSync(first, 'utf8'), original);
        // Only the disposable client clock advanced. A fresh client verifies
        // the same ticket is pending and unexpired according to the host.
        await close();
        const held = await local({ action: 'inspect', ticket: ticket.id });
        assert(held.state === 'pending' && held.expires > Date.now() && held.digest === ticket.digest);
        await open();
        await showReview();
        guards.push('expired-dialog-no-confirm');
      }
      const { data, cmd } = await send(commit ? '确认本地提交' : '确认' + name, 'confirm');
      assert.equal(cmd.ticket, ticket.id);
      assert.equal(cmd.digest, ticket.digest);
      if (!crash) {
        assert.equal(data.result.state, settled);
        if (cuts.guardCuts) {
          await assert.rejects(
            local({ action: 'reject', ticket: ticket.id, key: randomUUID(), digest: ticket.digest }),
            /CONFLICT/,
          );
          assert.equal((await local({ action: 'inspect', ticket: ticket.id })).state, settled);
          guards.push('late-rejection-conflict');
        }
        await close();
        continue;
      }
      assert.equal(data.accepted, 'unknown');
      assert.equal(data.error, 'REVIEW');
      assert.equal((await armed.exited)[0], 86);
      await close();
      if (successor && current === options) {
        assert.equal(kind, 'apply');
        current = successor;
        guards.push(predecessor.revision + '-accepted-apply-to-' + successor.revision);
      }
      const { workbench } = await current.pkg('product-sdk', 'workbench-v1');
      const head = git('rev-parse', 'HEAD');
      assert.equal(head === parent, !commit);
      const resolve = (key) => local({ action: 'resolve', key, ticket: ticket.id, digest: ticket.digest });
      const observations = [];
      for (let restart = 1; restart <= 2; restart++) {
        const { p, client } = await cuts.restart(current.pkg);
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
        const held = await inspect(ticket.id, cmd.key);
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
      assert.equal((await inspect(ticket.id, cmd.key)).state, settled);
      await close();
      result.push({ cut: kind, observations, settled, syntheticOwnerRepair: !commit });
    }
    const { client, p } = await cuts.restart(current.pkg);
    const proof = await checkDelivery({ ...options, pkg: current.pkg, client, p }, true);
    if (cuts.guardCuts) {
      await open();
      await showReview();
      await page.locator('.inspector .status[data-state=committed]').first().waitFor();
      assert.equal(await page.locator('.inspector').getByRole('button', { name: /^准备/ }).count(), 0);
      guards.push('review-lock-and-committed-no-undo');
      if (successor) assert.equal(current, successor);
    }
    assert.equal(confirmations, 4);
    if (cuts.checkTickets)
      assert.deepEqual(
        linked,
        ['applied', 'restored', 'committed'].flatMap((s) => ['review', 'review', s]),
      );
    console.log(
      JSON.stringify({
        ...proof,
        browser: browser.version(),
        confirmations,
        result,
        guards,
        refusals,
        ...(cuts.checkTickets && { linked, linkedKeyboardWidth: 320 }),
      }),
    );
  } finally {
    await close();
  }
}
