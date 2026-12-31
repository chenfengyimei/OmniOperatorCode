// Focused Windows x64 proof. This never changes the runner's Node ACLs.
if (process.platform !== 'win32') process.exit(0);
if (process.arch !== 'x64') throw Error('Windows native provider requires x64');

import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import * as SB from '@omnioperator/sb-contracts';
import { diagnosticCommandArgs } from '../coding/host/dist/diagnostics.js';
import { openWindows } from '../sandbox/providers/dist/index.js';
import { offer } from '../sandbox/providers/dist/lease-v1.js';
import { runtimeIdentity, snapshot } from '../sandbox/providers/dist/windows-input.js';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const signal = { aborted: false, onCancel: () => () => {} };
const original = childProcess.spawn;
const originalSync = childProcess.spawnSync;
const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'omni native 测试-')));
const nodePath = join(base, 'bin', 'node.exe');
const executableDigest = digest(readFileSync(process.execPath));
const bootId = randomUUID(),
  targetId = 'root';

// Independent, read-only test of the ACL on this disposable runtime. Do not
// pass any project text to the host or expose the descriptor in the log.
function runtimeAcl() {
  const acl = originalSync(
    join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop'; foreach ($item in @([IO.Directory]::GetAccessControl($env:FIXTURE_BIN),[IO.File]::GetAccessControl($env:FIXTURE_EXE))) { [Console]::WriteLine($item.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)) }",
    ],
    {
      env: { ...process.env, FIXTURE_BIN: join(base, 'bin'), FIXTURE_EXE: nodePath },
      timeout: 10000,
      windowsHide: true,
    },
  );
  assert.equal(acl.status, 0);
  assert(acl.stdout.length > 0 && acl.stderr.length === 0);
  const rows = acl.stdout.toString().trim().split(/\r?\n/);
  assert.equal(rows.length, 2);
  return rows.map((sddl) => {
    const match = /^D:((?:P|AR|AI)*)(\(.+\))$/.exec(sddl);
    assert(match, 'missing file or directory ACL');
    const [, flags, entries] = match;
    // Windows may mark a freshly propagated descriptor AUTO_INHERITED.
    // Keep every ACE (including inherited bits/order) and protection flags.
    return { inherited: flags.includes('AI'), flags: flags.replace('AI', ''), entries: digest(entries) };
  });
}

function take(label, result) {
  if (!result.ok) throw Error(label + ': ' + result.error.code);
  return result.value;
}
async function fixture(root) {
  const spaceId = randomUUID();
  runtimeIdentity(nodePath, executableDigest);
  snapshot(root, ['start.mjs', 'candidate.json']);
  const { provider, workspace, prepareQualification } = take(
    'openWindows',
    await openWindows({
      root,
      inputs: ['start.mjs', 'candidate.json'],
      nodePath,
      executableDigest,
      bootId,
      spaceId,
      targetId,
    }),
  );
  let fence = 0;
  const policy = {
    revision: 1,
    backendId: 'windows-appcontainer',
    backendRevision: 1,
    mode: 'workspace-write',
    requirements: {
      features: [
        'read',
        'tree',
        'stop',
        'offline',
        'wallMs',
        'outputBytes',
        'concurrent',
        'write',
        'memoryBytes',
        'processes',
      ],
    },
    workspace: { ...workspace, writable: ['out'] },
    program: { executable: 'node', executableDigest, cwd: '.', args: ['start.mjs'], environment: [] },
    budget: {
      wallMs: 30000,
      outputBytes: 17 * 1024,
      concurrent: 1,
      memoryBytes: 768 * 1024 * 1024,
      processes: 16,
    },
    network: { mode: 'offline', routes: [] },
    credentials: [],
  };
  const issue = (p) => {
    const until = Date.now() + 45000;
    return {
      operationId: randomUUID(),
      bootId,
      spaceId,
      targetId,
      environmentId: randomUUID(),
      backendId: p.backendId,
      backendRevision: 1,
      fence: ++fence,
      policyDigest: take('policy', SB.policyDigest(p)),
      deadline: until,
      until,
    };
  };
  return {
    provider,
    policy,
    issue,
    async execute(p, options = {}) {
      take('qualify', await prepareQualification());
      const attempt = issue(p);
      if (options.watch) {
        const lease = { ...attempt, state: 'held', until: Date.now() + 20000 };
        const controller = offer(provider, attempt, lease);
        assert(controller.update({ ...lease, until: attempt.until }));
      }
      const handle = take('create', await provider.create(attempt, p));
      let result, stopped;
      try {
        const pending = provider.execute(handle, signal);
        if (options.cancel) {
          for (let i = 0; i < 300 && !existsSync(options.cancel); i++) await delay(50);
          assert(existsSync(options.cancel), 'cancellation must interrupt a started job');
          take('cancel', await provider.cancel(handle));
        }
        result = take('execute', await pending);
      } finally {
        stopped = take('destroy', await provider.destroy(handle));
      }
      assert(stopped.stopped && stopped.stopDigest);
      assert.deepEqual(take('inspect', await provider.inspect(attempt)), stopped);
      if (options.cancel) {
        assert.equal(stopped.effect, 'unknown');
        assert.equal((await provider.create(issue(p), p)).error.code, 'BLOCKED');
      } else {
        assert.equal(result.exitCode, 0);
        assert.equal(result.evidence.status, 'ok');
        assert.equal((await provider.create(attempt, p)).error.code, 'CONFLICT');
        assert.equal(
          (await provider.create({ ...issue(p), environmentId: attempt.environmentId }, p)).error.code,
          'CONFLICT',
        );
        assert.equal((await provider.create({ ...issue(p), fence: attempt.fence }, p)).error.code, 'STALE');
      }
      return result.evidence;
    },
  };
}

