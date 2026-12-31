import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digest, openJournal } from '@omnioperator/product-store';
import { compactArguments } from '@omnioperator/rt-contracts/observation-v1';
import { workerPageSize } from '@omnioperator/wb-contracts';
import { observationReport } from '../product/composition/dist/execution-receipts.js';
import { diagnosticOutput } from '../product/composition/dist/diagnostics.js';
import { hunk } from '../product/composition/dist/review.js';
import { changeSummary, singleNumberChange } from '../product/composition/dist/change-summary.js';
import { observeMessages } from '../product/composition/dist/worker-thread.js';
import { readWorkerStep, terminalCalls } from '../product/composition/dist/worker-steps.js';
import { saveMessages, storedMessages, workerPage } from '../product/composition/dist/worker-pages.js';
import { projectReply } from '../services/web/dist/projection.js';

const source = 'backend/app.js';
const companion = 'backend/app.test.js';
const files = [companion, source];
const project = 'project';
const run = 'run';
const session = 'session';
const thread = {
  project,
  run,
  session,
  trust: 1,
  generation: 1,
  cursor: 1,
  input: 'check',
  mode: 'build',
  state: 'running',
  created: 1,
  files: [],
  developer: { assignment: null, report: null },
  reviewer: null,
  operations: [],
};

test('a transient numeric repair is not presented as the original project value', () => {
  const review = { changes: [{ patch: hunk('    return 12\n', '    return 76\n') }] };
  const delta = singleNumberChange(review);
  assert.deepEqual(delta, { from: '12', to: '76' });
  const note = '返回值从 0 更改为 76，原测试保留。';
  assert.equal(changeSummary(note, delta), '返回值更改为 76，原测试保留。');
  assert.equal(changeSummary('Changed the total from `0` to `76`.', delta), 'Changed the total to `76`.');
  assert.deepEqual(singleNumberChange({ changes: [{ patch: hunk('x = -1.2;', 'x = 3.4;') }] }), {
    from: '-1.2',
    to: '3.4',
  });
  for (const sentence of [
    '从 12 修改为 76',
    '更新值为 76',
    '范围从 0 到 76',
    '从 0 改为 761',
    'Changed from 0 to 76.5',
    'Ranges from 0 to 76',
  ]) {
    assert.equal(changeSummary(sentence, delta), sentence);
  }
  for (const other of [
    undefined,
    { changes: [...review.changes, ...review.changes] },
    { ...review, create: 'new.py' },
    { ...review, patchPages: [{}] },
    { changes: [{ patch: hunk('return 12;', 'throw 76;') }] },
    { changes: [{ patch: hunk('[12,3]', '[76,7]') }] },
  ])
    assert.equal(changeSummary(note, singleNumberChange(other)), note);
});

test('only an entirely successful read-only run may quote a Worker report', () => {
  const report = (codes, shell = 'bash-v1', input = '运行命令') =>
    observationReport(
      shell === 'test' ? { commandOnly: 'test' } : { commandOnly: 'command', diagnostic: shell },
      codes.map((exit) => ({ exit })),
      input,
    );
  assert.throws(() => report([]), /REVIEW/);
  assert.deepEqual(report([0, 0]), { passed: true, status: 'Bash · 执行成功 · 退出码 0 → 0' });
  const mixed = report([127, 0]);
  assert.equal(mixed.passed, false);
  assert.match(mixed.status, /执行失败.*127 → 0[\s\S]*找不到命令/);
  assert.match(report([126], 'bash-v1', '/run tool').status, /cannot be executed/);
  assert.match(report([0, 7, ...Array(10).fill(0)]).status, /第 2 条命令执行失败，退出码为 7/);
  assert.doesNotMatch(report([127], 'powershell-v1').status, /Bash|找不到命令/);
  assert.doesNotMatch(report([126], 'test').status, /Bash|文件无法执行/);
  assert.match(report([null]).status, /未自动重复执行/);
  assert.match(report([null], 'powershell-v1', '/run foo').status, /unconfirmed/);
});

