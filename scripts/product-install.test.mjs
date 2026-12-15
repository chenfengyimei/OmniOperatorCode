// Run explicitly against the current platform's own, already verified kit.
// All changes, even rejected candidates and retired copies, stay under tmp.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const faults = process.argv[3] === '--interrupt-upgrade';
assert.equal(process.argv.length, faults ? 4 : 3, 'Expected a trusted unpacked kit directory');
const kit = realpathSync(process.argv[2]);
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'omni-install-')));
const binary = process.platform === 'win32' ? 'node.exe' : 'node';
const target = join(temp, '安装 1');
const candidate = join(temp, '候选');
const read = () => JSON.parse(readFileSync(join(target, 'installation.json')));
const opts = {
  cwd: temp,
  env: {
    OMNICODE_HOME: join(temp, 'profile'),
    ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
  encoding: 'utf8',
  timeout: 30000,
  windowsHide: true,
};
const manage = (src, action) =>
  JSON.parse(execFileSync(join(kit, 'bin', binary), [join(src, 'manage.mjs'), action, target], opts));
const check = (id) => {
  assert.equal(read().current, id);
  const version = execFileSync(
    join(target, 'bin', binary),
    [join(target, 'bin', 'start.mjs'), '--version'],
    opts,
  );
  assert.equal(version.trim(), original.version);
};
const manifest = join(candidate, 'manifest.json');
const original = JSON.parse(readFileSync(join(kit, 'manifest.json')));
try {
  let first;
  if (faults && process.platform === 'win32') {
    const preload = join(temp, 'rename-cut.mjs');
    writeFileSync(
      preload,
      [
        "import fs from 'node:fs';",
        "import { syncBuiltinESMExports } from 'node:module';",
        'const rename = fs.renameSync;',
        'const target = ' + JSON.stringify(target) + ';',
        'let hits = 0;',
        'fs.renameSync = (from,to) => {',
        '  if (to === target && !hits++) {',
        "    if (process.env.OMNI_TEST_RACE === '1') {",
        "      fs.mkdirSync(to);fs.writeFileSync(to + '/sentinel','owner',{flag:'wx'});",
        '    }',
        "    throw Object.assign(Error('sharing'), {code:'EPERM'});",
        '  }',
        '  return rename(from,to);',
        '};',
        'syncBuiltinESMExports();',
      ].join('\n'),
      { flag: 'wx', mode: 0o600 },
    );
    const attempt = (race) =>
      execFileSync(
        join(kit, 'bin', binary),
        ['--import', pathToFileURL(preload).href, join(kit, 'manage.mjs'), 'install', target],
        { ...opts, env: { ...opts.env, OMNI_TEST_RACE: race ? '1' : '0' } },
      );
    assert.throws(
      () => attempt(true),
      (error) => error.status === 1 && error.stderr.includes('Refused.'),
    );
    assert.equal(readFileSync(join(target, 'sentinel'), 'utf8'), 'owner');
    assert(!existsSync(join(target, 'installation.json')));
    rmSync(join(target, 'sentinel'));
    rmdirSync(target);
    first = JSON.parse(attempt(false)).current;
    console.log('Windows initial switch · concurrent destination preserved, transient EPERM recovered');
  } else first = manage(kit, 'install').current;
  check(first);
  cpSync(kit, candidate, { recursive: true });
  function tryRejected(m) {
    writeFileSync(manifest, JSON.stringify(m));
    assert.throws(
      () => manage(candidate, 'upgrade'),
      (e) => e.status === 1 && e.stderr.includes('Refused.'),
    );
    check(first);
  }
  // File hashes agree in both cases. One declares a future storage format,
  // the other disagrees with the actual CLI version at startup.
  tryRejected({ ...original, compatibility: { ...original.compatibility, state: 99 } });
  tryRejected({
    ...original,
    version: '1.0.1',
    packages: { ...original.packages, '@omnioperator/omnicode': '1.0.1' },
  });
  if (original.inventory) {
    const extra = join(candidate, 'lib', 'node_modules', 'extra.cjs');
    writeFileSync(extra, '// synthetic unlisted entry', { flag: 'wx' });
    tryRejected(original);
    rmSync(extra);
    tryRejected({ ...original, inventory: undefined });
    const patched = structuredClone(original);
    patched.inventory.entries['README.md'][0]++;
    tryRejected(patched);
  }
  const file = join(candidate, 'README.md');
  const contents = readFileSync(file, 'utf8') + '\nSynthetic upgrade\n';
  writeFileSync(file, contents);
  tryRejected(original);
  const updated = {
    ...original,
    files: { ...original.files, 'README.md': createHash('sha256').update(contents).digest('hex') },
  };
  if (original.inventory) {
    updated.inventory = structuredClone(original.inventory);
    updated.inventory.entries['README.md'][0] = Buffer.byteLength(contents);
  }
  writeFileSync(manifest, JSON.stringify(updated));
  if (faults) {
    // Test-only preload scoped to this installation pointer. Never patch a
    // running product or an installation outside the disposable test root.
    const pointer = join(target, 'installation.json');
    const marker = join(target, '.changing');
    for (const cut of ['no-space', 'before', 'after']) {
      const preload = join(temp, cut + '.mjs');
      writeFileSync(
        preload,
        [
          "import fs from 'node:fs';",
          "import { syncBuiltinESMExports } from 'node:module';",
          'const rename = fs.renameSync;',
          'const cut = ' + JSON.stringify(cut) + ';',
          'fs.renameSync = (from, to) => {',
          '  if (to !== ' + JSON.stringify(pointer) + ') return rename(from,to);',
          "  if (cut === 'no-space') throw Object.assign(Error('fixture'), { code:'ENOSPC' });",
          "  if (cut === 'after') rename(from,to);",
          '  process.exit(87);',
          '};',
          'syncBuiltinESMExports();',
        ].join('\n'),
        { flag: 'wx', mode: 0o600 },
      );
      assert.throws(
        () =>
          execFileSync(
            join(kit, 'bin', binary),
            ['--import', pathToFileURL(preload).href, join(candidate, 'manage.mjs'), 'upgrade', target],
            opts,
          ),
        (e) => e.status === (cut === 'no-space' ? 1 : 87),
      );
      if (cut === 'after') {
        assert.notEqual(read().current, first);
        assert.equal(read().previous, first);
        check(read().current);
      } else check(first);
      if (cut === 'no-space') assert(!existsSync(marker));
      else {
        assert(existsSync(marker));
        assert.throws(() => manage(candidate, 'upgrade'));
        // execFileSync has collected the only installer. Simulate the owner
        // clearing its empty marker after checking the active version.
        assert.equal(existsSync(marker), true);
        rmdirSync(marker);
      }
    }
    console.log(
      'Upgrade fault checks passed · injected ENOSPC, before and after pointer switch, stale marker refused',
    );
  }
  const next = manage(candidate, 'upgrade').current;
  assert.notEqual(next, first);
  check(next);
  assert.equal(read().previous, first);
  assert.equal(manage(candidate, 'upgrade').unchanged, true);
  assert.equal(manage(kit, 'rollback').current, first);
  check(first);
  const { retired } = manage(kit, 'uninstall');
  assert(existsSync(join(retired, 'installation.json')) && !existsSync(target));
  console.log(
    'Installed preview · incompatible, unhealthy and corrupt candidates refused, upgrade and rollback passed',
  );
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