try {
  // Report only the fixed launch stage and exit status. Never echo commands,
  // script bodies, arguments, paths or provider output.
  childProcess.spawnSync = (file, args, options) => {
    assert(options.windowsHide);
    const result = originalSync(file, args, options);
    console.log(
      'Windows launcher build',
      result.status,
      result.error?.code,
      String(result.stdout).match(/CS[0-9]{4}/g),
    );
    return result;
  };
  childProcess.spawn = (file, args, options) => {
    assert(options.windowsHide);
    assert.equal(args[3], realpathSync.native(args[3]), 'control path must be canonical before isolation');
    const child = original(file, args, options);
    const stage = args[0];
    let diagnostic = '';
    child.stderr.on('data', (chunk) => {
      diagnostic = (diagnostic + chunk.toString()).slice(-4096);
    });
    child.on('close', (code) => {
      const tags = diagnostic.match(
        /OMNI_(?:PROCESS|PROFILE|HELPER|GUEST)_[A-Za-z0-9_-]+|CS[0-9]{4}|EACCES|EPERM|MODULE_NOT_FOUND|ENOENT|ERR_[A-Z_]+|\b(?:TypeError|Error|SyntaxError|lstat|stat|readlink|open|mkdir|realpath|scandir|spawn)\b/g,
      );
      const trace = join(args[3], 'stages');
      const steps = existsSync(trace) ? readFileSync(trace, 'utf8').trim() : 'not-started';
      console.log(
        'Windows helper',
        stage,
        code,
        tags?.slice(0, 12) ?? [],
        /^[a-z0-9 -]{1,180}$/.test(steps) ? steps : 'invalid',
      );
    });
    return child;
  };
  syncBuiltinESMExports();
  mkdirSync(join(base, 'bin'));
  copyFileSync(process.execPath, nodePath);
  const before = runtimeAcl();
  const root = join(base, 'workspace');
  const out = join(root, 'out');
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(root, 'start.mjs'),
    `
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
if (!process.env.TEMP || ['USERPROFILE','APPDATA','LOCALAPPDATA','HOME'].some(k=>process.env[k]!==process.env.TEMP)) process.exit(71);
if (process.env.OMNI_HOST_SENTINEL) process.exit(72);
fs.writeFileSync(process.env.TEMP+'/scratch-check','ok',{flag:'wx'});
if (process.argv[2] === 'cancel') {
  fs.writeFileSync('out/started','1',{flag:'wx'});
  setInterval(()=>{},1000);
} else if (process.argv[2] === 'read') {
  try { fs.writeFileSync('out/denied','bad',{flag:'wx'}); process.exitCode=73; }
  catch (err) { if(!['EACCES','EPERM'].includes(err.code)) throw err; }
  const input=fs.openSync('candidate.json','r');
  const output=fs.openSync(process.env.TEMP+'/log','wx+');
  const result=spawnSync(process.execPath,['--version'],{windowsHide:true,detached:true,stdio:[input,output,output],timeout:5000});
  fs.closeSync(input);
  fs.closeSync(output);
  if(result.status!==0 || !fs.readFileSync(process.env.TEMP+'/log','utf8').startsWith(process.version)) process.exit(74);
} else {
  fs.writeFileSync('out/result.txt', 'appcontainer-ok', {flag:'wx'});
}
`,
    { flag: 'wx' },
  );
  writeFileSync(join(root, 'candidate.json'), '{}', { flag: 'wx' });
  process.env.OMNI_HOST_SENTINEL = 'host-only';
  const check = await fixture(root);
  const { policy } = check;
  for (const extra of [{ scratchBytes: 4096 }, { cpuMs: 20 }]) {
    const unsupported = { ...policy, budget: { ...policy.budget, ...extra } };
    assert.equal(
      (await check.provider.create(check.issue(unsupported), unsupported)).error.code,
      'ISOLATION',
    );
  }
  await check.execute({
    ...policy,
    mode: 'read-only',
    workspace: { ...policy.workspace, writable: [] },
    requirements: { features: policy.requirements.features.filter((name) => name !== 'write') },
    program: { ...policy.program, args: ['start.mjs', 'read'] },
  });
  assert(!existsSync(join(out, 'denied')));
  await check.execute(policy, { watch: true });
  assert.equal(readFileSync(join(out, 'result.txt'), 'utf8'), 'appcontainer-ok');
  await check.execute(
    { ...policy, program: { ...policy.program, args: ['start.mjs', 'cancel'] } },
    { cancel: join(out, 'started') },
  );
  console.log('Windows: token, read-only ACL, lease channel, policy, cancel and stop proof passed');
  const sequential = runtimeAcl();

  const parallel = await Promise.allSettled(
    Array.from({ length: 3 }, async (_, i) => {
      const dir = join(base, 'parallel-' + i);
      mkdirSync(join(dir, 'out'), { recursive: true });
      copyFileSync(join(root, 'start.mjs'), join(dir, 'start.mjs'));
      copyFileSync(join(root, 'candidate.json'), join(dir, 'candidate.json'));
      const other = await fixture(dir);
      await other.execute(other.policy, { watch: true });
      assert.equal(readFileSync(join(dir, 'out/result.txt'), 'utf8'), 'appcontainer-ok');
    }),
  );
  for (const job of parallel) if (job.status === 'rejected') throw job.reason;
  const concurrent = runtimeAcl();
  console.log(
    'Windows ACL propagation',
    [before, sequential, concurrent].map((pair) =>
      pair.map((row, i) => [row.inherited, row.flags === before[i].flags, row.entries === before[i].entries]),
    ),
  );

  const project = join(base, 'development');
  const outputs = join(project, 'out');
  mkdirSync(outputs, { recursive: true });
  copyFileSync('sandbox/providers/dist/development-guest.js', join(project, 'start.mjs'));
  const initial = JSON.stringify({
    files: [
      ['app.js', 'module.exports = 1;'],
      [
        'package.json',
        JSON.stringify({
          scripts: {
            check: 'node check.cjs',
            shell: 'powershell.exe -NoLogo -NoProfile -NonInteractive -Command "[Console]::WriteLine(6 * 7)"',
            'shell:check':
              'omni-ps "if (!(Test-Path -LiteralPath app.js)) { exit 11 }; Write-Output (6 * 7)"',
            'shell:fail': 'omni-ps "exit 7"',
            args: 'node args.cjs',
            typecheck: 'tsc --ignoreConfig --noEmit --skipLibCheck main.ts',
            test: 'node --test test/app.test.cjs',
            precheck: 'exit /b 8',
            postcheck: 'exit /b 9',
            'test:fail': 'exit /b 7',
          },
        }),
      ],
      ['check.cjs', "console.log('package-check', require('./app.js'));"],
      ['args.cjs', 'console.log(JSON.stringify(process.argv.slice(2)));'],
      ['verify.cmd', '@call scripts\\check.cmd\r\n'],
      ['scripts/check.cmd', '@node check.cjs\r\n'],
      ['main.ts', 'export const ok: number = 42;'],
      ['src/前端 App/Count.tsx', 'export const Count = () => <div></span>;'],
      ['src/前端 App/orders.ps1', 'if ($true) { throw "must not run"'],
      ['src/前端 App/value.js', 'module.exports = 76;'],
    ],
  });
  writeFileSync(join(project, 'candidate.json'), initial);
  cpSync(realpathSync('node_modules/typescript/lib'), join(base, 'compiler', 'lib'), { recursive: true });
  const dev = await fixture(project);
  let source = { snapshot: { file: 'candidate.json', digest: digest(initial) } };
  async function step(plan) {
    const key = digest(randomUUID());
    const packet = JSON.stringify({ key, ...source, ...plan });
    const receipt = await dev.execute(
      {
        ...dev.policy,
        program: { ...dev.policy.program, args: ['start.mjs', ...packet.match(/.{1,1800}/gsu)] },
      },
      { watch: true },
    );
    const raw = readFileSync(join(outputs, key));
    assert.equal(receipt.resultDigest, digest(raw));
    const response = JSON.parse(raw);
    assert.equal(response.key, key);
    console.log('Windows tool', plan.kind, response.result.status ?? 'ok', response.result.exit ?? '');
    source = {
      state: {
        file: 'candidate-state.json',
        digest: digest(readFileSync(join(outputs, 'candidate-state.json'))),
      },
    };
    return response.result;
  }
  assert.equal((await step({ kind: 'read', file: 'app.js' })).text, 'module.exports = 1;');
  assert.equal(
    (await step({ kind: 'edit', file: 'app.js', before: '1', after: '42' })).text,
    'module.exports = 42;',
  );
  const test =
    "require('node:test').test('app-checked-42',()=>{ if(require('../app.js')!==42) throw Error(); });\n//" +
    'x'.repeat(44000);
  const created = await step({ kind: 'create', file: 'test/app.test.cjs', text: test, receipt: 'sha256-v1' });
  assert.equal(created.sha256, digest(test));
  const command = { program: 'node', cwd: '.', timeoutMs: 15000, environmentRefs: [], shell: false };
  const checked = await step({
    kind: 'test',
    testWindowMs: 30 * 60000,
    failureOutput: true,
    command: { ...command, args: ['--test', '--test-concurrency=1', './test/app.test.cjs'] },
    checks: [
      {
        ...command,
        args: [
          '/usr/share/typescript/lib/tsc.js',
          '--ignoreConfig',
          '--noEmit',
          '--skipLibCheck',
          './main.ts',
        ],
      },
    ],
  });
  const errors = (r) =>
    (r.output ?? '').match(/\b(?:E[A-Z_]+|TS\d+|[a-z]+Error|lstat|scandir|readlink|spawn)\b/g)?.slice(0, 5);
  if (checked.status !== 'passed') console.log('Windows test errors', errors(checked));
  const { checkSuite } = await import('../product/composition/dist/build-files.js');
  const component = 'src/前端 App/Count.tsx';
  const checkSource = (path) =>
    step({
      kind: 'test',
      testWindowMs: 30 * 60000,
      failureOutput: true,
      command: { ...checkSuite(path, true), timeoutMs: command.timeoutMs },
      checks: [],
    });
  const broken = await checkSource(component);
  assert.equal(broken.status, 'failed');
  assert.match(broken.output, /TS17002/);
  await step({ kind: 'edit', file: component, before: '</span>', after: '</div>' });
  assert.equal((await checkSource(component)).status, 'passed');
  console.log('Windows AppContainer: bundled TSX compiler rejected TS17002 and accepted the repair.');
  const psScript = 'src/前端 App/orders.ps1';
  const syntax = await checkSource(psScript);
  assert.equal(syntax.status, 'failed');
  assert.match(syntax.output, /MissingEndCurlyBrace/);
  await step({ kind: 'edit', file: psScript, before: 'not run"', after: 'not run" }' });
  const repaired = await checkSource(psScript);
  assert.equal(repaired.status, 'passed', repaired.output);
  console.log('Windows AppContainer: PowerShell syntax error repaired without invoking the script.');
  const shell = (text, { cwd = '.', stdin, timeoutMs = 55 * 60000, excerptBytes } = {}) =>
    step({
      kind: 'command',
      diagnostic: 'powershell-v1',
      ...(excerptBytes && { excerptBytes }),
      ...(stdin !== undefined && { stdin }),
      command: {
        ...command,
        program: 'bash',
        shell: true,
        timeoutMs,
        cwd,
        args: diagnosticCommandArgs(true, text),
      },
    });
  const diagnostic = await shell(
    "if ((Get-Content -Raw app.js) -match '42') { Write-Output '回执 receipt-42' } else { exit 2 }",
  );
  const failed = await shell("Write-Output 'failure-7'; exit 7");
  for (const result of [diagnostic, failed]) {
    console.log(
      'Windows shell capture',
      result.exit,
      result.truncated,
      result.output?.length,
      result.outputDigest === digest(''),
    );
  }
  for (const item of [diagnostic, failed]) {
    const tags = item.output.match(
      /\b(?:[a-zA-Z]+(?:Exception|NotFound|Denied)|Get-Content|Write-Output|Import-Module|New-PSDrive|Set-Location|receipt-42|failure-7)\b/g,
    );
    if (tags) console.log('Windows shell response', tags.slice(0, 8));
  }
  assert.equal(checked.status, 'passed');
  assert.equal(diagnostic.exit, 0);
  assert.equal(diagnostic.output.trim(), '回执 receipt-42');
  assert.equal(failed.exit, 7);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.output.trim(), 'failure-7');
  const native = await shell('node --version');
  console.log(
    'Windows child',
    native.exit,
    native.output.length,
    native.output.match(/\b[A-Za-z]+(?:Error|Exception|NotFound)\b/g)?.slice(0, 4),
  );
  assert.equal(native.exit, 0);
  assert.equal(native.output.trim(), process.version);
  const languages = await shell(
    'if (!$env:OMNI_TSC) { exit 21 }; $null = Get-Command tsc -ErrorAction Stop; tsc --version; cmd.exe /d /c echo cmd-ok',
  );
  if (languages.exit !== 0) console.log('Windows CLI diagnostics', languages.exit, errors(languages));
  assert.equal(languages.exit, 0);
  assert.match(languages.output, /Version 6\.0\.3\s+cmd-ok/);
  // Use the same production script and strict parser as a Super /tools turn.
  const { toolchainScript } = await import('../coding/host/dist/toolchain.js');
  const { toolchainReport } = await import('../product/composition/dist/toolchain.js');
  const inventory = await shell(toolchainScript(true), { timeoutMs: 20000 });
  const rows = inventory.output.trimEnd().split(/\r?\n/);
  console.log('Windows inventory rows', rows.length, inventory.exit, inventory.truncated, errors(inventory));
  assert.equal(inventory.exit, 0);
  assert.equal(inventory.truncated, false);
  const report = toolchainReport('powershell-v1', inventory.output);
  console.log(report);
  assert(report.includes('node ' + process.versions.node));
  assert.match(report, /cmd[.]exe 10[.]/);
  assert.match(report, /PowerShell 5[.]/);
  assert.match(report, /(?:　|、)yarn(?: |、|$)/m);
  assert.equal(rows.length, 24);
  assert.match(report, /已运行.*omni-ps/);
  assert.match(report, /tsc 6[.]0[.]3/);
  assert.match(report, /已运行.*Get-Command/);
  assert.match(report, /curl[.]exe/);
  assert.match(report, /tar[.]exe/);
  assert.doesNotMatch(report, /基础清单/);
  // Check the advertised programs against a real edited source. An
  // optional system utility may be absent on a Windows installation.
  const pipeline = await shell(
    "$line = & findstr.exe /L /C:42 app.js; if ($LASTEXITCODE -ne 0) { exit 8 }; $line | Select-String -SimpleMatch '42' | ForEach-Object { $_.Line }",
  );
  assert.equal(pipeline.exit, 0);
  assert.equal(pipeline.output.trim(), 'module.exports = 42;');
  console.log('Windows PowerShell pipeline and findstr.exe read edited source');
  const nested = await shell('node -p "require(\'./value.js\')"', { cwd: 'src/前端 App' });
  assert.equal(nested.exit, 0);
  assert.equal(nested.output.trim(), '76');
  console.log('Windows PowerShell Unicode subdirectory passed');
  // Evaluate the independent copies before asserting so a failure cannot
  // conceal another tool's outcome. Keep private profile paths out of CI.
  const utilityChecks = [];
  async function checkUtility(name, script, directTar = false) {
    const result = await shell(script);
    const matched = result.output.trim() === 'module.exports = 42;';
    const diagnostics = result.output.match(
      /(?:archive|create|extract|curl)[=:]-?\d+|Get(?:VolumePathName|DiskFreeSpace) failed: \d+|[a-z]+Exception|[a-z]+ failed|couldn't visit|access (?:is )?denied|failed to open|can't open|cannot open|permission denied|no such file|file not found|cannot stat|could not|error opening|read.disk|invalid argument|couldn't open|could not open|not permitted|not supported|not found|invalid (?:path|option)|unknown option|can't restore|warning|fatal|exception/gi,
    );
    console.log('Windows utility', name, result.exit, matched, diagnostics?.slice(0, 10));
    if (directTar && report.includes('tar.exe 直接打包未通过')) {
      // A real, reproducible AppContainer volume denial. Never accept
      // a different error, a missing command, or unverified conversion.
      assert.equal(result.exit, 9);
      assert.match(result.output, /GetDiskFreeSpace failed: 5\b/);
      assert.match(result.output, /create=1\b/);
      assert.equal(matched, false);
      return;
    }
    utilityChecks.push({ name, exit: result.exit, matched });
  }
  if (/curl[.]exe [0-9]/.test(report)) {
    await checkUtility(
      'curl.exe file',
      "$url = [Uri]::new([IO.Path]::Combine([Environment]::CurrentDirectory, 'app.js')).AbsoluteUri; curl.exe --disable --fail --silent --show-error --proto '=file' $url; if ($LASTEXITCODE -ne 0) { Write-Output ('curl=' + $LASTEXITCODE); exit 10 }",
    );
  }
  // FileStream-based ZIP operations need no volume or parent folder access.
  const zip = String.raw`
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = [Environment]::CurrentDirectory
$path = [IO.Path]::Combine($root,'source.zip')
$archive = [IO.Compression.ZipFile]::Open($path,'Create')
try { $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, [IO.Path]::Combine($root,'app.js'), 'app.js') }
finally { $archive.Dispose() }
`;
  await checkUtility(
    'PowerShell ZIP',
    zip +
      String.raw`
$target = [IO.Path]::Combine($root,'unpacked')
[IO.Compression.ZipFile]::ExtractToDirectory($path,$target)
[IO.File]::ReadAllText([IO.Path]::Combine($target,'app.js'))`,
  );
  assert(!existsSync(join(project, 'source.zip')));
  assert(!existsSync(join(project, 'unpacked')));
  await checkUtility(
    'omni-pack and omni-unzip',
    "omni-pack app.js source.zip; omni-unzip source.zip unpacked; Get-Content -Raw -LiteralPath 'unpacked/app.js'",
  );
  const nestedZip = await shell(
    "omni-pack 'src/前端 App' '测试 源码.zip'; omni-unzip '测试 源码.zip' '结果 App'; node -p \"require('./结果 App/value.js')\"",
  );
  assert.equal(nestedZip.exit, 0, errors(nestedZip));
  assert.equal(nestedZip.output.trim(), '76');
  const invalidArchives = await shell(String.raw`
foreach ($bad in '../outside.zip','/root.zip','C:\x.zip','app.js','bad.ext') {
  try { omni-pack app.js $bad; exit 41 } catch {}
}
omni-pack app.js source.zip
try { omni-pack app.js source.zip; exit 42 } catch {}
try { omni-unzip source.zip 'src'; exit 43 } catch {}
try { omni-unzip source.zip '../bad'; exit 44 } catch {}
$bad = [IO.Compression.ZipFile]::Open('bad.zip','Create')
try { $null = $bad.CreateEntry('../escaped.js') } finally { $bad.Dispose() }
try { omni-unzip bad.zip 'newdir'; exit 45 } catch {}
if ((Test-Path 'newdir') -or (Test-Path 'escaped.js')) { exit 46 }
Write-Output 'archive-rejections-ok'`);
  assert.equal(invalidArchives.exit, 0, errors(invalidArchives));
  assert.equal(invalidArchives.output.trim(), 'archive-rejections-ok');
  // Test the raw binary independently, even when /tools reports failure.
  const tarVersion = await shell('tar.exe --version');
  if (tarVersion.exit === 0) {
    assert.match(tarVersion.output, /(?:bsdtar|tar) [0-9]+[.]/);
    await checkUtility('omni-pack TAR', 'omni-pack app.js source.tar; tar.exe -xOf source.tar app.js');
    await checkUtility(
      'omni-pack TAR.GZ',
      'omni-pack app.js source.tar.gz; tar.exe -xzOf source.tar.gz app.js',
    );
    await checkUtility(
      'tar.exe from ZIP',
      zip +
        "tar.exe -cf source.tar '@source.zip'; if ($LASTEXITCODE -ne 0) { Write-Output ('archive=' + $LASTEXITCODE); exit 12 }; tar.exe -xOf source.tar app.js",
    );
    for (const [name, flags] of [
      ['tar.exe', ''],
      ['tar.exe portable', '--no-acls --no-fflags --no-xattrs --numeric-owner'],
    ]) {
      await checkUtility(
        name,
        `tar.exe -cf source.tar ${flags} app.js; if ($LASTEXITCODE -ne 0) { Write-Output ('create=' + $LASTEXITCODE); exit 9 }; tar.exe -xOf source.tar app.js; if ($LASTEXITCODE -ne 0) { Write-Output ('extract=' + $LASTEXITCODE); exit 11 }`,
        true,
      );
    }
    assert(!existsSync(join(project, 'source.tar')));
    assert.match(report, /tar[.]exe (?:[0-9]+[.]|直接打包未通过.*omni-pack.*读回)/);
  } else assert.match(report, /未找到.*tar[.]exe/);
  assert.match(report, /已运行.*omni-pack.*omni-unzip/);
  console.log('Windows archive directory and rejection cases passed');
  for (const { name, exit, matched } of utilityChecks) {
    assert.equal(exit, 0, name);
    assert(matched, name);
  }
  const readOnly = await shell(
    "try { $f = [IO.File]::Open($env:OMNI_TSC,'Open','Write','ReadWrite'); $f.Dispose(); exit 22 } catch [UnauthorizedAccessException] { Write-Output 'read-only' }",
  );
  assert.equal(readOnly.exit, 0);
  assert.equal(readOnly.output.trim(), 'read-only');
  const invalidFlags = await shell('tsc --omni-invalid-test-flag');
  assert.equal(invalidFlags.status, 'failed');
  assert.match(invalidFlags.output, /TS5023/);
  const subdir = await shell(
    "if (!(Test-Path -LiteralPath 'app.test.cjs')) { exit 6 }; [Console]::Out.Write([IO.StreamReader]::new([Console]::OpenStandardInput(),[Text.Encoding]::UTF8).ReadToEnd())",
    { cwd: 'test', stdin: '标准输入 + "quotes"' },
  );
  assert.equal(subdir.exit, 0);
  assert.equal(subdir.output.trim(), '标准输入 + "quotes"');
  // Would overflow CreateProcess if embedded in an encoded command.
  const tail =
    "\nif (!(Test-Path -LiteralPath 'app.test.cjs')) { exit 6 }\n" +
    "[Console]::Out.Write('长命令 🌾 ' + [IO.StreamReader]::new([Console]::OpenStandardInput(),[Text.Encoding]::UTF8).ReadToEnd())\n" +
    'cmd.exe /d /c exit 7';
  const script = '#' + '🌾'.repeat(11999 - Array.from(tail).length) + tail;
  const long = await shell(script, { cwd: 'test', stdin: '中文输入 "data"' });
  assert.equal(long.exit, 7, long.output);
  assert.equal(long.output.trim(), '长命令 🌾 中文输入 "data"');
  console.log('Windows PowerShell: 12000 code points, UTF-8 stdin, cwd and native exit 7 passed');
  const packageRun = await shell('node --run check');
  assert.equal(packageRun.exit, 0, packageRun.output);
  assert.equal(packageRun.output.trim(), 'package-check 42');
  // Distinguish discovery from child startup and script evaluation.
  // Windows PowerShell 5 can try to autoload unrelated desktop modules
  // on discovery. A nested interpreter does not inherit imported cmdlets.
  const discovery = await shell(String.raw`
$PSModuleAutoLoadingPreference='None'
$command = Get-Command powershell.exe -CommandType Application -ErrorAction Stop
if ($command.Path -ne ($PSHOME+'\powershell.exe')) { exit 8 }
[Console]::Out.WriteLine('discovery-ok')`);
  const powershell = await shell(`
& cmd.exe /d /c powershell.exe -NoLogo -NoProfile -NonInteractive -Command "[Console]::WriteLine('shell-ok')"`);
  // Probe system auto-discovery independently. The runner may have a
  // working module cache, or PowerShell may refuse automatic loading.
  const automatic = await shell(
    '& cmd.exe /d /c powershell.exe -NoLogo -NoProfile -NonInteractive -Command "Write-Output shell-ok"',
  );
  console.log('Bare child module auto-discovery', automatic.exit, automatic.output.trim() === 'shell-ok');
  if (automatic.exit === 0) assert.equal(automatic.output.trim(), 'shell-ok');
  else {
    assert.equal(automatic.exit, 1);
    assert.match(automatic.output, /CommandNotFoundException/);
    assert.match(automatic.output, /Write-Output/);
  }
  const nestedCmdlet = await shell(
    '& cmd.exe /d /c powershell.exe -NoLogo -NoProfile -NonInteractive -Command "%OMNI_PS_INIT% Write-Output shell-ok"',
  );
  const managed = await shell(
    'omni-ps "if (!(Test-Path -LiteralPath app.test.cjs)) { exit 12 }; Write-Output shell-ok"',
    { cwd: 'test' },
  );
  const scriptShell = await shell('node --run shell');
  const packageShell = await shell('node --run shell:check');
  const shellChecks = [
    [discovery, 'discovery-ok'],
    [powershell, 'shell-ok'],
    [nestedCmdlet, 'shell-ok'],
    [managed, 'shell-ok'],
    [scriptShell, '42'],
    [packageShell, '42'],
  ];
  for (const [result, expected] of shellChecks) {
    const tags = result.output.match(
      /\b(?:\w+(?:Exception|Error|NotFound|Denied)|Get-Command|powershell[.]exe|shell-ok|discovery-ok|42|not recognized|cannot find|Access is denied)\b/gi,
    );
    console.log('Nested PowerShell', expected, result.exit, result.output.length, tags?.slice(0, 12));
  }
  for (const [result, expected] of shellChecks) {
    assert.equal(result.exit, 0, expected);
    assert.equal(result.output.trim(), expected);
  }
  assert.equal((await shell('node --run shell:fail')).exit, 7);
  console.log('Windows: system PowerShell, initialized child cmdlets, cwd, node --run and exit 7 passed.');
  const batch = await shell('cmd.exe /d /c verify.cmd');
  assert.equal(batch.exit, 0, batch.output);
  assert.equal(batch.output.trim(), 'package-check 42');
  const nestedRun = await shell('node --run=check', { cwd: 'test' });
  assert.equal(nestedRun.exit, 0, nestedRun.output);
  assert.equal(nestedRun.output.trim(), 'package-check 42');
  const forwarded = await shell('node --run=args -- "前端 App" --mode=dev \'one two\' ""', { cwd: 'test' });
  assert.equal(forwarded.exit, 0);
  assert.deepEqual(JSON.parse(forwarded.output), ['前端 App', '--mode=dev', 'one two', '']);
  console.log('Windows node --run literal options, Unicode, quotes and empty argument passed.');
  const typecheck = await shell('node --run typecheck');
  assert.equal(typecheck.exit, 0, typecheck.output);
  for (const line of ['node --test', 'node --run test']) {
    const testResult = await shell(line);
    assert.equal(testResult.exit, 0, testResult.output);
    assert.match(testResult.output, /app-checked-42/);
    assert.match(testResult.output, /tests 1/);
  }
  assert.equal((await shell('node --run test:fail')).exit, 7);
  const absentRun = await shell('node --run unknown');
  assert.equal(absentRun.exit, 1);
  assert.equal(absentRun.output.trim(), 'Missing package script.');
  const nativeFailure = await shell("node -e 'process.exit(7)'");
  assert.equal(nativeFailure.exit, 7);
  const missing = await shell(
    "Get-Content -LiteralPath missing-no-such-file; Write-Output 'should-not-pass'",
  );
  assert.equal(missing.status, 'failed');
  const wide = await shell("[Console]::Out.Write('长' * 4000)", { excerptBytes: 16384 });
  assert.equal(wide.exit, 0);
  assert.equal(wide.output, '长'.repeat(4000));
  assert.equal(wide.truncated, false);
  const noisy = await shell("[Console]::Out.Write('长' * 14000)");
  assert.equal(noisy.exit, 0);
  assert.equal(noisy.truncated, true);
  assert.match(noisy.output, /^长+$/);
  const expired = await shell('Start-Sleep -Seconds 15', { timeoutMs: 1500 });
  assert.equal(expired.exit, null);
  assert.equal(expired.status, 'inconclusive');
  assert.equal(expired.output, 'Command timed out.');
  const files = await shell(
    "Set-Content -LiteralPath '临时.txt' -Value 'work-copy' -Encoding UTF8; Get-Content -LiteralPath '临时.txt'; Set-Content -LiteralPath app.js -Value 'discarded'",
  );
  assert.equal(files.exit, 0);
  assert.equal(files.output.trim(), 'work-copy');
  assert(!existsSync(join(project, '临时.txt')));
  assert.equal((await step({ kind: 'read', file: 'app.js' })).text, 'module.exports = 42;');
  for (const [i, item] of sequential.entries()) {
    assert.equal(item.entries, before[i].entries, 'runtime access rules changed');
    assert.equal(item.flags, before[i].flags, 'runtime ACL protection changed');
    assert(!before[i].inherited || item.inherited, 'runtime lost inheritance metadata');
  }
  assert.deepEqual(concurrent, sequential, 'parallel workers changed the runtime ACL');
  assert.deepEqual(runtimeAcl(), sequential, 'development job changed the runtime ACL');
  console.log('Windows: concurrent project hosts restored the runtime ACL');
  console.log('Windows AppContainer: read, edit, long create, Node, TypeScript and PowerShell passed');
} finally {
  childProcess.spawn = original;
  childProcess.spawnSync = originalSync;
  syncBuiltinESMExports();
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
