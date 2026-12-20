import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { requireThat } from '@omnioperator/product-core';

// Only the owner-side manager provisions or removes a binding. Profile names
// and paths are never forwarded to the system keyring.
function descriptor(root: string) {
  const tag = createHash('sha256').update(root).digest('hex');
  return { file: join(root, 'go.vault'), label: 'org.omnioperator.go.' + tag };
}
function run(program: string, args: string[], input = '') {
  const { status, stdout } = spawnSync(program, args, {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 8192,
    input,
    env: Object.fromEntries(
      [
        'HOME',
        'PATH',
        'SystemRoot',
        'USERPROFILE',
        'APPDATA',
        'LOCALAPPDATA',
        'XDG_RUNTIME_DIR',
        'DBUS_SESSION_BUS_ADDRESS',
        'LANG',
      ].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])),
    ),
  });
  requireThat(status === 0 && typeof stdout === 'string', 'UNAVAILABLE');
  return stdout.trim();
}
function check(secret: string) {
  requireThat(/^[A-Za-z0-9_./+=:-]{8,512}$/.test(secret), 'DENIED');
  return secret;
}
function windows(protect: boolean, value: string, label: string) {
  const system = process.env['SystemRoot'];
  requireThat(system && /^[A-Za-z]:\\Windows$/i.test(system), 'UNAVAILABLE');
  const codec = '[System.Text.Encoding]::UTF8',
    binary = '[System.Convert]';
  const result = run(
    join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $v=[Console]::In.ReadToEnd(); $salt=" +
        codec +
        ".GetBytes('" +
        label +
        "'); $raw=" +
        (protect ? codec + '.GetBytes($v)' : binary + '::FromBase64String($v)') +
        '; $out=[Security.Cryptography.ProtectedData]::' +
        (protect ? 'Protect' : 'Unprotect') +
        '($raw,$salt,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Write(' +
        (protect ? binary + '::ToBase64String($out)' : codec + '.GetString($out)') +
        ')',
    ],
    value,
  );
  requireThat(result.length > 0, 'UNAVAILABLE');
  return result;
}
function load(file: string) {
  const s = lstatSync(file, { throwIfNoEntry: false });
  if (!s) return;
  requireThat(
    s.isFile() &&
      s.nlink === 1 &&
      s.size > 0 &&
      s.size <= 8192 &&
      (process.platform === 'win32' || (s.uid === process.getuid?.() && !(s.mode & 0o077))),
    'DENIED',
  );
  return readFileSync(file, 'utf8');
}
export function credential(root: string) {
  const { file, label } = descriptor(root);
  const marker = load(file);
  if (!marker) return;
  if (process.platform === 'win32') return check(windows(false, marker, label));
  requireThat(marker === label, 'DENIED');
  if (process.platform === 'darwin')
    return check(run('/usr/bin/security', ['find-generic-password', '-s', label, '-a', 'omnicode', '-w']));
  requireThat(process.platform === 'linux', 'UNAVAILABLE');
  return check(run('/usr/bin/secret-tool', ['lookup', 'service', label, 'account', 'omnicode']));
}
export function provision(root: string, action: 'set' | 'remove' | 'status', value = '') {
  const { file, label } = descriptor(root);
  const marker = load(file);
  const darwin = process.platform === 'darwin';
  const store = darwin ? 'keychain' : process.platform === 'win32' ? 'dpapi' : 'secret-service';
  requireThat(!marker || process.platform === 'win32' || marker === label, 'DENIED');
  if (action === 'set') {
    check(value);
    let data = label;
    if (darwin)
      run(
        '/usr/bin/security',
        ['-i'],
        'add-generic-password -U -a omnicode -s ' + label + ' -w ' + value + '\n',
      );
    else if (process.platform === 'win32') data = windows(true, value, label);
    else {
      requireThat(process.platform === 'linux', 'UNAVAILABLE');
      run(
        '/usr/bin/secret-tool',
        ['store', '--label=OmniOperatorCode', 'service', label, 'account', 'omnicode'],
        value,
      );
    }
    const tmp = file + '.' + randomUUID();
    try {
      writeFileSync(tmp, data, { flag: 'wx', mode: 0o600, flush: true });
      renameSync(tmp, file);
    } finally {
      if (lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp);
    }
    requireThat(credential(root) === value, 'UNAVAILABLE');
  } else if (action === 'remove' && marker) {
    if (darwin) run('/usr/bin/security', ['delete-generic-password', '-a', 'omnicode', '-s', label]);
    else if (process.platform === 'linux')
      run('/usr/bin/secret-tool', ['clear', 'service', label, 'account', 'omnicode']);
    unlinkSync(file);
  }
  if (action === 'status' && marker) requireThat(credential(root), 'UNAVAILABLE');
  return { store, configured: !!load(file) };
}