for (const shell of ['bash', 'powershell']) {
  test(shell + ' only displays the exact compressed command with a settled effect', () => {
    const db = openJournal(':memory:', project);
    try {
      const spec = { project, files, writable: [source], diagnostic: shell + '-v1' };
      db.atomic(() => db.put('disclosure', run, { spec }));
      const observe = observeMessages(db, run, files);
      const args = JSON.stringify({
        cwd: 'backend',
        command: '#' + '🌾'.repeat(4097) + '\nnode -',
        stdin: 'private-string',
      });
      const compact = compactArguments(args, 'bash');
      const changed = JSON.stringify({ ...JSON.parse(compact), cwd: 'elsewhere' });
      const data = {
        candidate: 'a'.repeat(64),
        kind: 'bash',
        status: 'passed',
        exit: 0,
        output: 'private-result',
        truncated: false,
      };
      for (const [effect, projection, confirmed] of [
        [undefined, compact, false],
        ['unknown', compact, false],
        ['none', changed, false],
        ['none', compact, true],
      ]) {
        observe('developer', { messages: [] }, [
          { kind: 'call', index: 0, name: 'bash', id: 'id', arguments: args },
          { kind: 'end', finish: 'tool_calls' },
          { kind: 'done' },
        ]);
        observe('developer', {
          messages: [
            { role: 'assistant', calls: [{ id: 'id', name: 'bash', arguments: projection }] },
            {
              role: 'tool',
              callId: 'id',
              content: JSON.stringify({
                callId: 'id',
                status: 'ok',
                effect,
                untrustedData: JSON.stringify(data),
              }),
            },
          ],
        });
        const calls = storedMessages(db, run).calls;
        const detail = readWorkerStep(db, { ...thread, calls }, calls.length);
        assert.equal(detail.status, confirmed ? 'returned' : 'requested');
        assert.equal(detail.exit, confirmed ? 0 : null);
        if (confirmed) {
          assert(detail.command.isWellFormed() && detail.command.endsWith('\n[truncated]'));
          assert.doesNotMatch(JSON.stringify(db.need('worker-steps', run)), /private-/);
        } else assert.equal(detail.command, null);
      }
    } finally {
      db.close();
    }
  });
  test(shell + ' requested, returned, historical and downgraded through the same bound call', () => {
    const db = openJournal(':memory:', project);
    try {
      const spec = { project, files, writable: [source], diagnostic: shell + '-v1' };
      db.atomic(() => db.put('disclosure', run, { spec }));
      const observe = observeMessages(db, run, files);
      const args = JSON.stringify({ command: 'node -', cwd: 'backend', stdin: 'private-string' });
      const invoke = (name, owner) =>
        observe(
          'developer',
          { messages: [] },
          [
            { kind: 'call', index: 0, name, id: 'id', arguments: args },
            { kind: 'end', finish: 'tool_calls' },
            { kind: 'done' },
          ],
          owner,
        );
      const stored = () => storedMessages(db, run);
      const list = () => terminalCalls(db, run, stored(), 0, true);
      const detail = () => readWorkerStep(db, { ...thread, calls: stored().calls }, 1);
      invoke('bash');
      assert.equal(list()[0].shell, shell);
      assert.equal(list()[0].file, source);
      assert.equal(detail().status, 'requested');
      assert.equal(detail().exit, null);
      assert.equal(detail().command, null);
      const response = {
        candidate: 'a'.repeat(64),
        kind: 'bash',
        status: 'failed',
        exit: 7,
        output: 'private-output',
        truncated: false,
      };
      observe('developer', {
        messages: [
          { role: 'assistant', calls: [{ id: 'id', name: 'bash', arguments: args }] },
          {
            role: 'tool',
            callId: 'id',
            content: JSON.stringify({
              callId: 'id',
              status: 'ok',
              effect: 'none',
              untrustedData: JSON.stringify(response),
            }),
          },
        ],
      });
      invoke('unknown');
      assert.equal(list()[1].shell, undefined);
      assert.equal(detail().exit, 7);
      assert.equal(detail().status, 'returned');
      assert.match(detail().command, /cwd="backend".*stdin=…\nnode -/);
      assert.doesNotMatch(JSON.stringify([stored(), db.need('worker-steps', run)]), /private-/);
      const reply = { ...thread, calls: list() };
      const envelope = { project, trust: 1, generation: 1, body: { action: 'workerThread', session, run } };
      for (const version of ['1.45.0', '1.46.0']) {
        const view = projectReply({ ...envelope, version }, reply);
        assert.deepEqual(view.calls, version === '1.46.0' ? reply.calls : stored().calls);
      }
      assert.equal(reply.calls[0].shell, shell);
      // Remove the index to exercise a verified old receipt without replay.
      const { terminals, ...payload } = stored();
      assert.deepEqual(terminals, [0]);
      db.atomic(() => db.put('worker-thread', run, { payload, seal: digest(payload) }));
      assert.deepEqual(list(), reply.calls);
      const mismatch = structuredClone(payload);
      mismatch.calls[0].at++;
      assert.throws(() => terminalCalls(db, run, mismatch, 0, true), /CONFLICT/);
      db.atomic(() => db.put('disclosure', run, { spec: { ...spec, verification: 'check' } }));
      assert.equal(list()[0].shell, undefined);
      assert.equal(detail().command, null);
    } finally {
      db.close();
    }
  });
}

