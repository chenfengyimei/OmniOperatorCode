// The distribution copies this file to manage.mjs. No package manager or project code.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = realpathSync(fileURLToPath(new URL('.', import.meta.url)));
const windows = process.platform === 'win32';
const node = windows ? 'node.exe' : 'node';
const hash = (data) => createHash('sha256').update(data).digest('hex');
const regular = (file) => {
  const s = lstatSync(file);
  assert(s.isFile() && s.nlink === 1);
  return readFileSync(file);
};
const verify = (directory, expected) => {
  const manifestFile = join(directory, 'manifest.json');
  const raw = regular(manifestFile),
    id = hash(raw);
  if (expected) assert.equal(id, expected);
  const m = JSON.parse(raw);
  assert.equal(m.platform, process.platform + '-' + process.arch);
  assert.equal(m.name, 'omnicode');
  assert.equal(m.node, process.versions.node);
  assert.equal(m.version, m.packages['@omnioperator/omnicode']);
  if (m.compatibility !== undefined) {
    assert.deepEqual(m.compatibility, { protocol: '1.0.0', state: 1, bridge: 2 });
  } else {
    // First preview archives had no field. Recognize their exact known versions only.
    assert.equal(m.version, '1.0.0');
    assert.equal(m.packages['@omnioperator/pd-contracts'], '1.0.0');
  }
  for (const [key, digest] of Object.entries(m.files)) {
    assert(key.split('/').every((k) => k && k !== '.' && k !== '..' && !/[\\:\0]/.test(k)));
    const file = join(directory, key);
    assert.equal(realpathSync(file), file);
    assert.equal(hash(regular(file)), digest);
  }
  assert(m.files['bin/' + node] && m.files['lib/node_modules/@omnioperator/omnicode/dist/index.js']);
  return { m, id };
};
const start = String.raw`import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
const {current}=JSON.parse(readFileSync(new URL('../installation.json',import.meta.url)))
if(!/^[a-f0-9]{64}$/.test(current)) throw Error('invalid installation')
const base=new URL('../versions/'+current+'/',import.meta.url)
const name=process.platform==='win32'?'node.exe':'node'
const run=fileURLToPath(new URL('bin/'+name,base))
const cli=fileURLToPath(new URL('lib/node_modules/@omnioperator/omnicode/dist/index.js',base))
const digest=f=>createHash('sha256').update(readFileSync(f)).digest('hex')
const manifest=new URL('manifest.json',base)
if(digest(manifest)!==current||JSON.parse(readFileSync(manifest)).files['bin/'+name]!==digest(run))throw Error('changed runtime')
const args=[run,cli,...process.argv.slice(2)]
if(process.platform!=='win32'&&process.execve)process.execve(run,args,process.env)
const r=spawnSync(run,args.slice(1),{stdio:'inherit'})
process.exitCode=r.status??(r.signal==='SIGINT'?130:1)
`;
const cmd = windows ? 'omnicode.cmd' : 'omnicode';
const launch = windows
  ? '@echo off\r\nsetlocal\r\nset NODE_OPTIONS=\r\nset NODE_PATH=\r\n"%~dp0node.exe" "%~dp0start.mjs" %*\r\n'
  : '#!/bin/sh\nset -eu\nunset NODE_PATH NODE_OPTIONS\nbin="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"\nexec "$bin/node" "$bin/start.mjs" "$@"\n';
