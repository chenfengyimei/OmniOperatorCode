// Run explicitly against the current platform's own, already verified kit.
// All changes, even rejected candidates and retired copies, stay under tmp.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

assert.equal(process.argv.length, 3, 'Expected a trusted unpacked kit directory');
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
  const first = manage(kit, 'install').current;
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
  const file = join(candidate, 'README.md');
  const contents = readFileSync(file, 'utf8') + '\nSynthetic upgrade\n';
  writeFileSync(file, contents);
  tryRejected(original);
  const updated = {
    ...original,
    files: { ...original.files, 'README.md': createHash('sha256').update(contents).digest('hex') },
  };
  writeFileSync(manifest, JSON.stringify(updated));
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