test('multiple editable files leave shared calls unassigned and preserve page-relative shell indices', () => {
  const db = openJournal(':memory:', project);
  try {
    const spec = { project, files, writable: files, diagnostic: 'bash-v1' };
    db.atomic(() => db.put('disclosure', run, { spec }));
    const observe = observeMessages(db, run, files);
    for (const owner of [undefined, source, 'outside.js'])
      observe(
        'developer',
        { messages: [] },
        [
          { kind: 'call', index: 0, name: 'bash', id: 'id', arguments: '{"command":"pwd"}' },
          { kind: 'end', finish: 'tool_calls' },
          { kind: 'done' },
        ],
        owner,
      );
    const entry = storedMessages(db, run);
    assert.deepEqual(
      terminalCalls(db, run, entry, 0, true).map((c) => [c.file, c.shell]),
      [
        [null, 'bash'],
        [source, 'bash'],
        [null, 'bash'],
      ],
    );
    const calls = Array.from({ length: workerPageSize + 2 }, (_, i) => ({
      name: 'other',
      file: null,
      at: i + 1,
    }));
    const data = { developer: thread.developer, reviewer: null, calls };
    db.atomic(() => saveMessages(db, run, data, 0, new Set([1, workerPageSize])));
    const index = storedMessages(db, run);
    const page = workerPage(db, index, workerPageSize);
    assert.deepEqual(index.terminals, [1]);
    assert.deepEqual(page.terminals, [0]);
    assert.deepEqual(
      terminalCalls(db, run, page, workerPageSize, false).map((c) => c.shell),
      ['bash', undefined],
    );
    assert.throws(() => terminalCalls(db, run, { ...page, terminals: [3] }, workerPageSize, false), /REVIEW/);
  } finally {
    db.close();
  }
});

import {
  toolchainHeader,
  toolchainHeaderV2,
  toolchainHeaderV3,
  toolchainHeaderV4,
  toolchainHeaderV5,
  toolchainPrograms,
  toolchainProgramsV1,
  toolchainProgramsV2,
  toolchainProgramsV3,
  toolchainProgramsV4,
  toolchainProgramsV5,
} from '@omnioperator/cp-core';
import { toolchainScript } from '../coding/host/dist/toolchain.js';
import { toolchainReport, toolchainTurn } from '../product/composition/dist/toolchain.js';

test('paired inventories retain their exact release order and identifiers', () => {
  const base =
    'bash sh zsh node tsc npm pnpm yarn python python3 pip go rustc cargo gcc g++ java javac make cmake ctest git rg jq patch tree clangd-18';
  const extended =
    base +
    ' pip3 grep find awk sed timeout curl npx ninja jar javap zip unzip tar gzip ar ld pytest mvn gradle omni-tty';
  const win = 'PowerShell cmd.exe node tsc where.exe findstr.exe git python npm pnpm';
  const previous = win + ' pwsh python3 pip pip3 npx corepack Get-Command curl.exe tar.exe';
  const archive = previous + ' omni-pack omni-unzip';
  assert.deepEqual(
    [toolchainHeaderV2, toolchainHeaderV3, toolchainHeaderV4, toolchainHeaderV5, toolchainHeader],
    ['omni-tools/v2', 'omni-tools/v3', 'omni-tools/v4', 'omni-tools/v5', 'omni-tools/v5'],
  );
  for (const [catalog, bash, ps] of [
    [toolchainProgramsV1, base, win],
    [toolchainProgramsV2, extended, previous],
    [toolchainProgramsV3, extended, archive],
    [toolchainProgramsV4, extended, archive + ' yarn'],
    [toolchainProgramsV5, extended, archive + ' yarn omni-ps'],
  ]) {
    assert.equal(catalog.bash.join(' '), bash);
    assert.equal(catalog.powershell.join(' '), ps);
  }
});

