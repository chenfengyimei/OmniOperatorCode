// N193 / N212. Installed package only. No model, login item or user project.
// Create real NTFS links, a share violation and a temporary file-only access rule.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  mkdtempSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  linkSync,
  unlinkSync,
  renameSync,
  rmSync,
  readFileSync,
  lstatSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

assert.equal(process.platform + '-' + process.arch, 'win32-x64');
for (const key of [
  'OMNICODE_HOME',
  'OMNI_PRODUCT_ACCOUNT',
  'OPENCODE_GO_API_KEY',
  'OMNI_GIT_PROFILE',
  'OMNI_CONTAINER_FIXTURE',
])
  delete process.env[key];
const kit = realpathSync(process.argv[2]);
const pkg = (name, file = 'index') =>
  import(pathToFileURL(join(kit, 'lib/node_modules/@omnioperator', name, 'dist', file + '.js')).href);
const { startDaemon } = await pkg('product-daemon');
const { connect } = await pkg('product-sdk');
const { workbench } = await pkg('product-sdk', 'workbench-v1');
const shell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
const args = (body) => [
  '-NoLogo',
  '-NoProfile',
  '-NonInteractive',
  '-EncodedCommand',
  Buffer.from(
    "$ProgressPreference='SilentlyContinue'\n$ErrorActionPreference='Stop'\n" + body,
    'utf16le',
  ).toString('base64'),
];
const admin = execFileSync(
  shell,
  args(
    '[Console]::Write(([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))',
  ),
  { encoding: 'utf8' },
).trim();
assert(['True', 'False'].includes(admin));
const base = realpathSync(mkdtempSync(join(tmpdir(), 'wb-ntfs-')));
const root = join(base, 'profile'),
  path = join(base, 'workspace'),
  outside = join(base, 'fixture');
const source = join(path, 'src'),
  file = join(source, 'example.ts'),
  body = 'export const view = 1;\r\n';
