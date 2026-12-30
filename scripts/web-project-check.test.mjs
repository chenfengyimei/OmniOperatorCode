import assert from 'node:assert/strict';
import { test } from 'node:test';
import { packageCheckProgress, requestedPackageCheck } from '../product/composition/dist/project-check.js';
import { additionalChecks } from '../product/composition/dist/build-files.js';
import { commandDirectory, commandInputs } from '../product/composition/dist/command-inputs.js';
import { proposedCheck } from '../product/composition/dist/worker-repair.js';

const command = 'node --run check';
const candidate = 'a'.repeat(64);
const changed = 'b'.repeat(64);
const files = ['package.json', 'api/src/count.js', 'ui/package.json', 'ui/src/count.js'];
const tracker = (shell = 'bash-v1') => packageCheckProgress(command, files, shell);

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
    assert.equal(requestedPackageCheck(input), command, input);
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
    assert.equal(requestedPackageCheck(input), undefined, input);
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
    observe(packageCheckProgress(command, shadow, 'powershell-v1'), { cwd: 'api/src' }).hint,
    /node --run check/,
  );
  assert.equal(observe(packageCheckProgress(command, shadow, 'bash-v1'), { cwd: 'api/src' }), undefined);
  assert.match(
    observe(tracker(), { cwd: 'api/src' }, 0, {}, candidate, ['api/package.json']).hint,
    /node --run check/,
  );
});