for (const windows of [false, true]) {
  const shell = windows ? 'powershell-v1' : 'bash-v1';
  const scripts = toolchainScript(windows);
  const names = windows ? toolchainPrograms.powershell : toolchainPrograms.bash;
  const rows = names.map(
    (name, i) => name + ' ' + (['5.1.0', 'ok', 'failed', 'missing', 'timeout', 'unknown'][i] ?? '1.2.3'),
  );
  const lines = [toolchainHeader, ...rows];
  const legacyNames = windows ? toolchainProgramsV3.powershell : toolchainProgramsV3.bash;
  const legacyRows = legacyNames.map(
    (name, i) => name + ' ' + (['5.1.0', 'ok', 'failed', 'missing', 'timeout', 'unknown'][i] ?? '1.2.3'),
  );
  const legacyLines = [toolchainHeaderV3, ...legacyRows];
  const previous = windows ? toolchainProgramsV1.powershell : toolchainProgramsV1.bash;
  const old = rows.slice(0, previous.length);
  test(shell + ' toolchain results have fixed order, public versions and no paths', () => {
    assert(scripts.length <= 4096);
    assert.match(scripts, windows ? /cmd.exe \/d \/c ver/ : /go version/);
    if (windows) {
      assert.doesNotMatch(scripts, /Get-Command -Name \$tool|\| *&|\bRead-Host\b/i);
      assert.match(scripts, /Get-Command -Name Get-ChildItem -CommandType Cmdlet -ListImported/);
      assert.match(scripts, /\$PSModuleAutoLoadingPreference='None'/);
      assert.match(scripts, /\$env:PATH[.]Split/);
      assert.match(scripts, /tar.exe -cf/);
      assert.match(scripts, /omni-pack \$probe/);
      assert.match(scripts, /omni-unzip \$zip/);
      assert.match(scripts, /omni-ps\.cmd 'Write-Output 42'/);
    } else {
      assert.match(scripts, /omni-tty bash -c 'test -t 0 && test -t 1 && test -t 2/);
      assert.match(scripts, /javap -version/);
    }
    assert(scripts.includes(toolchainHeader));
    assert(scripts.includes(names.join(windows ? "','" : ' ')));
    assert.doesNotMatch(scripts, /[.]Source|Exception[.]Message/);
    const text = toolchainReport(shell, lines.join(windows ? '\r\n' : '\n'));
    assert(!text.includes('基础清单'));
    const legacyText = toolchainReport(shell, legacyLines.join('\n'));
    assert(!legacyText.includes('基础清单'));
    if (windows) assert(!legacyText.includes('yarn'));
    const v4 = [
      toolchainHeaderV4,
      ...rows.slice(0, (windows ? toolchainProgramsV4.powershell : toolchainProgramsV4.bash).length),
    ];
    assert.doesNotMatch(toolchainReport(shell, v4.join('\n')), /omni-ps/);
    if (windows) {
      assert.throws(() => toolchainReport(shell, [toolchainHeaderV4, ...rows].join('\n')), /REVIEW/);
      assert.throws(() => toolchainReport(shell, [toolchainHeaderV5, ...v4.slice(1)].join('\n')), /REVIEW/);
    }
    if (windows)
      assert.throws(
        () =>
          toolchainReport(
            shell,
            [toolchainHeaderV4, ...toolchainProgramsV3.powershell.map((name) => name + ' ok')].join('\n'),
          ),
        /REVIEW/,
      );
    assert.throws(() => toolchainReport(shell, ['omni-tools/v6', ...rows].join('\n')), /REVIEW/);
    assert.match(toolchainReport(shell, old.join('\n') + '\n'), /基础清单/);
    assert.equal(toolchainReport(shell, lines.join('\r\n') + '\r\n'), text);
    const v2 = [
      toolchainHeaderV2,
      ...rows.slice(0, (windows ? toolchainProgramsV2.powershell : toolchainProgramsV2.bash).length),
    ];
    const compatible = toolchainReport(shell, v2.join('\n'));
    if (windows) {
      assert.match(compatible, /未核对归档能力/);
      const converted = lines.map((line) => (line.startsWith('tar.exe ') ? 'tar.exe via-pack' : line));
      assert.match(toolchainReport(shell, converted.join('\n')), /直接打包未通过.*omni-pack.*读回/);
      assert.match(
        toolchainReport(
          shell,
          legacyLines.map((line) => (line.startsWith('tar.exe ') ? 'tar.exe via-pack' : line)).join('\n'),
        ),
        /直接打包未通过.*omni-pack.*读回/,
      );
      assert.throws(() => toolchainReport(shell, [toolchainHeaderV3, ...rows].join('\n')), /REVIEW/);
      assert.throws(() => toolchainReport(shell, [toolchainHeaderV2, ...rows].join('\n')), /REVIEW/);
      assert.throws(() => toolchainReport(shell, [toolchainHeader, ...legacyRows].join('\n')), /REVIEW/);
      assert.throws(() => toolchainReport(shell, [toolchainHeader, ...v2.slice(1)].join('\n')), /REVIEW/);
      assert.throws(
        () => toolchainReport(shell, v2.join('\n').replace(/tar[.]exe .+/, 'tar.exe via-pack')),
        /REVIEW/,
      );
    } else assert.equal(compatible, text);
    const longest = names.map((name) => name + ' 123456.12345678.12345678.12345678');
    assert(toolchainReport(shell, [toolchainHeader, ...longest].join('\n')).length <= 2048);
    for (const label of ['已确认版本', '已运行', '未找到', '启动或检查失败', '检查超时', '版本未确认'])
      assert(text.includes(label));
    for (const wrong of [
      lines.slice(1),
      [toolchainHeader, ...old],
      old.slice(1),
      old.toReversed(),
      [...lines, '', ''],
      [...lines, ' ', ''],
      [toolchainHeader, ...rows.toReversed()],
      [...lines, lines[0]],
      lines.toReversed(),
      ...[
        '/private/path',
        '1.2.3 echo',
        'via-pack',
        'version',
        '__proto__',
        'unknown[link]',
        'ok\nsecret',
      ].map((value) => [toolchainHeader, names[0] + ' ' + value, ...rows.slice(1)]),
    ])
      assert.throws(() => toolchainReport(shell, wrong.join('\n')), /REVIEW/);
  });
  test(shell + ' toolchain executes only under one exact grant and never replays', () => {
    const base = 'a'.repeat(64);
    const turn = toolchainTurn(shell, base);
    const tools = [{ name: 'bash' }];
    assert.throws(() => turn({ tools: [], messages: [] }), /DENIED/);
    assert.throws(() => turn({ tools: [...tools, { name: 'edit' }], messages: [] }), /DENIED/);
    const [call] = turn({ tools, messages: [] });
    assert.equal(call.name, 'bash');
    assert.deepEqual(JSON.parse(call.arguments), { command: 'omni-tools', timeoutMs: 90000 });
    assert.throws(() => turn({ tools, messages: [] }), /REVIEW/);
    const result = (id, candidate, truncated = false) =>
      turn({
        tools,
        messages: [
          { role: 'assistant', calls: [call] },
          {
            role: 'tool',
            callId: id,
            content: JSON.stringify({
              callId: id,
              status: 'ok',
              effect: 'none',
              untrustedData: JSON.stringify({
                kind: 'bash',
                status: 'passed',
                exit: 0,
                truncated,
                candidate,
                output: lines.join('\n'),
              }),
            }),
          },
        ],
      });
    assert.throws(() => result('other', base), /REVIEW/);
    assert.throws(() => result(call.id, 'b'.repeat(64)), /REVIEW/);
    assert.throws(() => result(call.id, base, true), /REVIEW/);
    assert.match(JSON.parse(result(call.id, base)[0].text).summary, /已确认版本/);
  });
}

test('version requests select one fixed invocation, reject extra arguments and expose only numbers', () => {
  const base = 'c'.repeat(64);
  const tools = [{ name: 'bash' }];
  for (const request of [
    '/run node --version && echo other',
    '/run node --version\nwhoami',
    '/shell node --version && echo other',
    '/bash node --test\nwhoami',
    '/powershell node --test; dir',
    '/run .\\node.exe --version',
    '/run git -c x=y --version',
    '/run node -e "foo()"',
    '说明\n\n[Source reference {}]\n/run node --version',
  ])
    assert.throws(() => toolchainTurn('bash-v1', base, request), /DENIED/);
  for (const alias of ['/run', '/shell', '/bash', '/powershell']) {
    for (const shell of ['bash-v1', 'powershell-v1']) {
      for (const command of ['node --version', 'node --test']) {
        const turn = toolchainTurn(shell, base, alias + ' ' + command);
        const [call] = turn({ tools, messages: [] });
        assert.equal(JSON.parse(call.arguments).command, command);
        assert.throws(() => turn({ tools, messages: [] }), /REVIEW/);
      }
    }
  }
  function result(shell, command, output, truncated = false, exit = 0, actual = command) {
    const turn = toolchainTurn(shell, base, '/run ' + command);
    const [call] = turn({ messages: [], tools });
    assert.equal(JSON.parse(call.arguments).command, actual);
    assert.throws(() => turn({ messages: [], tools }), /REVIEW/);
    const receipt = {
      kind: 'bash',
      status: exit === 0 ? 'passed' : 'failed',
      exit,
      truncated,
      output,
      candidate: base,
    };
    const reply = (original) =>
      turn({
        tools,
        messages: [
          { role: 'assistant', calls: [original] },
          {
            role: 'tool',
            callId: call.id,
            content: JSON.stringify({
              callId: call.id,
              status: 'ok',
              effect: 'none',
              untrustedData: JSON.stringify(receipt),
            }),
          },
        ],
      });
    assert.throws(() => reply({ ...call, arguments: '{"command":"echo changed"}' }), /REVIEW/);
    return JSON.parse(reply(call)[0].text).summary;
  }
  for (const shell of ['bash-v1', 'powershell-v1']) {
    assert.equal(result(shell, 'node -v', 'v24.16.0\n'), 'node 24.16.0');
    assert.equal(result(shell, 'tsc --version', 'Version 6.0.3\n'), 'tsc 6.0.3');
    assert.equal(result(shell, 'yarn --version', '1.22.22\n'), 'yarn 1.22.22');
    assert.equal(result(shell, 'node --version', 'v24.16.0 /private/info'), 'node · Version unconfirmed');
    assert.equal(result(shell, 'node --version', 'v24.16.0', true), 'node · Version unconfirmed');
    assert.doesNotMatch(result(shell, 'node --version', 'v24.16.0', false, 7), /24\.16/);
  }
  for (const [tool, banner, version] of [
    ['mvn', 'Apache Maven 3.9.11 (hash)\nJava version: 21.0.9', '3.9.11'],
    ['gradle', 'Welcome to Gradle 8.14.3!\r\n------\r\nGradle 8.14.3\r\n------\r\nJVM: 21.0.9', '8.14.3'],
    ['pytest', 'pytest 7.4.4', '7.4.4'],
  ]) {
    const command = tool + ' --version';
    const text = diagnosticOutput('JVM 21.0.9 /tmp/private\n' + banner);
    const unknown = tool + ' · Version unconfirmed';
    assert.equal(result('bash-v1', command, text), tool + ' ' + version);
    assert.equal(result('bash-v1', command, text, true), unknown);
    assert.equal(result('bash-v1', command, 'JVM 21.0.9'), unknown);
    assert.equal(result('bash-v1', command, diagnosticOutput(banner + '\n' + banner)), unknown);
    assert.equal(
      result('bash-v1', command, diagnosticOutput(banner.replaceAll(version, version + '-dev'))),
      unknown,
    );
    assert.throws(() => toolchainTurn('bash-v1', base, '/run ' + command + ' | cat'), /DENIED/);
  }
  assert.equal(result('bash-v1', 'go version', 'go version go1.22.2 linux/arm64'), 'go 1.22.2');
  assert.equal(
    result('powershell-v1', 'curl --version', 'curl 8.5.0 (Windows)', false, 0, 'curl.exe --version'),
    'curl.exe 8.5.0',
  );
  assert.equal(result('powershell-v1', 'curl.exe --version', 'curl 8.5.0 (Windows)'), 'curl.exe 8.5.0');
  for (const name of ['powershell', 'powershell.exe']) {
    assert.equal(
      result(
        'powershell-v1',
        name + ' --version',
        diagnosticOutput('5.1.26100.34029\r\n'),
        false,
        0,
        '$PSVersionTable.PSVersion.ToString()',
      ),
      'PowerShell 5.1.26100.34029',
    );
    assert.throws(() => toolchainTurn('powershell-v1', base, '/run ' + name + ' --version; dir'), /DENIED/);
  }
  for (const version of ['Version', '版本']) {
    assert.equal(
      result(
        'powershell-v1',
        'cmd.exe /d /c ver',
        diagnosticOutput('\r\nMicrosoft Windows [' + version + ' 10.0.26100.34034]\r\n'),
      ),
      'cmd.exe 10.0.26100.34034',
    );
  }
  assert.equal(result('bash-v1', 'cmake --version', 'cmake version 3.28.3\n\nOther line'), 'cmake 3.28.3');
  for (const [name, output, version] of [
    ['bash', 'GNU bash, version 5.2.21(1)-release (aarch64-unknown-linux-gnu)', '5.2.21'],
    ['zsh', 'zsh 5.9 (x86_64-ubuntu-linux-gnu)', '5.9'],
    ['pwsh', 'PowerShell 7.5.2', '7.5.2'],
    ['npx', '11.13.0', '11.13.0'],
    ['pip', 'pip 24.0 from /usr/lib/python3/dist-packages/pip (python 3.12)', '24.0'],
    ['pip3', 'pip 24.0 from /usr/lib/python3/dist-packages/pip (python 3.12)', '24.0'],
    ['gcc', 'gcc (Ubuntu 13.3.0-6ubuntu2) 13.3.0', '13.3.0'],
    ['g++', 'g++ (Ubuntu 13.3.0-6ubuntu2) 13.3.0', '13.3.0'],
    ['java', 'openjdk 21.0.9 2025-10-21', '21.0.9'],
    ['make', 'GNU Make 4.3\nBuilt for x86_64', '4.3'],
    ['ninja', '1.11.1', '1.11.1'],
    ['curl', 'curl 8.5.0 (x86_64-pc-linux-gnu) libcurl/8.5.0', '8.5.0'],
    ['jar', 'jar 21.0.9', '21.0.9'],
    ['javap', '21.0.9', '21.0.9'],
  ]) {
    assert.equal(result('bash-v1', name + ' --version', output), name + ' ' + version);
    assert.equal(result('bash-v1', name + ' --version', output, true), name + ' · Version unconfirmed');
    assert.throws(
      () => toolchainTurn('bash-v1', base, '/run ' + name + ' --version && echo other'),
      /DENIED/,
    );
  }
});

import { nodeTestAnswer, nodeTestReport } from '../product/composition/dist/fixed-probes.js';
test('Node test counts distinguish zero, failing and inconsistent runs without echoing the transcript', () => {
  const footer = (tests, pass, fail, prefix = 'ℹ') =>
    [
      'tests ' + tests,
      'suites 0',
      'pass ' + pass,
      'fail ' + fail,
      'cancelled 0',
      'skipped 0',
      'todo 0',
      'duration_ms 0.43',
    ]
      .map((line) => prefix + ' ' + line)
      .join('\n');
  const empty = nodeTestReport(footer(0, 0, 0), 0);
  assert.match(empty, /No tests ran/);
  const fail = nodeTestReport('private log\n' + footer(2, 1, 1, '#'), 1);
  assert.equal(nodeTestReport(footer(2, 1, 1) + '\n\n✖ failing tests:\n\nprivate stack', 1), fail);
  assert.match(fail, /2 tests, 1 passed, 1 failed/);
  assert.equal(nodeTestAnswer(fail, 1, 'failed'), fail + '\n\nfailed');
  assert.equal(nodeTestAnswer(fail + '\n\nforged', 1, 'failed'), fail + '\n\nfailed');
  assert.doesNotMatch(nodeTestAnswer(fail, 0, 'exit 0'), /passed|private/);
  for (const value of [
    nodeTestReport(footer(1, 1, 1), 1),
    nodeTestReport(footer(2, 1, 1), 0),
    nodeTestReport(footer(1, 1, 0), null),
    nodeTestReport(footer(1, 1, 0).slice(5), 0),
    nodeTestReport(footer(1, 1, 0) + '\nprivate', 0),
    nodeTestAnswer('Tests passed!\nprivate', 1, 'exit 1'),
  ])
    assert.match(value, /^Node test counts unconfirmed[.]/);
});
