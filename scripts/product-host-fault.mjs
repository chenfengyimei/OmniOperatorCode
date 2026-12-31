// This process owns every child handle used for fault injection. Production
// code has no fault switch and never accepts a PID from a client.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { once } from 'node:events';
import fs, { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startDaemon } from '@omnioperator/product-daemon';
import { connect } from '@omnioperator/product-sdk';
import { key } from '@omnioperator/product-transport';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oc-host-cut-')));
const root = join(dir, 'private');
const children = new Map();
const fork = childProcess.fork;
let daemon,
  client,
  count = 0;
const server = createServer((req) => {
  count++;
  req.resume();
});
delete process.env.OPENCODE_GO_API_KEY;
async function project(name) {
  const path = join(dir, name);
  mkdirSync(path);
  const first = await client.projects.open({ path });
  await first.trust(true, 'trust-' + name.toLowerCase());
  return client.projects.open({ path });
}
async function cut(p) {
  const child = children.get(p.id);
  assert(child?.connected);
  const exited = once(child, 'exit');
  assert(child.kill('SIGKILL'));
  await exited;
}
// Stop the very first writer after open and again after a short write.
// An SDK greeting must see either no identity or a complete private one.
function checkIdentityPublication() {
  const home = join(dir, 'first-launch');
  mkdirSync(home, { mode: 0o700 });
  const file = join(home, 'identity');
  const write = fs.writeFileSync;
  let attempts = 0;
  try {
    fs.writeFileSync = (path, data, options) => {
      attempts++;
      const close = typeof path !== 'number';
      const fd = close ? fs.openSync(path, options.flag, options.mode) : path;
      try {
        assert.throws(() => key(home), /UNAVAILABLE/);
        write(fd, data.subarray(0, 8));
        assert.throws(() => key(home), /UNAVAILABLE/);
        if (attempts === 1) throw Error('interrupted write');
        write(fd, data.subarray(8));
      } finally {
        if (close) fs.closeSync(fd);
      }
    };
    syncBuiltinESMExports();
    assert.throws(() => key(home, true), /interrupted write/);
    assert.deepEqual(fs.readdirSync(home), []);
    const issued = key(home, true);
    assert.equal(issued.length, 32);
    assert(issued.equals(key(home)));
    assert(issued.equals(key(home, true)));
    assert.equal(attempts, 2);
    assert.deepEqual(fs.readdirSync(home), ['identity']);
  } finally {
    fs.writeFileSync = write;
    syncBuiltinESMExports();
  }
  fs.linkSync(file, join(home, 'linked'));
  assert.throws(() => key(home), /DENIED/);
  fs.unlinkSync(join(home, 'linked'));
  for (const size of [0, 8, 33]) {
    write(file, Buffer.alloc(size));
    assert.throws(() => key(home, true), /DENIED/);
    assert.equal(fs.statSync(file).size, size);
  }
  console.log(
    'Daemon identity: concurrent SDK read, interrupted creation and invalid existing files checked',
  );
}
try {
  checkIdentityPublication();
  childProcess.fork = (file, args, ...rest) => {
    assert.equal(file.href, new URL('../services/daemon/dist/child.js', import.meta.url).href);
    assert.equal(args[0], root);
    const project = JSON.parse(args[1]);
    assert([join(dir, 'A'), join(dir, 'B')].includes(project.path));
    assert.equal(rest[0].windowsHide, true, 'A project child must never open a console');
    assert.equal(rest[0].silent, true);
    assert(!Object.hasOwn(rest[0].env, 'PATH'));
    if (process.platform === 'win32') {
      for (const name of ['SystemRoot', 'TEMP', 'TMP', 'USERPROFILE'])
        assert.equal(rest[0].env[name], process.env[name]);
    }
    assert.equal(rest[0].detached, process.platform === 'win32');
    const child = fork(file, args, ...rest);
    children.set(project.id, child);
    return child;
  };
  syncBuiltinESMExports();
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const a = await project('A'),
    b = await project('B');
  const doctor = () => client.call('daemon.doctor', {});
  const health = await doctor();
  assert.equal(health.find((d) => d.component === 'node').status, 'ok');
  assert(!health.some((d) => d.component.startsWith('last-host-exit-')));
  const stable = await b.conversations.create({ title: 'independent' });
  const bGeneration = (await b.inspect()).generation;
  // A failed IPC send must release both the timer and the pending slot.
  // Exercise more than a whole window without terminating this project host.
  const peer = children.get(b.id);
  const send = peer.send;
  let failed = 0;
  try {
    peer.send = (_message, callback) => {
      const error = Object.assign(Error('private IPC detail'), { code: 'ERR_IPC_CHANNEL_CLOSED' });
      if (++failed % 2) throw error;
      queueMicrotask(() => callback(error));
      return false;
    };
    for (let i = 0; i < 66; i++) await assert.rejects(stable.get(), { message: 'UNAVAILABLE' });
    assert.equal(failed, 66);
    peer.send = (_message, callback) => {
      queueMicrotask(() => callback(Object.assign(Error('private IPC detail'), { code: 'EPIPE' })));
      return false;
    };
    await assert.rejects(stable.get(), { message: 'REVIEW' });
    peer.send = (message, callback) => {
      // A false return alone indicates backpressure and does not reject delivery.
      send.call(peer, message, callback);
      return false;
    };
    assert.equal((await stable.get()).title, 'independent');
    // Fire the real pending-request timeout at once in this test process
    // and hold its reply until a different request is waiting.
    const timer = globalThis.setTimeout;
    let delayed;
    try {
      globalThis.setTimeout = (fn, ms, ...args) => timer(fn, ms === 12500 ? 0 : ms, ...args);
      peer.send = (message) => {
        delayed = message;
        return true;
      };
      await assert.rejects(stable.get(), { message: 'REVIEW' });
    } finally {
      globalThis.setTimeout = timer;
    }
    assert(delayed?.id);
    peer.send = (message, callback) => {
      assert.notEqual(message.id, delayed.id);
      peer.emit('message', { id: delayed.id, result: { title: 'late' } });
      return send.call(peer, message, callback);
    };
    assert.equal((await stable.get()).title, 'independent');
  } finally {
    peer.send = send;
  }
  // ChildProcess also emits error for an unsuccessful signal or IPC write.
  // A live process still owns its project and cannot be replaced on error.
  for (const code of ['EPERM', 'EPIPE']) {
    peer.emit('error', Object.assign(Error('private child detail'), { code }));
    assert.equal((await client.call('daemon.status', {})).hosts, 2);
    assert.equal((await b.inspect()).generation, bGeneration);
    assert(!(await doctor()).some((d) => d.component.startsWith('last-host-exit-')));
  }
  assert.equal((await stable.get()).title, 'independent');
  const conversation = await a.conversations.create({ title: 'interrupted' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await client.call('model.set', {
    project: a.id,
    provider: 'local',
    endpoint: 'http://127.0.0.1:' + server.address().port + '/v1',
    model: 'local',
    cost: 100000,
    rate: 1000000,
    tokens: 50000,
    key: 'local',
    revision: 0,
  });
  const input = { text: 'synthetic crash', mode: 'ask', requestKey: 'once' };
  // Simulate a lost channel immediately before the already committed reply
  // reaches the parent. The delayed reply must not revive that channel.
  let run;
  children.get(a.id).prependOnceListener('message', (reply) => {
    run = reply.result;
    children.get(a.id).emit('disconnect');
  });
  await assert.rejects(conversation.submit(input), { message: 'REVIEW' });
  assert(run?.id);
  await assert.rejects(conversation.get(), { message: 'UNAVAILABLE' });
  assert.equal((await client.call('daemon.status', {})).hosts, 2);
  for (let i = 0; i < 200 && !count; i++) await delay(20);
  assert.equal(count, 1);
  for (const generation of [2, 3]) {
    children.get(a.id).stderr.emit('data', Buffer.from('EACCES private launch detail'));
    await cut(a);
    const reports = (await doctor()).filter((d) => d.component.startsWith('last-host-exit-'));
    assert.equal(reports.length, 1);
    assert.equal(reports[0].component, 'last-host-exit-' + a.id);
    assert.match(
      reports[0].detail,
      /^child exit=null signal=SIGKILL spawnError=no stdoutBytes=\d+ stderrBytes=\d+ detail=permission$/,
    );
    assert.equal((await b.inspect()).generation, bGeneration);
    assert.equal((await stable.get()).title, 'independent');
    const current = await client.projects.open({ path: join(dir, 'A') });
    assert.equal((await current.inspect()).generation, generation);
    const recovered = await current.conversations.open(conversation.id);
    assert.equal((await recovered.submit(input)).id, run.id);
    await assert.rejects(recovered.submit({ ...input, text: 'different' }), { message: 'CONFLICT' });
    assert.equal((await current.run(run.id).status()).state, 'review');
    const usage = await client.call('usage.get', { project: a.id });
    assert.equal(usage.requests, 1);
    assert(usage.unknown > 0);
    assert.equal(count, 1);
  }
  console.log(
    'Host fault OK · timeout, late replies, live errors, disconnect, two real exits, one model request held for review',
  );
} finally {
  childProcess.fork = fork;
  syncBuiltinESMExports();
  server.closeAllConnections();
  server.close();
  client?.close();
  await daemon?.close();
  // Even a regression which forgets a live host must not orphan a test child.
  for (const child of children.values()) if (child.connected) child.disconnect();
  rmSync(dir, { force: true, recursive: true, maxRetries: 5 });
}
