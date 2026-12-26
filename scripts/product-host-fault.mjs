// This process owns every child handle used for fault injection. Production
// code has no fault switch and never accepts a PID from a client.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startDaemon } from '@omnioperator/product-daemon';
import { connect } from '@omnioperator/product-sdk';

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
try {
  childProcess.fork = (file, args, ...rest) => {
    assert.equal(file.href, new URL('../services/daemon/dist/child.js', import.meta.url).href);
    assert.equal(args[0], root);
    const project = JSON.parse(args[1]);
    assert([join(dir, 'A'), join(dir, 'B')].includes(project.path));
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
  } finally {
    peer.send = send;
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
  const run = await conversation.submit({ text: 'synthetic crash', mode: 'ask', requestKey: 'once' });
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
    assert.equal((await current.run(run.id).status()).state, 'review');
    const usage = await client.call('usage.get', { project: a.id });
    assert.equal(usage.requests, 1);
    assert(usage.unknown > 0);
    assert.equal(count, 1);
  }
  console.log(
    'Host fault OK · two actual child exits, adjacent project uninterrupted, one model request held for review',
  );
} finally {
  childProcess.fork = fork;
  syncBuiltinESMExports();
  server.closeAllConnections();
  server.close();
  client?.close();
  await daemon?.close();
  rmSync(dir, { force: true, recursive: true, maxRetries: 5 });
}
