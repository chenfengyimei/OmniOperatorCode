// Preloaded only in disposable CLI test children. Exercise the real
// launcher up to spawn, without ever opening the user's desktop.
import '../product/tty-fixture.mjs';
import assert from 'node:assert/strict';
import processes from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

for (const key of ['CI', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY']) delete process.env[key];
process.env.DISPLAY = ':99';
process.env.OMNICODE_AUTO_BUILD = '0';
const native = process.env.OMNI_TEST_DIALOG;
const picker = /(?:^\/usr\/bin\/(?:osascript|zenity|kdialog)$|\\WindowsPowerShell\\v1\.0\\powershell\.exe$)/i;
const stat = fs.lstatSync;
fs.lstatSync = (path, ...args) => {
  if (typeof path === 'string' && picker.test(path)) return native ? { isFile: () => true } : undefined;
  if (
    typeof path === 'string' &&
    /^(?:\/usr\/bin\/(?:open|xdg-open)|\/Applications\/Google Chrome\.app\/Contents\/MacOS\/Google Chrome|\/opt\/google\/chrome\/chrome|[A-Za-z]:\\(?:Windows\\explorer|Program Files \(x86\)\\Microsoft\\Edge\\Application\\msedge)\.exe)$/.test(
      path,
    )
  )
    return { isFile: () => true };
  return stat(path, ...args);
};
processes.execFile = () => {
  throw Error('unexpected desktop call');
};
processes.execFile[promisify.custom] = async (exe, args, options) => {
  assert(picker.test(exe));
  assert.equal(options.shell, false);
  assert.equal(options.timeout, 90000);
  assert.equal(options.env.OMNICODE_HOME, undefined);
  assert.equal(options.env.OMNI_TEST_PRIVATE, undefined);
  const message = options.env.OMNI_FOLDER_INFO ?? args.join(' ');
  if (message.includes('连接此浏览器')) {
    assert.match(message, /http:\/\/127\.0\.0\.1:\d+\n核对码 {2}[0-9A-F]{8}/);
    assert(message.includes(process.cwd()) && message.includes('完整工作台'));
    process.stderr.write('native-browser\n');
  } else {
    assert(message.includes('首次打开') && message.includes('完整工作台'));
    process.stderr.write('native-trust\n');
  }
  if (process.platform !== 'linux') assert(!args.join(' ').includes(process.cwd()));
  if (native === 'cancel' && process.platform === 'linux')
    throw Object.assign(Error(), { code: 1, stderr: Buffer.alloc(0) });
  return { stdout: Buffer.from(native === 'cancel' ? '' : 'ok') };
};
processes.spawn = (_exe, args, options) => {
  assert.equal(args.length, 1);
  assert.equal(options.shell, false);
  assert.equal(options.stdio, 'ignore');
  assert.equal(options.env.OMNICODE_HOME, undefined);
  assert.equal(options.env.OMNI_TEST_PRIVATE, undefined);
  const app = args[0].startsWith('--app=');
  const file = app ? fileURLToPath(args[0].slice(6)) : args[0];
  assert.equal(dirname(file), process.env.OMNICODE_HOME);
  assert.match(basename(file), /^web-open-[0-9a-f-]{36}\.html$/);
  assert(fs.existsSync(file));
  const child = new EventEmitter();
  child.unref = () => {};
  process.nextTick(() => {
    if (process.env.OMNI_TEST_FAIL) child.emit('error', Error('fixture'));
    else {
      process.stderr.write(app ? 'app-window\n' : 'web-window\n');
      child.emit('spawn');
    }
  });
  return child;
};
syncBuiltinESMExports();