function privateFolder(path) {
  const s = lstatSync(path);
  assert(s.isDirectory() && (windows || (s.uid === process.getuid() && !(s.mode & 0o077))));
  return realpathSync(path);
}
function separate(a, b) {
  const r = relative(a, b);
  return isAbsolute(r) || r === '..' || r.startsWith('..' + sep);
}
function probe(directory, expected) {
  const cli = join(directory, 'lib/node_modules/@omnioperator/omnicode/dist/index.js');
  const version = execFileSync(join(directory, 'bin', node), [cli, '--version'], {
    cwd: directory,
    env: windows ? { SystemRoot: process.env.SystemRoot } : {},
    timeout: 15000,
    maxBuffer: 4096,
    windowsHide: true,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  assert.equal(version, expected);
}
// Windows can return EPERM at the last directory rename after the version
// probe has already exited. Retry only a provably unmoved private staging
// directory. Never repeat a probe, upgrade, rollback or an uncertain effect.
function publishInstall(stage, destination, record) {
  const fingerprint = () => {
    const s = lstatSync(stage, { bigint: true });
    assert(s.isDirectory() && realpathSync(stage) === stage);
    return [s.dev, s.ino, s.birthtimeNs];
  };
  const before = fingerprint();
  const pauses = [50, 150, 400, 800];
  for (let attempt = 0; ; attempt++) {
    if (attempt) {
      assert.deepEqual(fingerprint(), before);
      assert.equal(regular(join(stage, 'installation.json')).toString(), JSON.stringify(record));
      assert.equal(privateFolder(join(stage, '.changing')), join(stage, '.changing'));
      verify(join(stage, 'versions', record.current), record.current);
      assert.equal(hash(regular(join(stage, 'bin', node))), record.bootstrap);
      assert.equal(hash(regular(join(stage, 'bin', 'start.mjs'))), hash(start));
      assert.equal(hash(regular(join(stage, 'bin', cmd))), hash(launch));
    }
    assert(!lstatSync(destination, { throwIfNoEntry: false }));
    try {
      renameSync(stage, destination);
      return;
    } catch (error) {
      if (!windows || !['EPERM', 'EBUSY'].includes(error.code) || attempt >= pauses.length) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pauses[attempt]);
    }
  }
}
function install(action, raw, state, source) {
  assert(raw && isAbsolute(raw));
  const path = resolve(raw);
  assert.notEqual(dirname(path), path);
  const dir = join(realpathSync(dirname(path)), path.slice(dirname(path).length));
  assert(separate(base, dir) && separate(dir, base));
  assert(separate(state, dir) && separate(dir, state));
  const initial = action === 'install';
  assert(initial ? !existsSync(dir) : privateFolder(dir) === dir);
  const next = initial ? dir + '.install-' + randomUUID() : dir;
  if (initial) mkdirSync(next, { mode: 0o700 });
  const lock = join(next, '.changing');
  mkdirSync(lock, { mode: 0o700 });
  let moved = false;
  try {
    const file = join(next, 'installation.json'),
      versions = join(next, 'versions'),
      bin = join(next, 'bin');
    const previous = initial ? undefined : JSON.parse(regular(file));
    if (previous) {
      assert(previous.format === 1 && /^[0-9a-f]{64}$/.test(previous.current));
      assert.equal(privateFolder(bin), bin);
      assert.equal(privateFolder(versions), versions);
      assert.equal(hash(regular(join(bin, 'start.mjs'))), hash(start));
      assert.equal(hash(regular(join(bin, cmd))), hash(launch));
      assert.equal(hash(regular(join(bin, node))), previous.bootstrap);
    }
    if (action === 'uninstall') {
      const retired = dir + '.retired-' + randomUUID();
      renameSync(dir, retired);
      moved = true;
      rmSync(join(retired, '.changing'), { recursive: true });
      return { retired };
    }
    const alias = action === 'rollback' ? previous.previous : undefined;
    if (action === 'rollback') assert(/^[0-9a-f]{64}$/.test(alias));
    const { m, id } = alias ? verify(join(versions, alias), alias) : source;
    if (initial) {
      for (const sub of [bin, versions]) mkdirSync(sub, { mode: 0o700 });
      copyFileSync(join(base, 'bin', node), join(bin, node));
      chmodSync(join(bin, node), 0o700);
      writeFileSync(join(bin, 'start.mjs'), start, { flag: 'wx' });
      writeFileSync(join(bin, cmd), launch, { flag: 'wx', mode: 0o700 });
    }
    const target = join(versions, id);
    if (!existsSync(target)) {
      const stage = join(versions, '.partial-' + randomUUID());
      mkdirSync(stage, { mode: 0o700 });
      try {
        for (const entry of ['manifest.json', ...Object.keys(m.files)]) {
          const dest = join(stage, entry);
          mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
          copyFileSync(join(base, entry), dest);
        }
        verify(stage, id);
        renameSync(stage, target);
      } finally {
        if (existsSync(stage)) rmSync(stage, { recursive: true });
      }
    }
    assert.equal(privateFolder(target), target);
    verify(target, id);
    if (previous?.current === id) return { current: id, unchanged: true };
    // Exercise the installed entrypoint before changing the pointer. This command
    // exits before client connection and receives no project, token or user env.
    probe(target, m.version);
    const record = {
      format: 1,
      current: id,
      previous: previous?.current,
      bootstrap: hash(regular(join(bin, node))),
      entry: hash(start),
      launcher: hash(launch),
    };
    const temp = file + '.' + randomUUID();
    writeFileSync(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true });
    renameSync(temp, file);
    if (initial) {
      publishInstall(next, dir, record);
      moved = true;
      rmSync(join(dir, '.changing'), { recursive: true });
    }
    return { current: id, version: m.version };
  } finally {
    if (!moved) {
      if (initial) rmSync(next, { recursive: true, force: true });
      else rmSync(lock, { recursive: true });
    }
  }
}
const [action, path, ...extra] = process.argv.slice(2);
try {
  assert(['install', 'upgrade', 'rollback', 'uninstall'].includes(action) && !extra.length);
  assert(path && isAbsolute(path));
  process.umask(0o077);
  const source = verify(base);
  for (const name of ['product-store', 'product-transport'])
    assert(source.m.files[`lib/node_modules/@omnioperator/${name}/dist/index.js`]);
  const { home } = await import('./lib/node_modules/@omnioperator/product-transport/dist/index.js');
  const { exclusive } = await import('./lib/node_modules/@omnioperator/product-store/dist/index.js');
  const state = home();
  assert(separate(state, base) && separate(base, state));
  // Use the daemon's own writer lock, without opening, migrating or deleting its database.
  const release = exclusive(join(state, 'registry.sqlite.lock'));
  try {
    console.log(JSON.stringify(install(action, path, state, source)));
  } finally {
    release();
  }
} catch (error) {
  if (['EACCES', 'EPERM', 'EBUSY', 'ENOSPC', 'ENOENT', 'ETIMEDOUT', 'ERR_ASSERTION'].includes(error.code))
    console.error('INSTALL_ERROR=' + error.code);
  console.error(
    'Refused. Stop the daemon for this profile and check platform, file hashes, permissions, version history and destination. Usage: manage.mjs <install|upgrade|rollback|uninstall> <absolute-directory>',
  );
  process.exitCode = 1;
}
