import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectCheckProgress } from '../product/composition/dist/project-check.js';
import {
  additionalChecks,
  checkSuite,
  groupSuite,
  moduleChecks,
  starterContent,
  starterFile,
} from '../product/composition/dist/build-files.js';
import { scriptInputIndices, supportsScriptCheck } from '../product/composition/dist/script-check.js';
import { policy } from '../product/composition/dist/verification.js';
import { commandDirectory, executionRequestKind } from '../product/composition/dist/command-request.js';
import { commandInputs, scriptInputs } from '../product/composition/dist/command-inputs.js';
import { proposedCheck } from '../product/composition/dist/worker-repair.js';
import { requestedProjectCheck } from '../product/composition/dist/project-command.js';

const command = 'node --run check';
const request = (command) =>
  '请修改 backend/count.js，修改后先运行 ' +
  command +
  ' 确认订单数量，再运行 unit。保留原测试和脚本，不用子代理。';
const candidate = 'a'.repeat(64);
const changed = 'b'.repeat(64);
const files = ['package.json', 'api/src/count.js', 'ui/package.json', 'ui/src/count.js'];
const tracker = (shell = 'bash-v1') => projectCheckProgress(request(command), files, shell);

test('the automatic check follows the selected peer without changing a compatible entry', async () => {
  const { automaticEntry } = await import('../product/composition/dist/build-entry.js');
  const items = ['main.py', 'run.ps1', 'run.sh', 'task.zsh', 'src/app.js', 'test.sh'].map((file) => ({
    file,
    size: 10,
  }));
  const scripts = items.slice(1, 4);
  for (const mode of ['vz', 'wsl2', 'linux']) {
    assert.equal(automaticEntry(scripts, mode, 0), 1);
    assert.equal(automaticEntry(scripts, mode, 2), 2);
    assert.equal(automaticEntry(scripts.slice(0, 1), mode, 0), 'starter');
    assert.equal(automaticEntry(items, mode, 0), 0);
    assert.equal(automaticEntry(items, mode, 4), 4);
  }
  assert.equal(automaticEntry(items, 'windows', 0), 4);
  assert.equal(automaticEntry(items, 'windows', 1), 1);
  assert.equal(automaticEntry(scripts, 'windows', 2), 0);
  assert.equal(automaticEntry(scripts.slice(1), 'windows', 0), 'starter');
  assert.equal(automaticEntry([items[0]], 'windows'), 'starter');
  assert.equal(automaticEntry([items[5]], 'wsl2'), 'starter');
  assert.equal(automaticEntry([], 'windows'), 'starter');
});

test('Zsh sources get their own fixed, non-executing parser and remain read-only on Windows', () => {
  const script = 'src/count.zsh';
  const suite = checkSuite(script, true);
  assert.equal(starterFile('写一个 Zsh 脚本'), 'main.zsh');
  assert.equal(starterContent(script), '# New file');
  assert.match(suite.args[1], /\/usr\/bin\/zsh/);
  assert(!suite.args[1].includes(script));
  assert.deepEqual(suite.args.slice(2), ['./' + script]);
  assert(supportsScriptCheck('linux-bash', suite));
  assert(!supportsScriptCheck('windows-powershell', suite));
  assert.throws(() => checkSuite('src/check.zsh', true), /DENIED/);
  assert.throws(
    () => additionalChecks(['index.js', script], ['index.js'], 'behavior-v3', 'windows-powershell'),
    /UNAVAILABLE/,
  );
  const checks = additionalChecks(
    ['index.js', 'src/a.sh', script],
    ['index.js'],
    'behavior-v3',
    'linux-bash',
  );
  assert.equal(checks.commands.length, 2);
  assert.equal(new Set(checks.commands.map((c) => c.args[1])).size, 2);
  assert(groupSuite([script, 'src/more.zsh']));
  assert.equal(groupSuite([script, 'src/more.sh']), undefined);
});

