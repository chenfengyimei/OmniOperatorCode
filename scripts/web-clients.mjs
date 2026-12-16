// Opt-in client contention in web-privacy's synthetic directory. No credential, no grants.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

function terminal(node, args, env) {
  // Use a real terminal. Do not mock isTTY, stdin, the SDK or the authority.
  // macOS script(1) accepts a pipe, but not libuv's socket pair. Forward stdin only.
  const child = spawn(
    '/bin/sh',
    ['-c', '/bin/cat | /usr/bin/script -q /dev/null "$@"', 'pty', node, ...args],
    {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  const closed = once(child, 'close');
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    output = (output + chunk).slice(-24000);
  });
  child.stderr.resume();
  async function observe(re, stage) {
    const until = Date.now() + 8000;
    while (!re.test(output)) {
      if (child.exitCode !== null || Date.now() > until) throw Error('TUI timeout: ' + stage);
      await delay(25);
    }
    output = '';
  }
  return {
    async prepare(approval) {
      await observe(/›/, 'startup');
      child.stdin.write('/approvals\n');
      await observe(approval ? new RegExp(approval.id) : /pending/, 'pending request');
    },
    async reject(approval) {
      child.stdin.write('/reject ' + approval.id + ' ' + approval.revision + '\n');
      await observe(/cancelled|CONFLICT/, 'decision');
    },
    async empty() {
      child.stdin.write('/approvals\n');
      await observe(/\[\]/, 'empty approval inbox');
    },
    async close() {
      if (child.exitCode === null) child.stdin.end('/exit\n');
      const timeout = setTimeout(() => child.kill(), 3500);
      try {
        const [code] = await closed;
        assert.equal(code, 0, 'terminal did not close cleanly');
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}
export function approvalClients(kit, root, path, session) {
  const mac = process.platform === 'darwin';
  const node = join(kit, 'bin', process.platform === 'win32' ? 'node.exe' : 'node');
  const cli = join(kit, 'lib/node_modules/@omnioperator/omnicode/dist/index.js');
  const env = { OMNICODE_HOME: root, LANG: 'en_US.UTF-8', TERM: 'xterm-256color' };
  for (const name of ['SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'USERPROFILE', 'HOME'])
    if (process.env[name]) env[name] = process.env[name];
  const args = [cli, '--project', path];
  const invoke = (...parts) =>
    promisify(execFile)(node, [...args, '--json', 'approval', ...parts], {
      env,
      timeout: 12000,
      windowsHide: true,
    });
  return { invoke, openTerminal: () => (mac ? terminal(node, [...args, 'resume', session], env) : null) };
}
export async function compete({ kit, root, path, p, c, client, tab, btn }) {
  const { cursor } = await client.call('events.list', { project: p.id, after: 0 });
  const run = await c.submit({ mode: 'ask', text: 'Synthetic client collision', requestKey: randomUUID() });
  assert.equal((await run.result(AbortSignal.timeout(5000))).state, 'approval');
  const [approval] = await p.approvals();
  const { invoke, openTerminal } = approvalClients(kit, root, path, c.id);
  const listed = JSON.parse((await invoke('list')).stdout);
  assert.deepEqual(
    listed.map((a) => [a.id, a.revision]),
    [[approval.id, approval.revision]],
  );
  const tty = openTerminal();
  let participants;
  const gate = async (route) => {
    const r = route.request();
    if (r.method() !== 'POST' || r.postDataJSON().body.action !== 'decide') return route.fallback();
    const b = r.postDataJSON().body;
    if (
      participants ||
      b.decision !== 'reject' ||
      b.approval !== approval.id ||
      b.digest !== approval.digest ||
      b.revision !== approval.revision
    )
      return route.abort();
    // The browser has signed the original revision. All participants may only reject.
    participants = Promise.allSettled([
      invoke('reject', approval.id, '--revision', String(approval.revision)).then(
        (r) => {
          assert.equal(JSON.parse(r.stdout).state, 'cancelled');
        },
        (e) => {
          assert.equal(JSON.parse(e.stderr).error, 'CONFLICT');
        },
      ),
      ...(tty ? [tty.reject(approval)] : []),
      p.decide(approval.id, approval.revision, 'reject').then(
        (r) => assert.equal(r.state, 'cancelled'),
        (e) => assert.equal(e.message, 'CONFLICT'),
      ),
    ]);
    return route.fallback();
  };
  const pattern = '**/workbench/v1';
  try {
    await tty?.prepare();
    await tab.route(pattern, gate);
    await tab.locator('.rail button').filter({ hasText: '审批中心' }).first().click();
    await tab.locator('pre').filter({ hasText: 'Synthetic client collision' }).waitFor();
    await btn('拒绝').click();
    const response = tab.waitForResponse(
      (r) => r.request().method() === 'POST' && r.request().postDataJSON().body.action === 'decide',
    );
    await btn('拒绝', tab.getByRole('dialog')).click();
    const reply = await (await response).json();
    assert(!reply.error || reply.error === 'CONFLICT');
    assert(participants);
    for (const r of await participants) if (r.status === 'rejected') throw r.reason;
    assert.equal((await run.status()).state, 'cancelled');
    assert.equal((await p.approvals()).length, 0);
    const batch = await client.call('events.list', { project: p.id, after: cursor });
    assert(!batch.more);
    const decisions = batch.events.filter(
      (e) => e.run === approval.id && /^approval\.(approved|rejected|expired)$/.test(e.kind),
    );
    assert.deepEqual(
      decisions.map((e) => [e.kind, e.revision]),
      [['approval.rejected', approval.revision + 1]],
    );
    await tab.getByText('暂无待审批操作', { exact: true }).waitFor();
    await btn('本地已连接').click();
    return (tty ? 'TUI+' : '') + 'CLI+SDK+web-one-decision';
  } finally {
    await tab.unroute(pattern, gate);
    await tty?.close();
  }
}