const other = join(outside, 'example.ts');
const checks = [];
const protector = String.raw`
$target = Join-Path (Get-Location) 'workspace\src\example.ts'
if ((Get-Item -LiteralPath $target).Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) { throw 'unexpected link' }
$handle=$null
$original=$null
try {
 if($env:WB_GUARD -eq 'acl'){
    $original = Get-Acl -LiteralPath $target
    $copy = Get-Acl -LiteralPath $target
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $rule=[Security.AccessControl.FileSystemAccessRule]::new($sid,'ReadData','Deny')
    $copy.AddAccessRule($rule)
    Set-Acl -LiteralPath $target -AclObject $copy
    $refused=$false
    try { [void][IO.File]::ReadAllText($target) } catch [System.UnauthorizedAccessException] { $refused=$true }
    if(!$refused){throw 'expected native access refusal'}
 } else {
    $handle=[IO.File]::Open($target,'Open','ReadWrite','None')
 }
 [Console]::WriteLine('held')
 [void][Console]::ReadLine()
} finally {
 if($handle){ $handle.Dispose() }
 if($original){ Set-Acl -LiteralPath $target -AclObject $original }
}
`;
async function hold(kind, fn) {
  const child = spawn(shell, args(protector), {
    cwd: base,
    env: { SystemRoot: process.env.SystemRoot, WB_GUARD: kind },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const lines = createInterface({ input: child.stdout });
  const closed = once(child, 'close');
  try {
    const line = await Promise.race([once(lines, 'line'), closed]);
    assert.equal(line[0], 'held');
    if (kind === 'share') assert.throws(() => readFileSync(file), /EBUSY|EPERM|EACCES/);
    await fn();
  } finally {
    child.stdin.end('\n');
    assert.equal((await closed)[0], 0);
    lines.close();
  }
  assert.equal(readFileSync(file, 'utf8'), body);
}
let daemon, client;
try {
  mkdirSync(source, { recursive: true });
  mkdirSync(outside);
  writeFileSync(file, body);
  writeFileSync(other, body);
  const alias = join(path, 'alias');
  symlinkSync(outside, alias, 'junction');
  const shortcut = join(path, 'shortcut.ts');
  symlinkSync(other, shortcut, 'file');
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const p = await client.projects.open({ path });
  const trust = (await p.trust(true)).revision;
  const scope = { trust, project: p.id };
  const { generation } = await workbench({ ...scope, generation: 0, body: { action: 'open' } }, root);
  const call = (body) => workbench({ ...scope, generation, body }, root);
  const scan = () => call({ action: 'scan', key: randomUUID() });
  const denied = async (probe, expected = /^(DENIED|CONFLICT|INVALID)$/) => {
    await assert.rejects(probe, (err) => {
      assert(!err.message.toLowerCase().includes(base.toLowerCase()));
      assert.match(err.message, expected);
      return true;
    });
  };
  async function indexSource() {
    const { index } = await scan().catch((e) => {
      throw Error('scan after ' + (checks.at(-1) ?? 'start') + ' failed ' + e.message);
    });
    const { items } = await call({ action: 'files', index, after: 0 });
    assert.deepEqual(
      items.map((v) => v.file),
      ['src/example.ts'],
    );
    const query = { action: 'source', file: items[0].file, digest: items[0].digest, index, after: 0 };
    assert.deepEqual((await call(query)).items, ['export const view = 1;', '']);
    return query;
  }
  let current = await indexSource();
  for (const name of ['alias/example.ts', 'shortcut.ts', 'src/EXAMPLE.ts'])
    await denied(call({ ...current, file: name }));
  checks.push('crlf-and-case', 'junction-and-file-link-omitted');
  unlinkSync(shortcut);
  unlinkSync(alias);
  renameSync(source, join(path, 'saved'));
  symlinkSync(outside, source, 'junction');
  await denied(call(current));
  unlinkSync(source);
  renameSync(join(path, 'saved'), source);
  current = await indexSource();
  checks.push('parent-replaced-by-junction');
  renameSync(file, join(outside, 'prior.ts'));
  writeFileSync(file, body);
  await denied(call(current));
  current = await indexSource();
  checks.push('same-bytes-new-object');
  const hard = join(outside, 'linked.ts');
  linkSync(file, hard);
  assert.equal(lstatSync(file).nlink, 2);
  await denied(call(current));
  await denied(scan());
  unlinkSync(hard);
  current = await indexSource();
  checks.push('hardlink-read-and-scan-denied');
  for (const kind of ['share', 'acl']) {
    await hold(kind, async () => {
      const expected = kind === 'share' ? /^CONFLICT$/ : /^DENIED$/;
      // A new ACL also changes the NTFS change stamp. An old reference can
      // fail at identity verification first. A new scan must reject the ACL.
      await denied(call(current), kind === 'share' ? expected : /^(CONFLICT|DENIED)$/);
      const key = randomUUID();
      await denied(call({ action: 'scan', key }), expected);
      const { intent } = await call({ action: 'lookup', intent: key });
      assert.equal(intent.state, 'declined');
      assert.match(intent.reason, expected);
      const old = await call({ action: 'files', index: current.index, after: 0 });
      assert.equal(old.items.length, 1);
    });
    const previous = current;
    current = await indexSource();
    assert(current.index > previous.index);
    await denied(call(previous));
    checks.push(kind + '-refused-index-preserved-rescan');
  }
  for (let i = 1; i < 32; i++) writeFileSync(join(source, 'fixture-' + i + '.ts'), body);
  const scans = [];
  for (let n = 0; n < 9; n++) {
    const start = performance.now();
    const { index } = await scan();
    scans.push(Number((performance.now() - start).toFixed(2)));
    assert.equal((await call({ action: 'files', index, after: 0 })).items.length, 32);
  }
  scans.sort((a, b) => a - b);
  const warmScanMs = { files: 32, n: scans.length, p50: scans[4], p95: scans[8], p99: scans[8] };
  const result = await call({ action: 'usage' });
  assert.equal(result.usage.requests, 0);
  const owner = await client.projects.open({ path });
  await owner.trust(false);
  await denied(call(current));
  checks.push('revoked');
  console.log(
    JSON.stringify({
      platform: 'win32-x64',
      elevated: admin === 'True',
      checks,
      warmScanMs,
      modelRequests: 0,
    }),
  );
} finally {
  client?.close();
  await daemon?.close();
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