test('shell syntax checks match the approved interpreter and keep paths out of executable text', () => {
  for (const [name, engine, other, extension] of [
    ['Bash', 'linux-bash', 'windows-powershell', 'bash'],
    ['PowerShell', 'windows-powershell', 'linux-bash', 'psm1'],
  ]) {
    const file = starterFile('写一个 ' + name + ' 脚本');
    assert.equal(file, name === 'Bash' ? 'main.sh' : 'main.ps1');
    const path = "src/前端 App/a$()'." + extension;
    const group = groupSuite([file, path]);
    const single = checkSuite(path, true);
    assert.equal(starterContent(path), '# New file');
    assert.deepEqual(moduleChecks([file, path]).suite, group);
    assert.deepEqual(group.args.slice(-2), ['./' + file, './' + path]);
    for (const suite of [single, group]) {
      assert.equal(suite.shell, false);
      assert.equal(suite.program, 'node');
      assert.equal(suite.args[0], '-e');
      assert(!suite.args[1].includes(path));
      assert(supportsScriptCheck(engine, suite));
      assert(!supportsScriptCheck(other, suite));
      assert(!supportsScriptCheck('unavailable', suite));
    }
    const plan = (execution, authorized) =>
      additionalChecks(['main.js', file], ['main.js'], 'behavior-v3', execution, authorized);
    assert.throws(() => plan(other), /UNAVAILABLE/);
    assert.throws(() => plan(other, { files: [file], writable: [file] }), /UNAVAILABLE/);
    const original = { files: ['main.js', file], writable: ['main.js'] };
    const inputs = scriptInputIndices(original.files, original.writable);
    assert.deepEqual(inputs, [1]);
    assert.deepEqual(scriptInputIndices(original.files, [file]), []);
    const input = plan(other, { ...original, scriptInputs: inputs });
    assert.equal(input.commands.length, 1);
    assert(!input.commands[0].args.includes(single.args[1]));
    assert.deepEqual(plan(engine, { ...original, writable: [], scriptInputs: inputs }), input);
    assert.equal(plan(engine, { ...original, writable: [] }).commands[0].args[1], single.args[1]);
    assert.equal(
      plan(engine, { ...original, writable: [file], scriptInputs: inputs }).commands[0].args[1],
      single.args[1],
    );
    assert.equal(plan(engine, { files: [file], writable: [file] }).commands[0].args[1], single.args[1]);
    assert.equal(plan(engine, { files: ['main.js'], writable: [] }).commands[0].args[1], single.args[1]);
    assert.equal(plan(engine).commands[0].args[1], single.args[1]);
    assert.throws(() => checkSuite('orders.test.' + extension, true), /DENIED/);
    assert.throws(() => checkSuite('../run.' + extension, true), /DENIED/);
  }
  assert.equal(groupSuite(['x.ps1', 'x.sh']), undefined);
  assert.throws(() => additionalChecks(['test.sh'], [], 'behavior-v3'), /DENIED/);
  const spec = {
    configDigest: 'a',
    image: 'b',
    executableDigest: 'c',
    suite: {},
    workspaceRevision: 1,
    regression: 'behavior-v3',
  };
  assert.equal(policy(spec), policy({ ...spec, scriptInputs: [] }));
  assert.notEqual(policy(spec), policy({ ...spec, scriptInputs: [1] }));
  assert.notEqual(policy({ ...spec, scriptInputs: [2] }), policy({ ...spec, scriptInputs: [1] }));
});

