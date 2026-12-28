import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { connect } from '@omnioperator/product-sdk';

const base = mkdtempSync(join(tmpdir(), 'omni-app-default-'));
const root = join(base, 'profile');
const workspace = join(base, 'workspace');
let child;
let client;
let daemonPid;
try {
  client = await connect({ root });
  daemonPid = (await client.call('daemon.status', {})).pid;
  child = fork('services/web/dist/app-entry.js', [], {
    env: { ...process.env, OMNICODE_HOME: root, CI: '1', OMNICODE_AUTO_BUILD: '0' },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  const stderr = [];
  child.stderr.setEncoding('utf8').on('data', (value) => stderr.push(value));
  const first = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('default workspace startup timed out')), 10000);
    child.on('message', (value) => {
      clearTimeout(timer);
      resolve(value);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(Error('default workspace startup exited with ' + code));
    });
  });
  assert.equal(first.type, 'ready', JSON.stringify(first) + stderr.join(''));
  assert.equal(first.owned, true);
  assert.equal(stderr.join(''), '');
  try {
    const projects = await client.call('projects.list', {});
    assert.equal(projects.length, 1);
    const info = await client.call('projects.status', { project: projects[0].id });
    assert.equal(info.trusted, true);
    assert.equal(info.path, realpathSync(workspace));
    assert.deepEqual(readdirSync(workspace), ['.omnioperator-default-workspace-v1']);
  } finally {
    client.close();
  }
} finally {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await once(child, 'exit').catch(() => {});
  }
  client?.close();
  if (daemonPid) {
    try {
      process.kill(daemonPid, 'SIGTERM');
    } catch {
      /* The daemon may already have exited with the temporary profile. */
    }
  }
  rmSync(base, { recursive: true, force: true });
}

console.log('default workspace startup passed');
