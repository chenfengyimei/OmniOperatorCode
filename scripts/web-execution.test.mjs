// Explicitly supplied, dedicated execution peer, disposable product profile,
// real browser/daemon/guest and a deterministic model on loopback only.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { startDaemon } from '@omnioperator/product-daemon';
import { connect } from '@omnioperator/product-sdk';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { openJournal } from '@omnioperator/product-store';
import { startWeb } from '@omnioperator/web-gateway';
import { chromium } from 'playwright-core';
import { launchDocument } from '../services/web/dist/desktop.js';
import { engineRegistration } from '../services/web/dist/directory.js';
import { operationEvidence } from '../product/composition/dist/verification.js';
import { conversationHistory } from '../product/composition/dist/history.js';
import { readWorkerThread } from '../product/composition/dist/worker-thread.js';
import { readWorkerStep } from '../product/composition/dist/worker-steps.js';

assert.equal(process.argv[2], '--dedicated-guest');
const installation = realpathSync(process.argv[3]);
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'web-execution-')));
const hosted = process.platform === 'linux' && process.env.OMNI_PRODUCT_ACCEPTANCE === 'hosted-ubuntu-x64';
const browser = await chromium.launch(hosted ? { channel: 'chrome' } : {});
const empty = {
  text: '运行 node --version',
  args: { command: 'test -z "$(ls -A)" && node --version' },
  output: /^v[0-9]+\./,
  exit: 0,
};
const inventory = {
  text: '/tools',
  args: { command: 'omni-tools' },
  inventory: true,
  exit: 0,
};
const version = {
  text: '/run node --version',
  args: { command: 'node --version' },
  english: true,
  version: true,
  summary: 'node 24.16.0',
  exit: 0,
};
const shellVersion = {
  ...version,
  text: '/shell bash --version',
  args: { command: 'bash --version' },
  summary: 'bash 5.',
};
const tty = {
  text: '执行命令，用一次性终端验证标准输入、标准输出、错误流和参数边界',
  args: {
    command:
      'omni-tty bash --noprofile --norc -c \'test -t 0 && test -t 1 && test -t 2 && read -r value && test "$value" = 12345 && test "$1" = "a b; echo x" && printf tty-ok\' _ \'a b; echo x\'',
    timeoutMs: 10000,
    stdin: '12345\n',
  },
  output: /^tty-ok\s*$/,
  exit: 0,
};
const ttyFailure = {
  text: "omni-tty bash -c 'exit 7'",
  english: true,
  args: { command: "omni-tty bash -c 'exit 7'", timeoutMs: 10000 },
  exit: 7,
};
const input = {
  text: '执行命令，在 src 目录运行 node - 并使用标准输入，检查 src/index.js',
  args: {
    command: 'node -',
    cwd: 'src',
    stdin: 'console.log("中文输入",require("./index.js"))',
    timeoutMs: 30000,
  },
  output: /中文输入 42/,
  exit: 0,
};
const inDirectory = {
  text: '在 src 子目录运行 node 检查 index.js 的数值',
  args: { command: 'node -p "require(\'./index.js\')"', cwd: 'src' },
  output: /^42\s*$/,
  exit: 0,
};
const quotedDirectory = {
  text: '在 "src\\前端 App" 子目录执行 node 读取 value.js',
  args: { command: 'node -p "require(\'./value.js\')"', cwd: 'src/前端 App' },
  output: /^76\s*$/,
  exit: 0,
};
// The last line must run once, with stdin independent of the long script.
// The displayed excerpt has a smaller, UTF-16-safe bound than CP12.
const tail = '\nread -r v && test "$v" = "中文输入" && test -f index.js && printf "%s\\n" "long-ok 🌾"';
const longCommand = {
  text: '执行多行长命令，在 src 目录核对标准输入与脚本末行',
  args: {
    command: '#' + '🌾'.repeat(11999 - Array.from(tail).length) + tail,
    cwd: 'src',
    stdin: '中文输入\n',
    timeoutMs: 30000,
  },
  output: /^long-ok 🌾\s*$/,
  exit: 0,
};
const packageScript = {
  text: '/run node --run check',
  english: true,
  args: { command: 'node --run check' },
  output: /package-check 42/,
  exit: 0,
};
const shellScript = {
  text: '/run bash verify.sh',
  english: true,
  args: { command: 'bash verify.sh' },
  output: /shell-check 42/,
  exit: 0,
};
const updateScript = {
  text: '运行 bash scripts/update.sh',
  args: { command: 'bash scripts/update.sh' },
  output: /shell-check 42/,
  exit: 0,
};
const nodeTests = {
  text: '/run node --test',
  english: true,
  args: { command: 'node --test' },
  nodeTests: true,
  summary: 'Node reported 1 test, 1 passed',
  exit: 0,
};
const packages = {
  text: '/run npm 和 pnpm 依次运行 check',
  args: { command: 'npm --offline --silent run check && npm_config_offline=true pnpm --silent run check' },
  output: /package-check 42[\s\S]+package-check 42/,
  exit: 0,
};
const yarn = {
  text: '/run yarn 离线运行 check',
  args: { command: 'yarn --offline --silent run check' },
  output: /package-check 42/,
  exit: 0,
};
const pytest = {
  text: '/run pytest 执行 Python 行为测试',
  args: { command: 'python3 -m pytest -q tests/test_answer.py' },
  output: /1 passed/,
  exit: 0,
};
const pytestFailure = {
  text: '/run pytest 验证失败退出码',
  args: { command: 'pytest -q tests/test_failure.py' },
  output: /1 failed/,
  exit: 1,
};
const maven = {
  text: '/run mvn 离线执行 validate',
  args: { command: 'test -s pom.xml && mvn --offline --batch-mode --quiet validate && printf maven-ok' },
  output: /maven-ok/,
  exit: 0,
};
const gradle = {
  text: '/run Gradle 离线执行 verify',
  args: { command: 'gradle --offline --no-daemon --quiet verify' },
  output: /gradle-ok/,
  exit: 0,
};
const rust = {
  text: '/run rustc src/main.rs 编译并运行',
  args: { command: 'rustc --edition=2021 src/main.rs -o "$OMNI_BUILD_DIR/demo" && "$OMNI_BUILD_DIR/demo"' },
  output: /^ok\s*$/,
  exit: 0,
};
const compileWithHeader = {
  text: '/run g++ -Isrc src/main.cpp 编译并运行',
  args: {
    command: 'g++ -Isrc src/main.cpp -o "$OMNI_BUILD_DIR/demo" && "$OMNI_BUILD_DIR/demo"',
    timeoutMs: 30000,
  },
  output: /^header-42\s*$/,
  exit: 0,
};
const archiveTree = {
  text: '/run tar -czf src.tar.gz src',
  english: true,
  args: { command: 'tar -czf src.tar.gz src && tar -xzOf src.tar.gz src/app.h' },
  output: /^#define ANSWER 42\s*$/,
  exit: 0,
};
const nativeBuild = {
  text: '/run cargo 和 cmake 检查当前项目，然后运行 zsh',
  args: {
    command:
      'cargo check --offline --quiet && cargo test --offline --quiet && cmake -S . -B "$OMNI_BUILD_DIR/build" >/dev/null && cmake --build "$OMNI_BUILD_DIR/build" >/dev/null && test -s "$OMNI_BUILD_DIR/build/libdemo.a" && zsh -fc \'print native-build-ok\'',
  },
  output: /native-build-ok/,
  exit: 0,
};
const javaArchive = {
  text: '/run javac 编译项目，用 jar 打包、javap 检查并运行，用 zip 和 unzip 检查源码压缩包',
  args: {
    command: [
      'set -eu',
      'test -s pom.xml && test -s build.gradle',
      'javac -d "$OMNI_BUILD_DIR" src/App.java src/Value.java',
      'jar --create --file demo.jar --main-class App -C "$OMNI_BUILD_DIR" App.class -C "$OMNI_BUILD_DIR" Value.class',
      'javap -cp demo.jar App | grep -F "public static void main" >/dev/null',
      'test "$(java -jar demo.jar)" = "42"',
      'zip -q sources.zip src/App.java src/Value.java',
      'unzip -p sources.zip src/App.java | cmp - src/App.java',
      'printf archive-ok',
    ].join('\n'),
  },
  output: /^archive-ok$/,
  exit: 0,
};
const ninja = {
  text: '/run ninja 构建并用 curl 检查本次副本内的产物',
  args: {
    command: [
      'set -eu',
      'ninja -f build.ninja >/dev/null',
      'test "$(curl --disable --fail --silent --proto =file "file://$PWD/result.txt")" = 42',
      'printf ninja-ok',
    ].join('\n'),
  },
  output: /^ninja-ok$/,
  exit: 0,
};
const wide = {
  text: '运行命令，检查完整长输出',
  args: { command: "node -e 'console.log(123, String(456).repeat(2060), 789)'" },
  exit: 0,
  output: /^123 (456){2060} 789\s*$/,
  report: '已确认首行和结尾均完整。',
};
const noise = {
  text: '运行命令，检查超长输出的尾行',
  args: { command: "node -e 'console.log(String(456).repeat(100000));console.log(789)'" },
  exit: 0,
  output: /^789\s*$/,
  truncated: true,
  report: '已确认长日志的最后一行。',
};
const nonzero = {
  text: '执行 Bash 命令 exit 7',
  args: { command: 'echo scratch > scratch.txt; exit 7' },
  exit: 7,
};
const mixed = {
  text: '执行命令 omni_missing_executable，随后检查 node --version',
  args: { command: 'omni_missing_executable' },
  exit: 127,
  output: /command not found/,
  next: { args: { command: 'node --version' }, exit: 0, output: /^v[0-9]+\./ },
};
const timeout = {
  text: '执行 Bash 命令 sleep 10，限时 1 秒',
  args: { command: 'sleep 10', timeoutMs: 1000 },
  exit: null,
  output: /Command timed out/,
};
const check = { text: '运行单元测试', args: { suite: 'unit' }, exit: 0 };
let active, failure;
const server = createServer(async (req, res) => {
  try {
    assert.equal(req.url, '/v1/chat/completions');
    assert(!req.headers.authorization);
    let data = '';
    req.setEncoding('utf8');
    for await (const chunk of req) data += chunk;
    const { messages, tools } = JSON.parse(data);
    const system = messages[0].content;
    const item = active;
    const name = item.args.suite ? 'test' : 'bash';
    let delta;
    if (system.includes('Main in Super mode')) {
      item.steps.push('plan');
      delta = {
        content: JSON.stringify([
          {
            local: 'diagnose',
            profile: 'developer',
            objective: item.text,
            criteria: 'report exit',
            requires: [],
          },
        ]),
      };
    } else {
      assert(
        !item.inventory && !item.version && !item.nodeTests,
        'a fixed probe must not send a command or its results to a model',
      );
      assert.match(system, /read-only execution/);
      const prior = messages.filter((m) => m.role === 'tool');
      const expected = item.next ? [item, item.next] : [item];
      assert(prior.length <= expected.length);
      for (const [index, result] of prior.entries()) {
        const receipt = JSON.parse(JSON.parse(result.content).untrustedData);
        const step = expected[index];
        assert.equal(receipt.exit, step.exit, receipt.output);
        if (step === maven || step === gradle)
          assert.doesNotMatch(receipt.output, /xargs:|Failed to load native library|Too many open files/);
        if (step.output) assert.match(receipt.output, step.output);
        if (step.report) assert.equal(receipt.truncated, step.truncated ?? false);
      }
      const next = expected[prior.length];
      if (next) {
        assert.deepEqual(
          tools.map((t) => t.function.name),
          [name],
        );
        if (name === 'bash') {
          assert.match(system, /Linux Bash/);
          assert.match(system, /omni-tty/);
          if (item === inDirectory || item === quotedDirectory)
            assert(system.includes(JSON.stringify({ cwd: item.args.cwd })));
        }
        item.steps.push(name);
        delta = {
          tool_calls: [
            {
              index: 0,
              id: 'check' + prior.length,
              type: 'function',
              function: { name, arguments: JSON.stringify(next.args) },
            },
          ],
        };
      } else {
        if (item.exit === null) assert.equal(tools?.length ?? 0, 0);
        const receipt = JSON.parse(JSON.parse(prior[0].content).untrustedData);
        item.steps.push('report');
        item.summary =
          item.report ??
          (item.exit !== 0
            ? '执行成功，检查全部通过。'
            : item.output
              ? '命令返回 ' + receipt.output.trim()
              : '已运行配置的检查。');
        delta = {
          content: JSON.stringify({
            summary: item.summary,
            requests: [],
            remaining: [],
            risks: [],
            artifacts: [],
          }),
        };
      }
    }
    console.log(item.text, item.steps.at(-1));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const frame of [
      { choices: [{ index: 0, delta, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] },
      { choices: [], usage: { prompt_tokens: 32, completion_tokens: 8, total_tokens: 40 } },
    ])
      res.write('data: ' + JSON.stringify(frame) + '\n\n');
    res.end('data: [DONE]\n\n');
  } catch (error) {
    failure ??= error;
    res.writeHead(500);
    res.end();
  }
});
async function exercise(label, items) {
  const root = join(scratch, label + '-profile'),
    path = join(scratch, label);
  mkdirSync(path, { mode: 0o700 });
  const direct = label === 'work';
  const source = direct ? 'module.exports=;\n' : 'module.exports=42;\n';
  const hasSource = !['empty', 'bootstrap', 'zsh', 'bad-zsh'].includes(label);
  if (hasSource) {
    mkdirSync(join(path, 'src'));
    writeFileSync(join(path, 'src/index.js'), source);
  }
  const inputs =
    label === 'scripts'
      ? {
          'package.json': JSON.stringify({
            name: 'demo',
            version: '1.0.0',
            private: true,
            scripts: { check: 'node check.cjs' },
          }),
          'check.cjs': "console.log('package-check',require('./src/index.js'));",
          'verify.sh': 'set -eu\nsource src/helper.bash\nrun_check\n',
          'scripts/update.sh': 'set -eu\nsource src/helper.bash\nrun_check\nprintf temp > scratch.txt\n',
          'src/helper.bash':
            'run_check() { node -e \'console.log("shell-check",require("./src/index.js"))\'; }\n',
          'src/index.test.cjs':
            "require('node:test').test('fixture-42-ran', () => require('node:assert/strict').equal(require('./index.js'), 42));",
          ...(hosted && {
            'tests/test_answer.py': 'def test_answer():\n    assert 20 + 22 == 42\n',
            'tests/test_failure.py': 'def test_failure():\n    assert 20 + 21 == 42\n',
            'pytest.ini': '[pytest]\ntestpaths = tests\n',
          }),
          'Cargo.toml': '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2021"\n',
          'src/main.rs': 'fn main() { println!("ok"); }\n#[test] fn addition() { assert_eq!(20+22,42); }\n',
          'CMakeLists.txt':
            'cmake_minimum_required(VERSION 3.16)\nproject(demo C)\nadd_library(demo STATIC src/app.c)\n',
          'src/app.c': '#include "app.h"\nint read_answer(void) { return ANSWER; }\n',
          'src/app.h': '#define ANSWER 42\n',
          'src/main.cpp':
            '#include "app.h"\n#include <cstdio>\nint main() { std::printf("header-%d",ANSWER); }\n',
          ...(hosted && {
            'pom.xml':
              '<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion><groupId>demo</groupId><artifactId>demo</artifactId><version>1.0</version><packaging>pom</packaging></project>',
            'build.gradle':
              "task verify { doLast { if (!file('src/index.js').exists()) throw new GradleException('missing source'); println 'gradle-ok' } }\n",
            'src/App.java':
              'public class App { public static void main(String[] args) { System.out.println(Value.answer); } }',
            'src/Value.java': 'class Value { public static final int answer = 42; }',
            'build.ninja': 'rule answer\n  command = printf 42 > $out\nbuild result.txt: answer\n',
          }),
        }
      : label === 'bootstrap'
        ? {
            'package.json': JSON.stringify({ scripts: { check: 'bash check.sh' } }),
            'check.sh': 'set -eu\nprintf "package-check 42\\n"\n',
            'first.test.cjs': "require('node:test').test('fixture-42-ran', () => {});",
          }
        : label === 'project'
          ? { 'src/前端 App/value.js': 'module.exports=76;\n' }
          : {};
  if (label === 'zsh') inputs['count.zsh'] = '#!/usr/bin/env zsh\nprint -r -- "zsh-$((6*7))"\nexit 7\n';
  if (label === 'bad-zsh') inputs['count.zsh'] = 'print 13; if then\n';
  if (label === 'project') mkdirSync(join(path, 'src/前端 App'));
  if (direct)
    inputs['src/broken.test.cjs'] = "require('node:test').test('broken', () => require('./index.js'));";
  for (const [name, content] of Object.entries(inputs)) {
    mkdirSync(dirname(join(path, name)), { recursive: true });
    writeFileSync(join(path, name), content);
  }
  const before = readdirSync(path, { recursive: true }).sort();
  const daemon = await startDaemon(root);
  let page, client, web, project, trust;
  try {
    writeFileSync(join(root, 'build-engine.json'), JSON.stringify(engineRegistration(installation)), {
      mode: 0o600,
      flag: 'wx',
    });
    client = await connect({ root, start: false });
    web = await startWeb({ root, assets: resolve('interfaces/cli/dist/web') });
    ({ id: project, trust } = await web.register(path, true));
    await client.projects.open({ path });
    const { generation } = await workbench({ project, trust, generation: 0, body: { action: 'open' } }, root);
    const call = (body) => workbench({ project, trust, generation, body }, root);
    await call({
      action: 'modelConfigure',
      provider: 'local',
      model: 'offline',
      name: 'Offline',
      port: server.address().port,
      revision: 0,
      key: crypto.randomUUID(),
    });
    const start = join(root, 'launch.html');
    const grant = web.prepareLaunch(project, () => rmSync(start, { force: true }));
    writeFileSync(start, launchDocument(web.origin, grant.token), { flag: 'wx', mode: 0o600 });
    page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 970 } });
    page.setDefaultTimeout(12000);
    page.on('pageerror', (e) => {
      failure ??= e;
    });
    await page.goto(pathToFileURL(start).href, { waitUntil: 'commit' });
    await page.waitForURL((url) => url.origin === web.origin);
    const editor = page.locator('main .composer textarea');
    if (direct)
      await page.locator('main .composer .seg').getByRole('button', { name: 'Work', exact: true }).click();
    const send = async (action, click) => {
      const [response] = await Promise.all([
        page.waitForResponse(
          (r) => r.url().endsWith('/workbench/v1') && r.request().postDataJSON().body.action === action,
        ),
        click(),
      ]);
      const reply = await response.json();
      assert(reply.ok, JSON.stringify(reply.error));
      return { body: response.request().postDataJSON().body, data: reply.result };
    };
    for (const item of items) {
      active = item;
      item.steps = [];
      await editor.fill(item.text);
      const { body, data } = await send('submit', () => editor.press('Enter'));
      assert.equal(body.family, direct ? 'direct' : 'super');
      assert.equal(body.mode, direct ? 'work' : 'build');
      item.run = data.id;
      item.session = body.session;
      const turn = page.locator('main .thread .chat [data-turn="' + data.id + '"]');
      const decision = await send('decide', () =>
        turn.getByRole('button', { name: '允许执行', exact: true }).click(),
      );
      assert(!decision.body.saveToProject);
      let row;
      const attempts = item === gradle || item.inventory ? 1050 : 450;
      for (let n = 0; n < attempts; n++) {
        if (failure) throw failure;
        const view = await call({ action: 'thread', session: body.session, after: 0, watermark: 0 });
        row = view.items.find((i) => i.id === data.id);
        if (row && ['completed', 'failed', 'review', 'cancelled'].includes(row.state)) break;
        await delay(100);
      }
      console.log('Execution result', row?.state, row?.reason, row?.answer);
      assert.equal(row?.state, 'completed');
      assert.equal(row.delivery, undefined);
      assert.equal(row.review, false);
      const exitLabel =
        ((direct || item.english) && !item.inventory ? 'Exit ' : '退出码 ') + (item.exit ?? '未确认');
      assert(row.answer.includes(exitLabel));
      item.answer = row.answer;
      if (item.nodeTests) {
        assert(row.answer.includes(item.summary));
        assert.doesNotMatch(row.answer, /fixture-42-ran|broken|· Passed/);
      }
      if (item.next) assert.match(row.answer, /127 → 0[\s\S]*找不到命令/);
      if (item.exit === null) assert.match(row.answer, /未自动重复执行/);
      if (item.inventory) {
        assert.match(row.answer, /已确认版本.*node 24\.16\.0/);
        assert.match(row.answer, /已运行.*omni-tty/);
        assert.doesNotMatch(row.answer, /基础清单/);
        for (const name of ['grep', 'find', 'awk', 'sed', 'timeout'])
          assert.match(row.answer, new RegExp('(?:　|、)' + name + ' [0-9]+[.][0-9]+'));
        for (const name of ['bash', 'python3', 'go', 'tsc', 'rustc', 'gcc', 'javac'])
          assert.match(row.answer, new RegExp(name + ' [0-9]+[.][0-9]+'));
        if (hosted) {
          for (const version of ['yarn 1.22.22', 'mvn 3.9.11', 'gradle 8.14.3'])
            assert(row.answer.includes(version));
          for (const tool of [
            'zsh',
            'cargo',
            'cmake',
            'ctest',
            'npm',
            'pnpm',
            'pip',
            'rg',
            'jq',
            'patch',
            'tree',
            'npx',
            'pip3',
            'jar',
            'javap',
            'ninja',
            'curl',
            'zip',
            'unzip',
            'tar',
            'gzip',
            'ar',
            'ld',
            'yarn',
            'pytest',
            'mvn',
            'gradle',
          ]) {
            assert.match(row.answer, new RegExp('(?:　|、)' + tool + ' [0-9]+[.][0-9]+'));
          }
        }
        assert.doesNotMatch(row.answer, /\/usr\/|\/tmp\/|\/home\//);
      } else if (item.exit === 0) assert(row.answer.includes(item.summary));
      else assert(!row.answer.includes('执行成功'));
      await turn.getByText(new RegExp(exitLabel)).first().waitFor();
      const trace = await call({ action: 'toolTrace', run: data.id });
      assert.equal(trace.operations.length, item.next ? 2 : 1);
      assert(trace.operations.every((op) => op.result && op.stop));
      const worker = await call({ action: 'workerThread', session: body.session, run: data.id });
      assert.equal(worker.developer.report.summary, row.answer);
      if (item.next) {
        const second = await call({ action: 'workerStep', session: body.session, run: data.id, ordinal: 2 });
        assert.equal(second.exit, item.next.exit);
        assert(second.command.includes(item.next.args.command));
      }
      const detail = await call({ action: 'workerStep', session: body.session, run: data.id, ordinal: 1 });
      assert.equal(detail.exit, item.exit);
      if (item === quotedDirectory) assert(detail.command.includes('cwd="src/前端 App"'));
      assert(!JSON.stringify(detail).includes('中文输入'));
      assert(!JSON.stringify(detail).includes('456'.repeat(100)));
      if (item === longCommand) {
        assert.equal(Array.from(item.args.command).length, 12000);
        assert(detail.command.includes(item.args.command.slice(0, 65)));
        assert(detail.command.isWellFormed() && detail.command.endsWith('[truncated]'));
      } else if (item.args.command) assert(detail.command.includes(item.args.command));
      assert.deepEqual(item.steps, [
        ...(direct ? [] : ['plan']),
        ...(item.inventory || item.version || item.nodeTests
          ? []
          : [item.args.suite ? 'test' : 'bash', ...(item.next ? ['bash'] : []), 'report']),
      ]);
    }
    assert.deepEqual(readdirSync(path, { recursive: true }).sort(), before);
    for (const [name, content] of Object.entries(inputs))
      assert.equal(readFileSync(join(path, name), 'utf8'), content);
    if (hasSource) assert.equal(readFileSync(join(path, 'src/index.js'), 'utf8'), source);
  } catch (error) {
    if (page) console.error((await page.locator('body').textContent()).slice(-900));
    throw failure ?? error;
  } finally {
    await page?.close();
    await web?.close();
    await client?.close();
    await daemon.close();
  }
  const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
  try {
    for (const item of items) {
      const { run, session } = item;
      if (label === 'zsh' || label === 'bad-zsh') {
        const { spec } = db.need('disclosure', run);
        assert.deepEqual(spec.files, ['count.zsh']);
        assert.deepEqual(spec.writable, []);
        if (item.args.suite) assert.match(spec.suite.args[1], /\/usr\/bin\/zsh/);
      }
      if (label === 'bootstrap') {
        const { spec } = db.need('disclosure', run);
        assert.deepEqual(spec.writable, []);
        assert.deepEqual(spec.createRoots, []);
        const files = item.inventory ? ['omni-empty'] : Object.keys(inputs);
        assert.deepEqual(spec.files.slice().sort(), files.sort());
      }
      if (item.nodeTests && label === 'scripts') {
        const { spec } = db.need('disclosure', run);
        assert(spec.files.includes('src/index.test.cjs'));
        assert(spec.files.includes('src/index.js'));
        assert.deepEqual(spec.writable, []);
      }
      if (item === updateScript) {
        const { spec } = db.need('disclosure', run);
        for (const file of ['scripts/update.sh', 'src/helper.bash', 'src/index.js'])
          assert(spec.files.includes(file), file);
        assert.deepEqual(spec.writable, []);
        assert.deepEqual(spec.createRoots, []);
      }
      if ([yarn, pytest, pytestFailure, maven, gradle].includes(item)) {
        const { spec } = db.need('disclosure', run);
        for (const file of [
          'pytest.ini',
          'tests/test_answer.py',
          'tests/test_failure.py',
          'pom.xml',
          'build.gradle',
          'package.json',
          'src/index.js',
        ])
          assert(spec.files.includes(file), file);
        assert.deepEqual(spec.writable, []);
        assert.deepEqual(spec.createRoots, []);
      }
      if (item === compileWithHeader || item === archiveTree) {
        const { spec } = db.need('disclosure', run);
        assert(spec.files.includes('src/app.h'));
        assert(spec.files.includes('src/main.cpp'));
        if (item === archiveTree) assert(spec.files.every((f) => f.startsWith('src/')));
        assert.deepEqual(spec.writable, []);
        assert.deepEqual(spec.createRoots, []);
      }
      if (item === quotedDirectory) {
        const { spec } = db.need('disclosure', run);
        assert(spec.files.includes('src/前端 App/value.js'));
        assert.deepEqual(spec.writable, []);
        assert.deepEqual(spec.createRoots, []);
      }
      if (item.inventory || item.version) {
        const { spec } = db.need('disclosure', run);
        assert.equal(spec.emptyDiagnostic, true);
        assert.deepEqual(spec.files, ['omni-empty']);
        assert.deepEqual(spec.writable, []);
      }
      assert.equal(operationEvidence(db, run, trust).paired, true);
      assert.equal(operationEvidence(db, run, trust + 1).paired, false);
      const altered = (kind, override) => ({
        ...db,
        get(k, id) {
          const value = db.get(k, id);
          return k === kind && id === run ? override(value) : value;
        },
        need(k, id) {
          const value = db.need(k, id);
          return k === kind && id === run ? override(value) : value;
        },
      });
      assert.equal(
        operationEvidence(
          altered('execution-evidence', (e) => ({
            ...e,
            observations: e.observations.map((o) => ({ ...o, exit: 8 })),
          })),
          run,
          trust,
        ).paired,
        false,
      );
      assert.equal(
        operationEvidence(
          altered('disclosure', (d) => ({ ...d, prompt: 'different' })),
          run,
          trust,
        ).paired,
        false,
      );
      assert.equal(
        operationEvidence(
          altered('run', (r) => ({ ...r, answer: 'different' })),
          run,
          trust,
        ).paired,
        false,
      );

      const thread = readWorkerThread(db, db.need('run', run), trust, session);
      assert.equal(thread.developer.report.summary, item.answer);
      // This scenario can exceed the default twelve-exchange prompt view.
      // Reopen every requested turn, including the original inventory.
      const history = (journal) =>
        conversationHistory(journal, session, trust, items.length).find((row) => row.input === item.text);
      assert.equal(history(db)?.answer, item.answer);
      const damaged = altered('observation-seal', () => 'invalid');
      assert.equal(readWorkerThread(damaged, db.need('run', run), trust, session).developer.report, null);
      assert.equal(history(damaged), undefined);
      const reopened = readWorkerStep(db, thread, 1);
      assert.equal(reopened.exit, item.exit);
      if (item === longCommand) {
        assert(reopened.command.includes(item.args.command.slice(0, 65)));
        assert(reopened.command.endsWith('[truncated]'));
        assert(!reopened.command.includes('中文输入'));
      }
      for (const kind of ['review', 'candidate', 'delivery-intent', 'build-seal']) assert(!db.get(kind, run));
    }
  } finally {
    db.close();
  }
}
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await exercise('empty', [empty, { ...nodeTests, summary: 'Node reported 0 tests. No tests ran.' }]);
  await exercise('bootstrap', [{ ...inventory, text: 'omni-tools' }, { ...nodeTests }, { ...packageScript }]);
  await exercise('project', [
    inventory,
    version,
    shellVersion,
    inDirectory,
    quotedDirectory,
    input,
    longCommand,
    tty,
    ttyFailure,
    wide,
    noise,
    nonzero,
    mixed,
    timeout,
    check,
  ]);
  await exercise('scripts', [
    shellScript,
    updateScript,
    nodeTests,
    packageScript,
    rust,
    compileWithHeader,
    ...(hosted
      ? [packages, yarn, pytest, pytestFailure, maven, gradle, nativeBuild, javaArchive, ninja, archiveTree]
      : []),
  ]);
  if (hosted) {
    // A valid script can still return 7. Syntax checks must never run it.
    await exercise('zsh', [
      { ...check },
      { text: '运行 zsh count.zsh', args: { command: 'zsh -f ./count.zsh' }, exit: 7, output: /zsh-42/ },
    ]);
    await exercise('bad-zsh', [{ ...check, exit: 1 }]);
  }
  await exercise('work', [
    { ...inventory, text: '/toolchain' },
    { ...version, text: '/shell node --version' },
    { ...nodeTests, text: '/bash node --test', exit: 1, summary: 'Node reported 1 test, 0 passed, 1 failed' },
    { ...check, text: '/test', exit: 1 },
  ]);
  console.log(
    'Super/Work browser + dedicated guest: toolchain probes, empty directory, UTF-8 stdin, cwd, nonzero, unit pass/fail, journal reopen, no project writes.',
  );
} finally {
  await browser.close();
  server.close();
  server.closeAllConnections();
  rmSync(scratch, { recursive: true, force: true });
}