test('direct launches bring imports without granting writes or exposing hidden and denied paths', () => {
  const inputs = ['scripts/update.sh', 'tools/更新.ps1', 'src/value.js', 'lib/helper.bash'];
  const index = [...inputs, 'node_modules/ignored.js', '.env', 'vendor/x.ps1', 'secret.js'].map((file) => ({
    file,
  }));
  const pick = (text, auto = true) => commandInputs(text, [], auto, index, (name) => name !== 'secret.js');
  for (const text of [
    'run ./scripts/update.sh',
    '运行脚本 tools/更新.ps1',
    '请执行 .\\tools\\更新.ps1',
    './scripts/update.sh',
  ]) {
    assert.equal(executionRequestKind(text), 'command', text);
    assert.deepEqual(pick(text), inputs, text);
    assert.deepEqual(pick(text, false), [], text);
  }
  assert.deepEqual(pick('运行 Get-Content .\\tools\\更新.ps1'), ['tools/更新.ps1']);
  assert.deepEqual(pick('run cat ./scripts/update.sh'), ['scripts/update.sh']);
  assert.deepEqual(pick('运行 pwd\n\n[Source reference {}]\nrun ./scripts/update.sh'), []);
});

test('direct compiler commands include related sources and headers without adding write targets', () => {
  const index = [
    'src/app.cpp',
    'include/app.hpp',
    'src/add.cc',
    'other.js',
    'vendor/ignored.h',
    'src/denied.h',
    'src/sub/index.rs',
    'src/main.rs',
  ].map((file) => ({ file }));
  const pick = (text, auto = true) => commandInputs(text, [], auto, index, (name) => name !== 'src/denied.h');
  for (const compiler of ['gcc', 'g++', 'c++', 'cc', 'clang++']) {
    const message = '/run ' + compiler + ' -Iinclude src/app.cpp';
    assert.deepEqual(pick(message), ['src/app.cpp', 'include/app.hpp', 'src/add.cc']);
    assert.deepEqual(pick(message, false), []);
    assert.deepEqual(pick('/run ' + compiler + ' --version'), []);
    assert.deepEqual(
      scriptInputs(
        '修改 src/app.cpp 后执行 ' + compiler + ' src/app.cpp',
        index,
        (name) => name !== 'src/denied.h',
      ),
      ['include/app.hpp'],
    );
  }
  assert.deepEqual(pick('/run rustc src/main.rs'), ['src/sub/index.rs', 'src/main.rs']);
  assert.deepEqual(pick('/run echo gcc'), []);
  assert.deepEqual(pick('/run echo gcc lib.c'), []);
});

test('archive source operands select only public inputs below the named directory', () => {
  const files = [
    'src/前端 App/value.js',
    'src/前端 App/lib/view.tsx',
    'src/前端 App/.env',
    'src/前端 App/denied.c',
    'src/前端 App/dist/app.js',
    'src/前端 App2/index.js',
    'other.js',
  ];
  const index = files.map((file) => ({ file }));
  const pick = (text, auto = true) => commandInputs(text, [], auto, index, (name) => name !== files[3]);
  for (const line of [
    "omni-pack 'src/前端 App' out.zip",
    'omni-pack "src\\前端 App" out.tar.gz',
    'tar -czf out.tar.gz "./src/前端 App/"',
    "zip -qr out.zip 'src/前端 App'",
  ]) {
    assert.equal(executionRequestKind(line), 'command', line);
    assert.deepEqual(pick('/run ' + line), files.slice(0, 2), line);
    assert.deepEqual(pick('/shell ' + line, false), []);
  }
  assert.deepEqual(
    commandInputs(
      '/run omni-pack "src/前端 App" out.zip',
      ['other.js'],
      true,
      index,
      (name) => name !== files[3],
    ),
    files.slice(0, 2),
  );
  assert.deepEqual(
    commandInputs('/run omni-pack src out.zip', ['other.js'], false, index, () => true),
    ['other.js'],
  );
  assert.deepEqual(pick('/run omni-pack . out.zip'), [files[0], files[1], files[5], files[6]]);
  for (const line of [
    "omni-pack 'src out.zip",
    'omni-pack "src"out.zip',
    'omni-pack ../src out.zip',
    'omni-pack /src out.zip',
    'omni-pack src; echo out.zip',
    'echo omni-pack src out.zip',
    'omni-pack src/$var out.zip',
    'omni-pack src out.zip && echo ok',
    '说明\n\n[Source reference {}]\nomni-pack src out.zip',
  ])
    assert.deepEqual(pick('/run ' + line), []);
});

