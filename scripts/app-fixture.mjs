// Local test assembly. Electron always receives a disposable, explicitly selected profile.
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { connect } from '@omnioperator/product-sdk';
import { _electron } from 'playwright-core';

const appDir = resolve('interfaces/app');
const require = createRequire(join(appDir, 'package.json'));

export function assertDesktopProfile(root) {
  const path = relative(realpathSync(tmpdir()), realpathSync(root));
  assert(!isAbsolute(path) && /^(omni-app-|web-main-ui-)[^/\\]+[/\\](state|profile)$/.test(path));
}

export function desktopEnvironment(root, packaged) {
  assertDesktopProfile(root);
  const env = { OMNICODE_HOME: root, CI: '1', OMNICODE_AUTO_BUILD: '0' };
  for (const key of [
    'HOME',
    'USER',
    'LOGNAME',
    'LANG',
    'TMPDIR',
    'TMP',
    'TEMP',
    'SystemRoot',
    'WINDIR',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'XAUTHORITY',
    'XDG_RUNTIME_DIR',
    'DBUS_SESSION_BUS_ADDRESS',
    'XDG_CURRENT_DESKTOP',
  ])
    if (process.env[key]) env[key] = process.env[key];
  if (packaged)
    env.PATH = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32') : '/usr/bin:/bin';
  else {
    env.OMNICODE_DEVELOPMENT_NODE = process.execPath;
    env.PATH = process.env.PATH;
  }
  return env;
}
export async function launchDesktop(root, executable) {
  return _electron.launch({
    executablePath: executable ? resolve(executable) : require('electron'),
    args: executable ? [] : [appDir],
    env: desktopEnvironment(root, !!executable),
    timeout: 20000,
    chromiumSandbox: true,
  });
}

export async function closeDesktop(app) {
  if (!app) return;
  const child = app.process();
  let closed = false;
  const watchdog = setTimeout(() => {
    if (!closed && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        // The process may have exited between the state check and kill.
      }
    }
  }, 7000);
  try {
    const closing = app.close().catch(() => undefined);
    await Promise.race([closing, wait(10000)]);
    // Electron's RPC close can remain pending after the process has already
    // received the quit request. Do not hold the test cleanup stack hostage to
    // that stale transport promise.
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        // The process may have exited while the close promise was settling.
      }
    }
  } finally {
    closed = true;
    clearTimeout(watchdog);
  }
}

// Do not start a daemon to tear one down after an early launch failure.
export async function stopDesktopDaemon(root, client, expectedPid) {
  assertDesktopProfile(root);
  client ??= await connect({ root, start: false }).catch(() => undefined);
  if (!client) return;
  try {
    const { pid } = await client.call('daemon.status', {});
    if (expectedPid !== undefined) assert.equal(pid, expectedPid);
    assert.deepEqual(await client.call('daemon.stop', {}), { stopping: true });
    for (let i = 0; i < 150; i++) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        assert.equal(error.code, 'ESRCH');
        return;
      }
      await wait(50);
    }
    throw Error('Temporary desktop daemon did not exit');
  } finally {
    client.close();
  }
}