test('JVM and native command inputs include manifests, helpers and headers without user configuration', () => {
  const jvm = ['pom.xml', 'build.gradle', 'settings.gradle.kts', 'gradle/libs.versions.toml'];
  const native = ['build.ninja', 'lib/rules.mk', 'CMakePresets.json', 'src/value.hh', 'src/helper.inl'];
  const sources = ['App.java', 'src/Value.java'];
  const index = [
    ...jvm,
    ...native,
    ...sources,
    'settings.xml',
    'gradle.properties',
    'vendor/pom.xml',
    '.m2/pom.xml',
    'node_modules/x/build.ninja',
  ].map((file) => ({ file }));
  const pick = (message, auto = true) => commandInputs(message, ['App.java'], auto, index, () => true);
  for (const text of [
    '/run javac App.java',
    '/run mvn -o test',
    '/run gradle --offline build',
    '/run ninja',
  ]) {
    assert.deepEqual(pick(text).sort(), [...jvm, ...native, ...sources].sort());
    assert.deepEqual(pick(text, false), ['App.java']);
  }
  assert.deepEqual(pick('/run cat pom.xml'), ['App.java', 'pom.xml']);
  for (const bin of ['make', 'jar', 'javap', 'curl', 'ninja', 'gradle', 'mvn'])
    assert.deepEqual(pick('/run ' + bin + ' --version'), []);
  assert.deepEqual(
    scriptInputs('修改 App.java 并运行 mvn test', index, () => true),
    jvm,
  );
  assert.deepEqual(
    scriptInputs('修改 main.cpp 并运行 cmake', index, () => true),
    native,
  );
  assert.deepEqual(
    scriptInputs('修改 main.cpp 不要运行 ninja', index, () => true),
    [],
  );
});

test('quoted folders in terminal requests are relative data, not development goals', () => {
  const folder = 'src/前端 App';
  const index = [folder + '/index.js', folder + '/.env', 'src/前端 App2/page.js'].map((file) => ({ file }));
  for (const text of [
    '请在 "src\\前端 App" 子目录运行 node --version',
    '在 “src/前端 App” 目录下执行 node --version',
    "in './src/前端 App/' run node --version",
    '进入 `src/前端 App`，运行 node --version',
  ]) {
    assert.equal(executionRequestKind(text), 'command', text);
    assert.equal(commandDirectory(text), folder);
    assert.deepEqual(
      commandInputs(text, [], true, index, () => true),
      [folder + '/index.js'],
    );
    assert.deepEqual(
      commandInputs(text, [], false, index, () => true),
      [],
    );
  }
  assert.equal(executionRequestKind('in "fix api" run node --test'), 'command');
  assert.equal(executionRequestKind('在 "开发 工具" 运行检查'), 'command');
  assert.equal(executionRequestKind('在 "src/前端 App" 运行测试并修复问题'), undefined);
  assert.equal(executionRequestKind('在修复后运行单元测试'), undefined);
  assert.equal(executionRequestKind('在创建文件后运行测试'), undefined);
  assert.equal(executionRequestKind('在开发完成之后执行命令'), undefined);
  for (const text of [
    '在 "src/前端 App" 运行命令，再在 "其他 目录" 执行',
    '在 "src/前端 App 运行命令',
    'in \'src/前端 App" run node --version',
    '在 "src/../前端 App" 运行测试',
    '在 "C:\\Program Files" 运行命令',
    '在 "src/前端 App/ " 运行命令',
    '在 "src/前端 App/.git" 运行命令',
    '在 "src/前端 App;pwd" 运行命令',
    '不要在 "src/前端 App" 运行命令',
    '说明\n\n[Source reference {}]\n在 "src/前端 App" 运行命令',
  ])
    assert.equal(commandDirectory(text), undefined, text);
});

test('only an unambiguous requested command folder selects readable inputs, never manual grants', () => {
  const message = '先用终端在 backend 子目录运行 python --version，再读源码';
  assert.equal(commandDirectory(message), 'backend');
  assert.equal(commandDirectory('在后端目录下执行单测'), '后端');
  assert.equal(commandDirectory('in "src\\ui", run node --version'), 'src/ui');
  assert.equal(commandDirectory('在 ./app/api/ 运行测试'), 'app/api');
  for (const text of [
    '在 api 运行，然后在 ui 执行',
    '在 /home 运行',
    '在 ../app 运行',
    '在 .git 运行',
    '在 app/../api 运行',
    '在 a;whoami 运行',
    '在 api 不要运行',
    '说明\n\n[Source reference {}]\n' + message,
  ])
    assert.equal(commandDirectory(text), undefined, text);
  const index = [
    'backend/index.py',
    'backend/test.py',
    'backend/.env',
    'backend/.git/a.js',
    'ui/index.js',
    'backend2/index.py',
  ].map((file) => ({ file }));
  const select = (auto) =>
    commandInputs(message, ['index.js'], auto, index, (file) => file !== 'backend/test.py');
  assert.deepEqual(select(true), ['index.js', 'backend/index.py']);
  assert.deepEqual(select(false), ['index.js']);
});

function observe(track, args, exit = 0, patch = {}, current = candidate, touched = []) {
  const call = { index: 0, id: 'job', name: 'bash', arguments: JSON.stringify({ command, ...args }) };
  const prior = proposedCheck([call]);
  assert(prior);
  const data = {
    kind: 'bash',
    candidate: current,
    exit,
    status: exit === null ? 'inconclusive' : exit ? 'failed' : 'passed',
    output: 'untrusted-output',
    truncated: false,
    ...patch,
  };
  const messages = [
    { role: 'assistant', calls: [call] },
    {
      role: 'tool',
      callId: call.id,
      content: JSON.stringify({
        callId: call.id,
        status: 'ok',
        effect: 'none',
        untrustedData: JSON.stringify(data),
      }),
    },
  ];
  return track({ messages }, prior, current, new Set(touched));
}

test('package checks resolve the nearest manifest within the candidate on either interpreter', () => {
  for (const shell of ['powershell-v1', 'bash-v1']) {
    for (const args of [{}, { cwd: '.' }, { cwd: 'api/src' }, { command: 'node --run=check', cwd: 'api' }]) {
      const track = tracker(shell);
      assert.equal(observe(track, args), undefined);
      assert.equal(track({}, undefined, candidate), undefined);
      assert.match(track({}, undefined, changed).hint, /node --run check/);
    }
    for (const args of [
      { cwd: 'ui/src' },
      { cwd: 'ui' },
      { command: command + ' && echo ok' },
      { command: 'node --run test' },
      { stdin: 'input' },
      { cwd: 'absent' },
    ])
      assert.match(observe(tracker(shell), args).hint, /node --run check/);
  }
});

test('one explicit script must run against the approved path, interpreter and final candidate', () => {
  for (const [shell, file, input, executed] of [
    ['bash-v1', 'verify.sh', 'bash verify.sh', "bash './verify.sh'"],
    ['bash-v1', 'tools/verify.sh', 'sh ./tools/verify.sh', 'sh tools/verify.sh'],
    ['bash-v1', '前端 App/check.zsh', 'zsh "前端 App/check.zsh"', "zsh '前端 App/check.zsh'"],
    ['bash-v1', 'check.cjs', 'node check.cjs', 'node ./check.cjs'],
    ['bash-v1', 'tools/check.py', 'python3 tools/check.py', 'python3 ./tools/check.py'],
    [
      'powershell-v1',
      'tools/verify.ps1',
      'powershell.exe -File .\\tools\\verify.ps1',
      'powershell.exe -File tools/verify.ps1',
    ],
    ['powershell-v1', 'tools/verify.ps1', '& .\\tools\\verify.ps1', '& "./tools/verify.ps1"'],
    ['powershell-v1', 'tools/verify.cmd', 'cmd.exe /c tools\\verify.cmd', 'cmd.exe /c tools\\verify.cmd'],
    ['bash-v1', 'package.json', 'npm run check', 'npm run check'],
    ['bash-v1', 'package.json', 'npm test', 'npm test'],
    ['bash-v1', 'package.json', 'pnpm run lint:fix', 'pnpm run lint:fix'],
    ['bash-v1', 'package.json', 'yarn run build', 'yarn run build'],
  ]) {
    const approved = [file, 'backend/count.js', 'backend/' + file];
    const track = () => projectCheckProgress(request(input), approved, shell);
    assert.equal(projectCheckProgress(request(input), approved.slice(1), shell), undefined, input);
    const check = track();
    assert(check, input);
    assert.equal(check({}, undefined, undefined), undefined);
    assert.match(check({}, undefined, candidate).hint, /separate project check/);
    assert.equal(observe(check, { command: executed, cwd: '.' }), undefined, input);
    assert.match(check({}, undefined, changed).hint, /separate project check/);
    assert.match(observe(check, { command: executed }, 7, {}, changed).hint, /exit 7/);
    assert.equal(observe(check, { command: executed }, 0, {}, candidate), undefined);
    for (const args of [
      { command: executed, cwd: 'backend' },
      { command: executed + ' && echo ok' },
      { command: executed, stdin: 'yes' },
      { command: 'node --run test' },
      { command: 'bash other.sh' },
    ])
      assert.match(observe(track(), args).hint, /separate project check/, input);
    const pending = track();
    assert(observe(pending, { command: executed }, null).blocked);
    assert(pending({}, undefined, changed).blocked);
  }
});

test('offline package wrappers preserve the requested task without accepting arbitrary arguments', () => {
  for (const [input, command] of [
    ['npm run check', 'npm --offline --silent run check'],
    ['pnpm run lint:fix', 'pnpm --offline --silent run lint:fix'],
    ['yarn test', 'yarn --offline --silent test'],
  ]) {
    const text = request(input);
    const check = projectCheckProgress(text, ['package.json', 'backend/count.js'], 'bash-v1');
    assert(check, input);
    assert.equal(observe(check, { command }), undefined, input);
  }
  for (const input of [
    'npm run check -- --fix',
    'npm --foo run check',
    'pnpm run check && echo ok',
    'yarn test --watch',
    'npm run check, then npm test',
  ])
    assert.equal(
      requestedProjectCheck(request(input), ['package.json', 'backend/count.js'], 'bash-v1'),
      undefined,
      input,
    );
});

test('script evidence ignores examples, alternate platforms, path expansion and ambiguous requests', () => {
  const scripts = ['verify.sh', 'verify.ps1', 'package.json', 'private/x.sh', 'tools/verify.ps1'];
  for (const input of [
    '请修改 main.js，之后运行 bash verify.sh。不要修改测试。',
    'Fix main.js then run bash verify.sh.',
    '修改 main.js，然后执行 `bash verify.sh`，不要 委派子代理。',
  ]) {
    assert.equal(requestedProjectCheck(input, scripts, 'bash-v1')?.command, 'bash verify.sh', input);
    assert.deepEqual(
      scriptInputs(input, [{ file: 'verify.sh' }], () => true),
      ['verify.sh'],
      input,
    );
  }
  for (const input of [
    '修改后不要运行 bash verify.sh',
    '修改后运行 bash verify.sh && exit 0',
    '修改后运行 bash verify.sh --fix',
    '修改后运行 bash ../verify.sh',
    '修改后运行 bash private/x.sh',
    '修改后运行 bash "$HOME/verify.sh"',
    '修改后运行 bash verify.sh，再运行 npm test',
    '修改后运行 npm run check.extra',
    '修改后运行 npm run check，再运行 bash verify.sh',
    '修改后运行 powershell.exe -File verify.ps1',
    '修改代码\n\n[Diff reference {}]\n修改后运行 bash verify.sh',
  ])
    assert.equal(requestedProjectCheck(input, scripts, 'bash-v1'), undefined, input);
  assert.equal(requestedProjectCheck(request('bash verify.sh'), scripts, 'powershell-v1'), undefined);
  assert.equal(requestedProjectCheck(request('& verify.ps1'), scripts, 'powershell-v1'), undefined);
  assert.equal(
    requestedProjectCheck('Fix API, then run `bash verify.sh` and test.', scripts, 'bash-v1').command,
    'bash verify.sh',
  );
  assert.deepEqual(
    scriptInputs(request('& .\\tools\\verify.ps1'), [{ file: 'tools/verify.ps1' }], () => true),
    ['tools/verify.ps1'],
  );
});

test('verified failure remains correctable, unknown and stale results never request a retry', () => {
  const track = tracker();
  assert.equal(track({}, undefined, undefined), undefined);
  assert.match(observe(track, {}, 7).hint, /exit 7/);
  assert.doesNotMatch(track({}, undefined, candidate).hint, /untrusted-output/);
  assert.equal(observe(track, {}, 0, {}, changed), undefined);
  for (const [exit, data] of [
    [null, {}],
    [0, { candidate: changed }],
    [0, { status: 'failed' }],
  ]) {
    const pending = tracker();
    assert.equal(observe(pending, {}, exit, data).blocked, true);
    assert.match(pending({}, undefined, candidate).hint, /not repeat/);
  }
});

test('only explicit post-edit package checks are tracked, never pasted commands, flags or examples', () => {
  for (const input of [
    '请修改 api.js，修改后先运行 node --run check 确认结果，再运行 unit。',
    '修改 api.js 后运行 node --run=check。',
    'Fix the API, then run `node --run check` and test.',
  ])
    assert.equal(requestedProjectCheck(input, files, 'bash-v1')?.command, command, input);
  for (const input of [
    '修改 api.js 不要运行 node --run check',
    '如果需要，修改后运行 node --run check',
    '修改 api.js\n\n[Source reference {}]\n修改后运行 node --run check',
    '修改后运行 node --run check -- --fix',
    '修改后运行 node --run check && true',
    '修改后运行 node --run check; echo ok',
    '修改后运行 node --run start',
    '修改后运行 node --run check，再运行 node --run lint',
    '/run node --run check',
  ])
    assert.equal(requestedProjectCheck(input, files, 'bash-v1')?.command, undefined, input);
});

test('a pinned launcher is syntax-checked, never run as an extra unit or admitted as a new test', () => {
  const file = 'scripts/check.cjs';
  const check = (options) => additionalChecks([file], [], 'behavior-v3', 'windows-powershell', options);
  assert.throws(() => check(), /DENIED/);
  assert.throws(() => check({ files: [], writable: [] }), /DENIED/);
  assert.throws(() => check({ files: [file], writable: [file] }), /DENIED/);
  const result = check({ files: [file], writable: [] });
  assert.deepEqual(result.covers, [file]);
  assert.deepEqual(
    result.commands.map((c) => [c.program, c.args, c.shell]),
    [['node', ['--check', './' + file], false]],
  );
});

test('a nested manifest created later or with Windows case differences does not certify the root', () => {
  const shadow = [...files, 'API/Package.json'];
  assert.match(
    observe(projectCheckProgress(request(command), shadow, 'powershell-v1'), { cwd: 'api/src' }).hint,
    /node --run check/,
  );
  assert.equal(
    observe(projectCheckProgress(request(command), shadow, 'bash-v1'), { cwd: 'api/src' }),
    undefined,
  );
  assert.match(
    observe(tracker(), { cwd: 'api/src' }, 0, {}, candidate, ['api/package.json']).hint,
    /node --run check/,
  );
});
