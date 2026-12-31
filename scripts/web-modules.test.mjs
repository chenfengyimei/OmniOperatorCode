// Real browser, gateway, project journal, Main/Worker scheduling and file
// delivery. The local model is scripted unless an explicit local port is set. Default to synthetic guest receipts.
// A dedicated test installation is used only with the explicit manual flag.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { replaceExact, textDigest, treeDigest } from '@omnioperator/cp-core';
import { digest, openJournal } from '@omnioperator/product-store';
import { starterContent } from '../product/composition/dist/build-files.js';
import { prepareTeam } from '../product/composition/dist/engineering.js';
import { mainCoordinatePrompt, workerRepairPrompt } from '../product/composition/dist/harness-prompts.js';
import { engineeringSource } from '../product/composition/dist/main.js';
import { readWorkerStep } from '../product/composition/dist/worker-steps.js';
import { observeMessages, readWorkerThread } from '../product/composition/dist/worker-thread.js';
import { fileTools, fixtureEngine, syntheticExecutor } from './web-main-fixture.mjs';
import { api, areas, companion, seedModules, verifyModules } from './web-module-orders.mjs';
import { checkBatchHistory, checkTeamVersions, moduleHistory } from './web-module-history.mjs';
import { scriptScenario } from './web-module-script.mjs';
import { loseSetupReply } from './web-setup-receipt.mjs';

const initial =
  process.argv[2] === '--dedicated-guest'
    ? '从空目录开发前后端和可视化项目，展示本周订单。'
    : '从空目录开发前后端和可视化项目，展示本周订单，不使用子代理。';
const parallel = process.argv[2] === '--dedicated-guest' && process.env.OMNI_MODULE_PARALLEL === '1';
const followUp =
  process.argv[2] === '--dedicated-guest'
    ? '继续' +
      (parallel ? '' : '按顺序') +
      '更新前后端和可视化，展示本月订单，让一个子代理运行命令检查原页面。'
    : '继续更新前后端和可视化，展示本月订单，不使用子代理。';
// Keep the interface requirement in the middle of the original request,
// outside both excerpts used for a genuinely undersized model window.
const examples = Array.from({ length: 750 }, (_, i) => 'ORD-' + (1000 + i)).join(',');
const change = [followUp, examples, '本月返回 count 为 76，柱宽为订单数量的四倍。', examples].join('\n');
const front = 'frontend/index.html',
  back = 'backend/server.js',
  chart = 'visualization/chart.js';
const theme = 'frontend/assets/theme.css';
const contract = 'GET /orders returns JSON with count as a number';
const paths = [front, back, chart];
function example(month) {
  const period = month ? '本月' : '本周';
  return {
    [front]: `<!doctype html><html><head><meta charset="utf-8"><title>订单</title><link rel="stylesheet" href="/theme.css"></head><body><h1>${period}订单</h1><div id="chart"></div><script src="/chart.js"></script></body></html>`,
    [theme]: `h1 {\n  color: ${month ? 'navy' : 'teal'};\n}`,
    [back]: `const {createServer}=require('node:http'), fs=require('node:fs');
createServer((req,res)=>{
if(req.url==='/orders')return res.end(JSON.stringify({count:${month ? 76 : 12}}));
if(req.url==='/theme.css'){res.setHeader('content-type','text/css');return res.end(fs.readFileSync('frontend/assets/theme.css'));}
if(req.url==='/chart.js')return res.end(fs.readFileSync('visualization/chart.js'));
res.end(fs.readFileSync('frontend/index.html'));
}).listen(0,'127.0.0.1',function(){process.send(this.address().port)});`,
    [chart]: `fetch('/orders').then(r=>r.json()).then(({count})=>{
document.querySelector('#chart').innerHTML='<svg width="400" height="60"><rect height="24" width="'+count*4+'" fill="${month ? 'navy' : 'teal'}"/></svg><span>'+count+' 单</span>';
});`,
  };
}
const entries = (names, source) => names.map((f) => [f, source[f]]);
const first = example(false),
  second = example(true);
const summary = '订单接口、页面标题与柱状图已对齐。';
const original = Object.fromEntries(paths.map((f) => [f, starterContent(f)]));
const writeError = (error) => writeFileSync(join(process.cwd(), '..', 'failure'), String(error.stack));
if (process.send && process.env.OMNI_MODULE_TEST === 'temporary') {
  assert.equal(process.cwd(), process.argv[2]);
  assert.match(process.cwd(), /web-modules-[^/\\]+[/\\]profile$/);
  const cache = new Map();
  syntheticExecutor({
    onFailure: writeError,
    delivery(spec, db, id) {
      if (spec.verification) return cache.get(spec.verification);
      const input = db.need('input', id).text;
      const updating = input === change;
      assert(updating || input === initial);
      const before = updating ? first : original;
      const completed = updating ? spec.files : [spec.files[0]];
      const after = { ...before, ...Object.fromEntries(entries(completed, updating ? second : first)) };
      const result = { base: entries(spec.files, before), final: entries(spec.files, after) };
      if (!updating && completed.includes(front)) result.final.push([theme, first[theme]]);
      if (updating) assert(spec.files.includes(theme));
      cache.set(id, result);
      return result;
    },
    async develop({ db, id, settings, plan, meter, expected }) {
      const { spec } = plan;
      const text = db.need('input', id).text;
      let holds = 0;
      if (text === change) {
        const reserve = meter.reserve;
        meter.reserve = (key, protect, amount) => {
          assert(amount > 20480);
          const free = meter.available();
          const held = reserve(key, protect, amount);
          assert(held && meter.available() <= free - Math.floor(amount / 20480));
          assert.equal(reserve(key, protect, amount), undefined);
          holds++;
          return {
            settle(tokens) {
              held.settle(tokens);
              assert.throws(() => held.settle(tokens), /DENIED/);
              assert.equal(reserve(key, protect, amount), undefined);
            },
          };
        };
      }
      const observe = observeMessages(db, id, spec.files, true, meter.assigned, expected.base);
      const driver = prepareTeam(db, id, plan, meter, settings, meter.valid);
      const source = engineeringSource(
        settings,
        db.project,
        id,
        [],
        spec,
        undefined,
        undefined,
        observe,
        text,
        undefined,
        driver,
        meter,
      );
      const messages = [
        { role: 'system', content: 'Develop in the approved project.' },
        {
          role: 'user',
          content: JSON.stringify({
            objective: text,
            criteria: 'approved modules',
            format: 'json',
            inputs: [],
          }),
        },
      ];
      const tools = fileTools();
      tools.push({
        name: 'test',
        description: 'Run the approved unit suite.',
        parameters: JSON.stringify({
          type: 'object',
          properties: { suite: { type: 'string', minLength: 1, maxLength: 4096 } },
          required: ['suite'],
          additionalProperties: false,
        }),
      });
      const decide = (tools) =>
        Array.fromAsync(
          source.stream(
            { model: settings.model, maxTokens: 2048, messages, tools },
            new AbortController().signal,
          ),
        );
      const planFrames = await decide([]);
      assert(planFrames.some((f) => f.kind === 'text' && f.text.includes('developer')));
      const working = new Map(expected.base);
      const checked = [];
      // Exercise the read view across a full page before the actual edit.
      // These are synthetic guest observations, not paid model requests.
      if (text === initial && spec.files.includes(front)) {
        const file = front;
        const contents = working.get(file);
        const args = JSON.stringify({ file });
        const result = { file, text: contents, digest: textDigest(contents) };
        for (let n = 0; n < 256; n++) {
          const call = { id: 'page-' + n, name: 'read', arguments: args };
          observe('developer', { messages }, [
            { ...call, kind: 'call', index: 0 },
            { kind: 'end', finish: 'tool_calls' },
            { kind: 'done' },
          ]);
          observe('developer', {
            messages: [
              { role: 'assistant', content: '', calls: [call] },
              {
                role: 'tool',
                callId: call.id,
                content: JSON.stringify({
                  callId: call.id,
                  status: 'ok',
                  effect: 'none',
                  untrustedData: JSON.stringify(result),
                }),
              },
            ],
          });
          checked.push({ kind: 'read' });
        }
      }
      for (let index = 0; index < 18; index++) {
        const frames = await decide(tools);
        const call = frames.find((f) => f.kind === 'call');
        if (!call) {
          assert.equal(checked.at(-1).kind, 'test');
          assert.deepEqual([...working], expected.final);
          if (text === change) assert.equal(holds, 3);
          return checked;
        }
        const args = JSON.parse(call.arguments);
        const { file } = args;
        const before = working.get(file);
        let data;
        if (call.name === 'read') data = { file, text: before, digest: textDigest(before) };
        else if (call.name === 'edit') {
          assert.equal(
            args.expected,
            textDigest(before),
            JSON.stringify({ args, prior: messages.at(-1), frames }),
          );
          const updated = replaceExact(before, {
            path: file,
            expected: args.expected,
            before: args.before,
            after: args.after,
          });
          working.set(file, updated);
          data = { file, digest: textDigest(updated), candidate: treeDigest([...working]) };
        } else if (call.name === 'create') {
          assert.equal(file, theme);
          assert.equal(before, undefined);
          working.set(file, args.text);
          data = { file, digest: textDigest(args.text), candidate: treeDigest([...working]) };
        } else {
          assert.equal(call.name, 'test');
          data = {
            candidate: treeDigest([...working]),
            status: 'passed',
            exit: 0,
            outputDigest: 'a'.repeat(64),
          };
        }
        checked.push({ kind: call.name === 'create' ? 'edit' : call.name, head: treeDigest([...working]) });
        messages.push(
          {
            role: 'assistant',
            content: '',
            calls: [{ name: call.name, id: call.id, arguments: call.arguments }],
          },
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
        );
      }
      assert.fail('Developer did not finish');
    },
  });
} else await browserTrial();

async function browserTrial() {
  const dedicated = process.argv[2] === '--dedicated-guest';
  const installation = process.argv[3];
  const routing = dedicated && process.env.OMNI_MODULE_ROUTING === '1';
  const routeTask = '更新前端、后端和可视化，让三个模块的订单数量都改为 76，不使用子代理。';
  const goals = new Map(
    areas.map((file, i) => [file, ['更新订单页面到 76', '修改接口计数并校验', '修改图表数据为 76'][i]]),
  );
  const initialOwners = new Set();
  const large = dedicated && ['1', 'max', 'multi', 'wide', 'many'].includes(process.env.OMNI_MODULE_LARGE);
  // Two independent assertions catch a hardcoded answer or a change
  // to the helper instead of the requested source.
  const goHelper = 'package count\nvar offset=0\n';
  const cases = {
    ...Object.fromEntries(
      ['bash', 'sh'].map((dialect) => [
        dialect,
        [
          'count.sh',
          'count.test.cjs',
          (dialect === 'sh' ? '#!/bin/sh' : '#!/usr/bin/env bash') + '\nset -eu\necho 12\n',
          'const {test}=require("node:test"); test("shell orders",()=>{const output=require("node:child_process").execFileSync("/usr/bin/' +
            (dialect === 'sh' ? 'dash' : 'bash') +
            '",[__dirname+"/count.sh"],{encoding:"utf8"});require("node:assert/strict").equal(output.trim(),"76");});\n',
        ],
      ]),
    ),
    ...Object.fromEntries(
      ['tsx', 'jsx'].map((ext) => [
        ext,
        [
          'count.' + ext,
          'count.test.cjs',
          'import React from "react";\nfunction total()' +
            (ext === 'tsx' ? ': number' : '') +
            ' { return 12; }\nexport function Count() { return <strong>{total()}</strong>; }\n',
          "const {test}=require('node:test'); test('count component',()=>{const s=require('node:fs').readFileSync(__dirname+'/count." +
            ext +
            "','utf8'); require('node:assert/strict').match(s,/return 76;/);});\n",
        ],
      ]),
    ),
    node: [
      'count.js',
      'count.test.cjs',
      'exports.total = function () { return 12; };\n',
      "const {test}=require('node:test'); test('total',()=>require('node:assert/strict').equal(require('./count').total(),76));\n",
    ],
    python: [
      'count.py',
      'test_count.py',
      'def total():\n    return 12\n',
      'import unittest\nfrom count import total\nclass Count(unittest.TestCase):\n    def test_total(self): self.assertEqual(total(),76)\n',
    ],
    go: [
      'count.go',
      'count_test.go',
      'package count\nfunc Total() int { return 12 + offset }\n',
      'package count\nimport "testing"\nfunc TestTotal(t *testing.T){if Total()!=76 {t.Fatal("wrong total")}; offset=1; if Total()!=77 {t.Fatal("lost offset")}}\n',
    ],
    rust: [
      'count.rs',
      'count_test.rs',
      'pub fn total()->i32 { return 12; }\n',
      'mod count;\n#[test] fn total(){ assert_eq!(count::total(),76); }\n',
    ],
    cpp: [
      'count.cpp',
      'count_test.cpp',
      'int total(){ return 12; }\n',
      '#include <cassert>\nint total();\nint main(){ assert(total()==76); }\n',
    ],
    c: [
      'count.c',
      'count_test.c',
      'int total(void){ return 12; }\n',
      '#include <assert.h>\n#include "count.c"\nint main(void){ assert(total()==76); }\n',
    ],
    java: [
      'Count.java',
      'CountTest.java',
      'package backend;\npublic class Count { static int total(){ return 12; } }\n',
      'package backend;\npublic class CountTest { public static void main(String[] args) { assert Count.total()==76; } }\n',
    ],
  };
  const language = dedicated ? process.env.OMNI_MODULE_LANGUAGE : undefined;
  // A real, explicitly selected loopback endpoint may drive the same
  // disposable language trial. Never substitute a scripted answer on failure.
  const localPort = process.env.OMNI_MODULE_LOCAL_PORT;
  if (localPort !== undefined)
    assert(
      dedicated &&
        (routing ? !language : !!language) &&
        !large &&
        /^[1-9]\d{0,4}$/.test(localPort) &&
        Number(localPort) <= 65535 &&
        !process.env.CI,
    );
  if (language) assert(Object.hasOwn(cases, language));
  const [baseName, testName, source, testSource] = cases[language ?? 'python'];
  const code = 'backend/' + baseName;
  const testFile = 'backend/' + testName;
  const shellCase = language === 'bash' || language === 'sh';
  const autonomous = process.env.OMNI_MODULE_AUTONOMOUS === '1';
  const terminal = process.env.OMNI_MODULE_TERMINAL === '1';
  if (terminal) assert(localPort && language === 'python' && !autonomous);
  const idle = process.env.OMNI_MODULE_IDLE === '1';
  const premature = process.env.OMNI_MODULE_EARLY_REPORT;
  const noop = process.env.OMNI_MODULE_NOOP === '1';
  const script = ['1', 'recover', 'shell', 'shell-recover'].includes(process.env.OMNI_MODULE_SCRIPT);
  if (process.env.OMNI_MODULE_SCRIPT?.endsWith('recover')) assert(!localPort);
  if (script) assert(dedicated && language === 'node' && !autonomous && !noop && !idle && !process.env.CI);
  if (noop) assert(dedicated && language && !localPort && !premature && !idle && !process.env.CI);
  if (premature)
    assert(
      dedicated &&
        language === 'python' &&
        !localPort &&
        !process.env.CI &&
        ['stop', 'recover'].includes(premature),
    );
  if (idle) assert(dedicated && language && !localPort && !process.env.CI);
  if (autonomous) assert(localPort && language);
  const research = process.env.OMNI_MODULE_RESEARCH === '1';
  if (research) assert(dedicated && language === 'python' && !localPort && !premature && !noop && !idle);
  let researchStage = 0;
  const finding = 'count.py 定义 total，原测试要求 76。';
  const behaviorTask = script
    ? scriptScenario.task
    : terminal
      ? '请修复 ' +
        code +
        ' 返回的订单数量与现有测试要求不符的问题，保留原测试。先用 bash 工具在 backend 子目录运行 python --version，确认解释器可用，再读取文件、修改和运行 unit 检查。不要委派子代理。'
      : autonomous
        ? '请修复 ' + code + ' 返回的订单数量与现有测试要求不符的问题，保留原测试并验证修改。'
        : localPort
          ? '修改 ' +
            code +
            '。严格依次执行：先将返回值 12 改为 13，立即运行 unit 测试并确认失败。失败后再读取同目录的测试文件，找出正确的订单数量，修复并重新运行 unit。不要使用子代理或修改测试。'
          : '修改 ' + code + '，把订单数量从 12 改为 76。' + (research ? '' : '不要使用子代理。');
  const largeTask = '修改 backend/server.js，把 count 从 12 改为 76。不要使用子代理。';
  const seed = 'module.exports = { count: 12 };\n';
  // Exercise rejected planning before any developer effect. This fixture
  // must never re-send a write if a later stage fails.
  const malformedPlan = dedicated && !localPort && process.env.OMNI_MODULE_REJECT_PLAN === '1';
  const deniedPlan = dedicated && !localPort && large && process.env.OMNI_MODULE_REJECT_PLAN === 'role';
  const big = large && process.env.OMNI_MODULE_LARGE !== '1';
  // Enough high-entropy paths to exercise indexed check plans and the
  // scheduler's old 4096-target boundary on the real guest.
  const many = large && process.env.OMNI_MODULE_LARGE === 'many';
  const partName = (i) => 'part' + (many ? createHash('sha256').update(String(i)).digest('hex') : i) + '.js';
  const count = many
    ? 4608
    : !big
      ? 301
      : process.env.OMNI_MODULE_LARGE === 'multi'
        ? 12
        : process.env.OMNI_MODULE_LARGE === 'wide'
          ? 1600
          : 4096;
  // The read starts beyond the first two blocks. Keep the boundary in
  // the middle of a UTF-8 character and reuse an identical content block.
  const padding = big ? '// ' + '中'.repeat(1048576) + '\n' : '';
  const noise =
    '// ' + 'x'.repeat(many ? 1024 : count === 301 ? 18000 : count === 4096 ? 9300 : 24000) + '\n';
  const desktop = process.argv[4] === '--desktop' ? process.argv[5] : undefined;
  if (desktop)
    assert(dedicated && !large && (routing ? !!localPort : script || terminal || (!language && !localPort)));
  if (dedicated) {
    assert(installation && !process.env.CI && !process.send && process.argv.length === (desktop ? 6 : 4));
  } else assert.equal(process.argv.length, 2, 'Expected --dedicated-guest <pair> [--desktop <executable>]');
  // Only capture the isolated fixture, never a user's browser or source tree.
  const screenshots =
    dedicated && process.env.OMNI_MODULE_SCREENSHOTS === '1'
      ? mkdtempSync(join(resolve('dist'), 'super-test-'))
      : dedicated
        ? undefined
        : process.env.OMNI_WEB_SCREENSHOTS;
  if (screenshots) console.log('Screenshots', screenshots);
  const capture = async (tab, name) => {
    if (screenshots) await tab.screenshot({ path: join(screenshots, name + '.png'), animations: 'disabled' });
  };
  const { startDaemon } = await import('@omnioperator/product-daemon');
  const { connect } = await import('@omnioperator/product-sdk');
  const { workbench } = await import('@omnioperator/product-sdk/workbench-v1');
  const { startWeb } = await import('@omnioperator/web-gateway');
  const { launchDocument } = await import('../services/web/dist/desktop.js');
  const { chromium } = await import('playwright-core');
  const base = realpathSync(mkdtempSync(join(tmpdir(), desktop ? 'omni-app-' : 'web-modules-')));
  const root = join(base, 'profile'),
    path = join(base, desktop ? 'workspace' : 'project'),
    guest = join(base, 'guest');
  const disk = (file) => readFileSync(join(path, file), 'utf8');
  const exits = [];
  const correction = '纠正一下，修改 ' + theme + '，将标题颜色改成 teal。';
  const draft = 'h1 {\n  color: coral;\n}';
  const regression = 'frontend/index.test.cjs';
  const regressionText = String.raw`const {test}=require('node:test');
const assert=require('node:assert/strict');
test('order title',()=>assert.match(require('node:fs').readFileSync('frontend/index.html','utf8'),/<h1>本[周月]订单<\/h1>/));`;
  const investigation = 'grep -q 本周订单 frontend/index.html && echo temporary > child-scratch';
  const childReport = '原页面包含本周订单。';
  let investigations = 0,
    childResults = 0,
    reportedTo,
    longBuildResults = 0;
  // Cross both the previous diagnostic and the one-minute kernel defaults.
  const waitCommand = 'sleep 62 && node --check server.js && node -';
  const longCheck = {
    command: waitCommand,
    cwd: 'backend',
    timeoutMs: 105000,
    stdin: 'console.log(1, String(1).repeat(2097152)); console.log("build-ok")',
  };
  const probeTools =
    'sh bash git make grep find awk sed node tsc python python3 go rustc gcc g++ java javac rg jq patch tree';
  const probe = [
    'set -e',
    'test -f frontend/index.html',
    'echo probe > module-scratch',
    'printf "Bash %s\\n" "$BASH_VERSION"',
    'for tool in ' +
      probeTools +
      '; do command -v "$tool" >/dev/null && echo "+$tool" || echo "-$tool"; done',
    'if command -v python3 >/dev/null; then python -c \'print("python-ok")\'; fi',
    'tsc --version',
  ].join('; ');
  const probeReport = '发现前端初始页面，已检查 Bash。';
  let childCorrection = false,
    moduleCorrection = false,
    probing = 0,
    probeOwner;
  let companionReads = 0,
    failures = 0,
    repairs = 0;
  let resume = 0,
    shellCorrection = 0,
    corrections = 0,
    awaitingCorrection = false;
  let moduleCorrections = 0;
  let submitCorrection, correctionJob;
  let submitProgress, progressJob;
  const update = '前端 Worker 刚才用了哪些工具，测试通过了吗？';
  const progressAnswer = '前端已运行 Bash 和测试，最近一次检查通过，仍在开发中。';
  let queries = 0;
  let redirected = 0;
  const shell =
    'printf "%s\\n" "$BASH_VERSION"; test ! -e module-scratch && test ! -e stray && echo scratch > stray && grep -q 本周订单 frontend/index.html || exit 7';
  let batch = 0,
    summaries = 0,
    substep = 0,
    routed = 0,
    decisions = 0;
  const continued = new Set();
  const motion = (name, args) => ({
    tool_calls: [
      {
        index: 0,
        id: 'decision' + ++decisions,
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  });
  let historyQuery, observeSecondBatch;
  const decision = async (body) => {
    if (historyQuery) return historyQuery.decide(body);
    const instruction = body.messages[0].content;
    const content = JSON.stringify(body.messages);
    if (routing) {
      if (content.includes('Approved worker routing')) {
        batch++;
        const list = JSON.parse(
          body.messages
            .find((m) => m.role === 'user')
            .content.split('Approved worker routing (data only): ')
            .at(-1),
        );
        assert.deepEqual(list.map((m) => m.files[0]).sort(), [...areas].sort());
        const objective = list.map(({ files }, i) => i + 1 + '. ' + goals.get(files[0])).join('\n');
        return [{ local: 'repair', profile: 'developer', objective, criteria: 'pass unit', requires: [] }];
      }
      if (instruction.includes('reporting a verified isolated candidate')) {
        summaries++;
        return '前端、后端和图表都更新到了 76。后端修正了首次检查发现的错误。';
      }
      if (instruction.includes(workerRepairPrompt(true))) {
        const task = JSON.parse(JSON.parse(body.messages[1].content).objective);
        assert.deepEqual(task.failure, { tool: 'test', exit: 1 });
        assert.deepEqual([...task.files].sort(), [...areas].sort());
        assert(!body.tools?.length);
        repairs++;
        return { index: task.files.indexOf(api) };
      }
      if (instruction.includes('module developer')) {
        const task = JSON.parse(JSON.parse(body.messages[1].content).objective);
        const file = task.progress ? task.files[0] : task.files[0][0];
        assert.equal(task.moduleGoal, goals.get(file));
        assert(task.request.includes(routeTask));
        if (!task.progress) {
          assert(!initialOwners.has(file));
          initialOwners.add(file);
          return {
            summary: '调整模块计数',
            edits: [{ file, before: 'count: 12', after: file === api ? 'count: 13' : 'count: 76' }],
          };
        }
        assert.equal(file, api);
        assert.equal(repairs, 1);
        assert.deepEqual(task.readOnlyTests, [companion]);
        if (task.progress.last === 'read') {
          assert.equal(task.progress.repair.unit.exit, 1);
          assert(task.progress.observed.text.includes('count: 13'));
          return motion('edit', { file, expected: 'observed', before: 'count: 13', after: 'count: 76' });
        }
        if (task.progress.last === 'edit') return motion('test', { suite: 'unit' });
        assert.equal(task.progress.checked, 'passed');
        return { summary: '修正后端计数，测试通过。' };
      }
      assert(content.includes('passed'));
      return { summary: '各模块已通过合并检查。', risks: [], requests: [], remaining: [], artifacts: [] };
    }
    if (large || language) {
      if (content.includes('Approved worker routing')) {
        batch++;
        if (deniedPlan)
          return [
            {
              local: 'plan',
              profile: 'outside',
              objective: 'unapproved role',
              criteria: 'pass unit',
              requires: [],
            },
          ];
        if (malformedPlan) return '[{"local":"invalid"}]}';
        return [
          {
            local: 'repair',
            profile: 'developer',
            objective: language ? behaviorTask : largeTask,
            criteria: 'pass unit',
            requires: [],
          },
        ];
      }
      if (instruction.includes('reporting a verified isolated candidate')) {
        summaries++;
        return '已将订单数量更新到 76。';
      }
      if (language) {
        if (script) return scriptScenario.decide(++substep, body, motion, code);
        if (research && instruction.includes('disposable investigation subagent')) {
          assert(!body.tools?.length);
          const task = JSON.parse(JSON.parse(body.messages[1].content).objective);
          assert.equal(substep, 1);
          assert.equal(disk(code), source);
          switch (++researchStage) {
            case 2:
              return { action: 'search', query: 'def total', summary: '定位定义' };
            case 3:
              assert(task.evidence.some((line) => line.includes(code + ':1 def total')));
              return { action: 'search', query: 'assertEqual', summary: '检查行为要求' };
            case 4:
              assert(task.evidence.some((line) => line.includes(testFile + ':4') && line.includes('76')));
              return { action: 'finish', summary: finding };
            default:
              assert.fail('Unexpected investigation request');
          }
        }
        if (research && substep === 1) {
          const prior = body.messages.at(-1);
          assert.equal(JSON.parse(JSON.parse(prior.content).untrustedData).file, code);
          const offer = body.tools.some((t) => t.function.name === 'delegate');
          if (researchStage === 0) {
            assert(offer);
            researchStage++;
            return motion('delegate', { kind: 'explore', objective: 'Check the existing total assertion.' });
          }
          assert.equal(researchStage, 4);
          assert(!offer);
          assert(content.includes(finding));
        }
        assert(++substep <= (premature || noop ? 8 : 7));
        if (noop && substep === 2)
          return motion('edit', {
            file: code,
            expected: 'observed',
            before: 'return 12',
            after: 'return 12',
          });
        if (noop && substep === 3) {
          assert.match(instruction, /before and after were identical/);
          const lastRead = body.messages.at(-1);
          assert.equal(lastRead.role, 'tool');
          const data = JSON.parse(JSON.parse(lastRead.content).untrustedData);
          assert.equal(data.file, code);
          assert.equal(data.text, source);
          assert.equal(disk(code), source);
          console.log('Unchanged edit rejected. Worker received a fresh observation and the reason.');
        }
        if (premature && substep >= 5) {
          if (substep === 6) assert(body.messages.at(-1).content.includes('as the final step'));
          if (premature === 'stop' || substep === 5)
            return {
              summary: '提前结束，不再继续检查。',
              risks: [],
              requests: [],
              remaining: [],
              artifacts: [],
            };
        }
        const step = (premature && substep > 5) || (noop && substep > 2) ? substep - 1 : substep;
        if (idle && step === 2) {
          // Simulate slow inference across a complete container qualification
          // cycle after the first successful read. No tool has been sent yet
          // for this decision and no user approval is renewed.
          await delay(62000);
          console.log('Waited 62s between read and edit');
        }
        if (step === 4) {
          assert(content.includes('failed'));
          if (language === 'tsx' || language === 'jsx') assert.match(content, /TS17002/);
          if (shellCase) assert.match(content, /syntax error/i);
          if (language === 'go') {
            const result = body.messages.findLast(
              (m) =>
                m.role === 'tool' &&
                JSON.parse(m.content).untrustedData &&
                JSON.parse(JSON.parse(m.content).untrustedData).status === 'failed',
            );
            const failure = JSON.parse(JSON.parse(result.content).untrustedData);
            assert.match(failure.output, /wrong total/);
            assert.equal(typeof failure.truncated, 'boolean');
            console.log('Worker received the failing Go assertion');
          }
        }
        if (step === 1 || step === 4) return motion('read', { file: code });
        if ((step === 2 || step === 5) && shellCase)
          return motion('edit', {
            file: code,
            expected: 'observed',
            before: step === 2 ? 'echo 12' : 'echo 13; if then',
            after: step === 2 ? 'echo 13; if then' : 'echo 76',
          });
        if ((step === 2 || step === 5) && (language === 'tsx' || language === 'jsx'))
          return motion('edit', {
            file: code,
            expected: 'observed',
            before: step === 2 ? 'return 12' : 'return <main></aside>',
            after: step === 2 ? 'return <main></aside>' : 'return 76',
          });
        if (step === 2 || step === 5)
          return motion('edit', {
            file: code,
            expected: 'observed',
            before: step === 2 ? 'return 12' : 'return 13',
            after: step === 2 ? 'return 13' : 'return 76',
          });
        if (step === 3 || step === 6) return motion('test', { suite: 'unit' });
        assert(content.includes('passed'));
        return { summary: '修复订单计数并通过测试。', risks: [], requests: [], remaining: [], artifacts: [] };
      }
      assert(++substep < 8);
      switch (substep) {
        case 1:
          return motion('read', { file: back, ...(padding && { offset: Buffer.byteLength(padding) }) });
        case 2:
          return motion('edit', {
            file: back,
            expected: 'observed',
            before: 'count: 12',
            after: 'count: 76',
          });
        case 3:
          return motion('test', { suite: 'unit' });
        default:
          assert(content.includes('passed'));
          return { summary: '订单数量已更新。', risks: [], requests: [], remaining: [], artifacts: [] };
      }
    }
    if (dedicated && body.tools?.some((t) => t.function.name === 'list_worker_sessions')) {
      assert.match(body.messages[0].content, /offline Bash/);
      assert.doesNotMatch(body.messages[0].content, /Windows PowerShell/);
      assert(content.includes(update));
      const replies = body.messages.filter((m) => m.role === 'tool');
      if (!replies.length) {
        queries++;
        return motion('list_worker_sessions', {});
      }
      const list = JSON.parse(replies[0].content).records;
      const owner = list.find((r) => r.module === 'frontend');
      assert.equal(owner.state, 'running');
      assert(!list.some((r) => r.activity));
      if (replies.length === 1) {
        queries++;
        return motion('get_worker_records', { workerId: owner.workerId });
      }
      const response = replies[1].content;
      const record = JSON.parse(response).records[0];
      assert.equal(record.workerId, owner.workerId);
      assert.equal(record.recovered, true);
      assert(!record.needsUserDecision && !record.needsMainIntervention);
      assert(
        !response.includes('BASH_VERSION') && !response.includes(theme) && !response.includes(correction),
      );
      assert.deepEqual(
        record.activity.slice(-2).map(({ name, returned, exit }) => [name, returned, exit]),
        [
          ['bash', true, 0],
          ['test', true, 0],
        ],
      );
      if (replies.length === 2) {
        queries++;
        return motion('get_worker_checks', { workerId: owner.workerId, run: record.run });
      }
      const checks = JSON.parse(replies[2].content);
      assert.equal(checks.available, true);
      assert(!replies[2].content.includes('BASH_VERSION') && !replies[2].content.includes(front));
      assert.deepEqual(
        checks.records.map((c) => [c.scope, c.name, c.exit]),
        [
          ['worker', 'test', 0],
          ['worker', 'bash', 0],
          ['worker', 'test', 1],
          ['worker', 'bash', 7],
          ['worker', 'bash', 0],
        ],
      );
      assert.equal(checks.records[2].resolvedBy, checks.records[0].ordinal);
      assert.equal(checks.records[3].resolvedBy, checks.records[1].ordinal);
      if (replies.length === 3) {
        queries++;
        return motion('list_worker_attention', {});
      }
      assert(
        !JSON.parse(replies[3].content).records.some(
          (r) => r.workerId === owner.workerId || r.needsUserDecision,
        ),
      );
      const history = replies.slice(4).map((r) => JSON.parse(r.content));
      const last = history.at(-1);
      if (!last || last.next !== null) {
        assert(queries < 6);
        queries++;
        return motion('get_worker_activity', {
          workerId: owner.workerId,
          run: record.run,
          offset: last?.next ?? 0,
        });
      }
      assert(last.available);
      const calls = history.flatMap((r) => r.records);
      assert.equal(calls.length, last.total);
      assert.equal(history.length, 2);
      assert.deepEqual(calls.slice(-6), record.activity);
      // The first edit of an empty project's starter creates the page.
      // The Worker then creates the regression test and the stylesheet.
      assert.deepEqual(
        calls.map((c) => c.name),
        [
          'bash',
          'bash',
          'read',
          'create',
          'create',
          'test',
          'read',
          'edit',
          'create',
          'read',
          'edit',
          'bash',
          'test',
        ],
      );
      assert.deepEqual(
        calls.filter((c) => c.name === 'bash').map((c) => c.exit),
        [0, 7, 0],
      );
      assert(calls.every((c) => c.returned));
      for (const value of [front, theme, regression, 'BASH_VERSION', correction, probeReport])
        assert(!JSON.stringify(history).includes(value));
      return progressAnswer;
    }
    if (content.includes('Approved worker routing')) {
      batch++;
      if (batch === 2 || batch === 3) {
        assert.equal(disk(front), first[front]);
        assert(!existsSync(join(path, chart)));
        assert.equal(existsSync(join(path, back)), batch === 3);
      }
      if (batch === 5) {
        assert(parallel);
        assert.equal(disk(back), second[back]);
        assert.equal(disk(chart), second[chart]);
        assert.equal(disk(front), first[front]);
        assert.equal(disk(theme), first[theme]);
      }
      if (dedicated)
        return [
          {
            local: 'repair',
            profile: 'developer',
            objective: batch <= 3 ? initial : followUp,
            criteria: 'pass unit',
            requires: [],
          },
        ];
      return { profile: 'developer', objective: batch <= 3 ? initial : followUp };
    }
    if (instruction.includes('reporting a verified isolated candidate')) {
      summaries++;
      assert(
        paths.every((f) => content.includes(f)),
        content,
      );
      assert(content.includes(theme));
      if (batch === 3) {
        assert(content.includes('页面样式已更新'));
        assert(content.includes('订单服务已更新'));
      }
      return summary;
    }
    if (instruction.includes(workerRepairPrompt(false))) {
      assert(dedicated && (batch === 1 || (parallel && batch === 5)));
      assert.equal(++repairs, batch === 1 ? 1 : 2);
      assert(!body.tools?.length);
      const task = JSON.parse(JSON.parse(body.messages[1].content).objective);
      assert.deepEqual(task.failure, { tool: 'test', exit: 1 });
      assert.deepEqual(task.files, [front, batch === 1 ? regression : theme]);
      assert(!content.includes('BASH_VERSION') && !content.includes('定单'));
      return { index: task.files.indexOf(front) };
    }
    if (instruction.includes(mainCoordinatePrompt)) {
      assert.equal(batch, 1);
      assert(!body.tools?.length);
      const task = JSON.parse(JSON.parse(body.messages[1].content).objective);
      assert.equal(task.target, back);
      assert.equal(task.message, 'Need an order count endpoint');
      routed++;
      return { decision: 'forward', message: contract };
    }
    if (dedicated && instruction.includes('disposable investigation subagent')) {
      if (batch === 1) {
        const task = JSON.parse(JSON.parse(body.messages[1].content).objective);
        assert(task.question.includes('Check the initial frontend'));
        if (body.tools?.length) {
          if (parallel && !childCorrection) {
            childCorrection = true;
            return motion('bash', { command: 'exit 44', timeoutMs: 0 });
          }
          if (parallel) {
            assert.match(instruction, /Correct the timeoutMs field/);
            assert(!content.includes('exit 44'));
          }
          assert.equal(++probing, 1);
          assert.deepEqual(
            body.tools.map((t) => t.function.name),
            ['bash'],
          );
          assert(task.evidence.every((line) => line.startsWith(front + ':')));
          return motion('bash', { command: probe });
        }
        const result = JSON.parse(task.evidence);
        assert.equal(result.exit, 0, result.output);
        assert.match(result.output, /^Bash 5[.]/);
        const inventory = result.output.trim().split(/\r?\n/);
        for (const name of probeTools.split(' '))
          assert(inventory.includes('+' + name) || inventory.includes('-' + name));
        for (const name of ['bash', 'node', 'tsc']) assert(inventory.includes('+' + name));
        assert(inventory.includes('Version 6.0.3'));
        if (inventory.includes('+python3')) assert(inventory.includes('python-ok'));
        console.log('Subagent tool inventory', inventory.join(' '));
        return { summary: probeReport, action: 'finish' };
      }
      assert.equal(batch, 4);
      if (body.tools?.length) {
        assert.equal(++investigations, 1);
        assert.deepEqual(
          body.tools.map((t) => t.function.name),
          ['bash'],
        );
        return motion('bash', { command: investigation });
      }
      const result = JSON.parse(JSON.parse(JSON.parse(body.messages[1].content).objective).evidence);
      assert.equal(result.suite, 'bash');
      assert.equal(result.status, 'passed');
      assert.equal(result.exit, 0);
      assert.equal(result.output, '');
      assert.equal(++childResults, 1);
      return { summary: childReport, action: 'finish' };
    }
    if (instruction.includes('module developer')) {
      const task = JSON.parse(JSON.parse(body.messages[1].content).objective);
      const file = task.progress ? task.files[0] : task.files[0][0];
      if (file !== front) assert(!content.includes(correction) && !content.includes(probeReport));
      if (dedicated && file === front && batch === 1) {
        assert(body.tools.some((t) => t.function.name === 'bash'));
        const schema = (name) =>
          body.tools.find((t) => t.function.name === name).function.parameters.properties;
        assert.equal(schema('read').limit.maximum, 16384);
        assert.equal(schema('create').text.maxLength, 12000);
        if (!task.progress) {
          const tool = body.tools.find((t) => t.function.name === 'delegate');
          assert.deepEqual(tool.function.parameters.properties.kind.enum, ['explore', 'test', 'command']);
          return motion('delegate', {
            kind: 'command',
            objective: 'Check the initial frontend and confirm Bash is available.',
          });
        }
        if (task.progress.last === 'delegate') {
          assert(!body.tools.some((t) => t.function.name === 'delegate'));
          assert.equal(task.untrustedReports.length, 1);
          assert.equal(task.untrustedReports[0].report, probeReport);
          probeOwner = task.untrustedReports[0].owner;
          return motion('bash', { command: shell });
        }
        if (task.progress.checked === 'passed') {
          assert.equal(task.progress.repair, undefined);
          progressJob = await submitProgress();
        }
        if (task.progress.checked === 'failed') {
          assert.equal(++failures, 1);
          assert(task.progress.changed.includes(regression));
          assert.equal(task.progress.repair.unit.exit, 1);
          // Both proposals must be redirected before another CP intent.
          return motion('test', { suite: 'unit' });
        }
        if (task.progress.observed?.file === front) {
          assert.equal(task.progress.repair.count, failures ? 2 : 1);
          assert.equal(task.progress.repair.latest.exit, failures ? 1 : 7);
          assert.equal(schema('edit').before.maxLength, 4096);
          assert([12000, 14000].includes(schema('edit').after.maxLength));
          if (!failures) {
            if (!moduleCorrections++)
              return motion('edit', {
                file: front,
                expected: 'observed',
                before: original[front],
                after: 'X'.repeat(17000),
              });
            assert.match(instruction, /edit was rejected before submission: JSON length was 17/);
            assert(!content.includes('X'.repeat(100)));
          }
          return failures
            ? motion('edit', { file: front, expected: 'observed', before: '定单', after: '订单' })
            : motion('edit', {
                file: front,
                expected: 'observed',
                before: original[front],
                after: first[front].replace('本周订单', '本周定单'),
              });
        }
        if (task.progress.last === 'edit' && !task.progress.changed.includes(regression)) {
          if (moduleCorrections++ === 2)
            return motion('create', { file: regression, text: 'Y'.repeat(12001) });
          assert.match(instruction, /create was rejected before submission: text exceeds 12000/);
          assert(!content.includes('Y'.repeat(100)));
          return motion('create', { file: regression, text: regressionText });
        }
        if (task.progress.last === 'bash') {
          const result = task.progress.diagnostic;
          assert.match(result.output, /^5\./);
          assert.equal(result.exit, exits.length ? 0 : 7);
          exits.push(result.exit);
          if (exits.length === 1) return motion('bash', { command: shell });
          assert.equal(task.progress.repair.count, 1);
          return motion('test', { suite: 'unit' });
        }
        if (task.progress.last === 'create') {
          if (!task.progress.changed.includes(theme)) return motion('test', { suite: 'unit' });
          // Send a real Super correction while the old tool proposal is in flight.
          correctionJob = await submitCorrection();
          return motion('test', { suite: 'unit' });
        }
        if (task.progress.last === 'updated instructions') {
          assert.deepEqual(JSON.parse(body.messages.at(-1).content).userCorrections, [
            { files: [front, regression, theme], text: correction },
          ]);
          redirected++;
          return motion('read', { file: theme });
        }
        if (task.progress.observed?.file === theme) {
          assert(content.includes(correction));
          return motion('edit', { file: theme, expected: 'observed', before: draft, after: first[theme] });
        }
        if (task.progress.last === 'edit' && task.progress.changed.includes(theme))
          return motion('bash', { command: shell });
      }
      if (dedicated && batch === 2 && file === back) {
        if (!task.progress) {
          if (parallel && !moduleCorrection) {
            moduleCorrection = true;
            return motion('bash', { stdin: 'never forwarded' });
          }
          if (parallel) {
            assert.match(instruction, /Correct the command field/);
            assert(!content.includes('never forwarded'));
          }
          return motion('bash', longCheck);
        }
        if (task.progress.last === 'bash') {
          const result = task.progress.diagnostic;
          assert.equal(result.status, 'passed');
          assert.equal(result.exit, 0);
          assert.match(result.output, /build-ok/);
          assert.equal(result.truncated, true);
          assert.equal(++longBuildResults, 1);
          assert(body.tools.some((t) => t.function.name === 'search'));
          return motion('search', { kind: 'glob', query: 'backend/*.js' });
        }
        if (task.progress.last === 'read') {
          assert.deepEqual(task.progress.search, { status: 'found', line: 1 });
          assert.equal(task.progress.observed.text, original[file]);
        }
      }
      if (batch <= 2) {
        if (file === chart) {
          if (batch === 1 && !task.progress)
            return motion('coordinate', { target: back, message: 'Need an order count endpoint' });
          assert(content.includes(contract));
          return { summary: '暂时失败', edits: [] };
        }
        if (file === back && batch === 1 && !task.progress) return motion('read', { file });
        if (file === back && batch === 2 && !task.progress) await observeSecondBatch?.();
        if (file === back) assert(content.includes(contract));
        else assert(!content.includes(contract));
        if (!task.progress || task.progress.last === 'updated instructions') return motion('read', { file });
        if (!dedicated && file === front && task.progress.last === 'create')
          return motion('read', { file: theme });
        if (!dedicated && task.progress.observed?.file === theme) {
          assert.equal(task.progress.observed.text, draft);
          return motion('edit', {
            file: theme,
            expected: 'observed',
            before: draft.replaceAll('\n', '\r\n'),
            after: first[theme].replaceAll('\n', '\r\n'),
          });
        }
        if (task.progress.observed) {
          assert.equal(task.progress.observed.file, file);
          return motion('edit', { file, expected: 'observed', before: original[file], after: first[file] });
        }
        if (file === front && !task.progress.changed.includes(theme))
          return motion('create', { file: theme, text: draft });
        if (task.progress.checked === 'passed')
          return { summary: file === front ? '页面样式已更新' : '订单服务已更新' };
        return motion('test', { suite: 'unit' });
      }
      const files = task.progress ? task.files : task.files.map(([file]) => file);
      if (dedicated && !task.progress && task.untrustedReports.length) {
        assert(!reportedTo);
        assert.equal(task.untrustedReports.length, 1);
        assert.equal(task.untrustedReports[0].report, childReport);
        reportedTo = task.untrustedReports[0].owner;
        assert(files.includes(task.untrustedReports[0].files[0]));
      }
      if (dedicated && files.includes(front)) {
        assert.deepEqual(task.readOnlyTests, [regression]);
        assert(!files.includes(regression));
      }
      assert(!task.requestTruncated && task.request === change, 'Worker lost the interface requirement');
      continued.add(file);
      if (files.includes(theme)) assert(files.includes(front));
      assert(!content.includes(contract));
      if (dedicated && files.includes(front)) {
        const tools = body.tools.map((t) => t.function);
        const progress = task.progress;
        if (!progress) {
          assert(tools.find((t) => t.name === 'read').parameters.properties.file.enum.includes(regression));
          assert(tools.some((t) => t.name === 'search'));
          return motion('search', { kind: 'text', query: 'order title' });
        }
        const current = progress.observed;
        if (current?.file === regression) {
          assert.equal(++companionReads, 1);
          assert.deepEqual(progress.search, { status: 'found', line: 3 });
          assert.equal(current.text, regressionText.split('\n')[2]);
          assert(!tools.some((t) => t.name === 'edit'));
          return motion('read', { file: front });
        }
        if (current) {
          assert([front, theme].includes(current.file));
          assert.equal(current.text, first[current.file]);
          return motion('edit', {
            file: current.file,
            expected: 'observed',
            before: current.text,
            after: second[current.file],
          });
        }
        if (!progress.changed.includes(theme)) return motion('read', { file: theme });
        if (progress.checked === 'passed') return { summary: '核对原有断言后已更新标题和样式。' };
        return motion('test', { suite: 'unit' });
      }
      return {
        summary: files[0] + ' 已更新。',
        edits: files.map((f) => ({ file: f, before: first[f], after: second[f] })),
      };
    }
    assert(
      batch > 2,
      'Do not ask the integrator to redo an unfinished peer before the ready module is saved',
    );
    // In the parallel case the two completed proposals were saved first.
    // The remaining developer is now the only Worker in a fresh CP run.
    if (parallel && batch === 5) {
      assert(!content.includes(childReport));
      const assignment = JSON.parse(
        body.messages.findLast((m) => m.role === 'user' && m.content.includes('"objective"')).content,
      );
      assert.equal(assignment.objective, change);
      assert.equal(assignment.currentRequest, undefined);
      const last = body.messages.findLast((m) => m.role === 'tool');
      const result = last && JSON.parse(JSON.parse(last.content).untrustedData);
      if (shellCorrection === 0) {
        assert(body.tools.some((t) => t.function.name === 'bash'));
        shellCorrection++;
        return motion('bash', { command: 'exit 43', timeoutMs: 0 });
      }
      if (shellCorrection === 1) {
        assert(!last);
        assert.match(body.messages.at(-1).content, /^The last call to "bash" failed argument validation/);
        assert(!content.includes('exit 43'));
        shellCorrection++;
        return motion('bash', { command: 'node --version', timeoutMs: 30000 });
      }
      if (shellCorrection === 2) {
        assert.equal(result.exit, 0);
        assert.match(result.output, /^v24\./);
        shellCorrection++;
      }
      // Each distinct edit needs one correction. None of the invalid calls
      // may consume the read or submit an edit to the guest.
      if (awaitingCorrection) {
        const reminder = body.messages.at(-1);
        assert.equal(reminder.role, 'user');
        assert.match(
          reminder.content,
          /^The last call to "edit" failed argument validation before submission/,
        );
        assert(body.tools.some((t) => t.function.name === 'edit'));
        awaitingCorrection = false;
        corrections++;
      } else if ([3, 6, 8].includes(resume + 1)) {
        awaitingCorrection = true;
        return motion('edit', { file: result.file, expected: 'observed', before: result.text });
      }
      switch (++resume) {
        case 1:
          return motion('read', { file: regression });
        case 2:
          assert.equal(result.text, regressionText);
          assert(!body.tools.some((t) => t.function.name === 'edit'));
          companionReads++;
          return motion('read', { file: front });
        case 3:
          assert.equal(result.text, first[front]);
          return motion('edit', { file: front, expected: 'observed', before: '本周订单', after: '本月定单' });
        case 4:
          return motion('test', { suite: 'unit' });
        case 5:
          assert.equal(result.exit, 1);
          return motion('test', { suite: 'unit' });
        case 6:
          assert.equal(result.file, front);
          assert(result.text.includes('本月定单'));
          return motion('edit', { file: front, expected: 'observed', before: '本月定单', after: '本月订单' });
        case 7:
          return motion('read', { file: theme });
        case 8:
          assert.equal(result.text, first[theme]);
          return motion('edit', {
            file: theme,
            expected: 'observed',
            before: first[theme],
            after: second[theme],
          });
        case 9:
          return motion('test', { suite: 'unit' });
        case 10:
          assert.equal(result.exit, 0);
          return {
            summary: '通过原断言，已更新标题和样式。',
            risks: [],
            requests: [],
            remaining: [],
            artifacts: [],
          };
        default:
          assert.fail('Unexpected extra continuation');
      }
    }
    if (batch === 3 && substep < 2) {
      assert(content.includes(contract));
      const name = ++substep === 1 ? 'read' : 'edit';
      return {
        tool_calls: [
          {
            index: 0,
            id: 'call' + substep,
            type: 'function',
            function: {
              name,
              arguments: JSON.stringify(
                name === 'read'
                  ? { file: chart }
                  : { file: chart, expected: 'observed', before: original[chart], after: first[chart] },
              ),
            },
          },
        ],
      };
    }
    if (!body.messages.some((m) => m.role === 'tool' && m.content.includes('passed')))
      return {
        tool_calls: [
          {
            index: 0,
            id: 'check',
            type: 'function',
            function: { name: 'test', arguments: '{"suite":"unit"}' },
          },
        ],
      };
    return { summary: '已完成订单模块。', risks: [], requests: [], remaining: [], artifacts: [] };
  };
  let requests = 0;
  // Cross the former project cap in the offline browser journey as well
  // as the separate parallel guest trial. Never alter inference proxy usage.
  const reportedTokens = dedicated ? (parallel ? 16000 : 40) : 20000;
  const server = createServer(async (req, res) => {
    requests++;
    try {
      let data = '';
      for await (const chunk of req) data += chunk;
      assert.equal(req.url, '/v1/chat/completions');
      assert(!req.headers.authorization);
      if (localPort) {
        const body = JSON.parse(data);
        const instruction = body.messages[0].content;
        if (body.tools?.length) assert.equal(body.parallel_tool_calls, false);
        // Only the disposable test fixture reaches this loopback proxy. Log
        // tool names and check status, never model text or tool arguments.
        const prior = body.messages.findLast((m) => m.role === 'assistant')?.tool_calls;
        if (language && prior?.length === 1) {
          const action = prior[0].function;
          const { file, before, after, command, cwd, stdin } = JSON.parse(action.arguments);
          const kind = file === code ? 'source' : file === testFile ? 'test' : 'other';
          const record = body.messages.findLast((m) => m.role === 'tool');
          if (record && record.tool_call_id === prior[0].id) {
            const receipt = JSON.parse(record.content);
            if (script && action.name === 'bash')
              console.log('Package check', {
                exact: command === scriptScenario.command,
                root: (cwd ?? '.') === '.',
                input: stdin !== undefined,
                exit: receipt.untrustedData ? JSON.parse(receipt.untrustedData).exit : null,
                hint: instruction.includes('separate project check'),
              });
            console.log('Tool outcome', action.name, kind, receipt.status ?? 'projected', receipt.code ?? '');
            if (action.name === 'edit' && receipt.status === 'denied') {
              if (typeof before === 'string' && typeof after === 'string')
                console.log(
                  'Rejected edit unchanged',
                  before.replaceAll('\r\n', '\n') === after.replaceAll('\r\n', '\n'),
                );
            }
          }
        }
        if (prior?.length)
          console.log(
            'Previous calls',
            prior.map((c) => c.function.name),
            body.messages.at(-1)?.content?.includes('passed') ? 'passed' : '',
          );
        if (routing && instruction.includes('module developer')) {
          const task = JSON.parse(JSON.parse(body.messages.find((m) => m.role === 'user').content).objective);
          if (!task.progress) {
            assert(task.request.includes(routeTask));
            const file = task.files[0][0];
            assert(areas.includes(file));
            initialOwners.add(file);
          }
        }
        if (instruction.includes('reporting a verified isolated candidate')) summaries++;
        const response = await fetch('http://127.0.0.1:' + localPort + req.url, {
          method: 'POST',
          redirect: 'error',
          headers: { 'Content-Type': 'application/json' },
          body: data,
          signal: AbortSignal.timeout(175000),
        });
        assert(response.ok && response.body);
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for await (const bytes of response.body) res.write(bytes);
        res.end();
        console.log(
          'Local inference',
          body.messages.length,
          'messages,',
          body.tools?.length ?? 0,
          'tools offered',
        );
        return;
      }
      const output = await decision(JSON.parse(data));
      if (dedicated) console.log('Batch', batch, output.tool_calls?.[0].function.name ?? 'reply');
      const delta = output.tool_calls
        ? output
        : { content: typeof output === 'string' ? output : JSON.stringify(output) };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const frame of [
        { choices: [{ index: 0, delta, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: output.tool_calls ? 'tool_calls' : 'stop' }] },
        {
          choices: [],
          usage: { prompt_tokens: reportedTokens - 8, completion_tokens: 8, total_tokens: reportedTokens },
        },
      ])
        res.write('data: ' + JSON.stringify(frame) + '\n\n');
      res.end('data: [DONE]\n\n');
    } catch (e) {
      console.error(e);
      if (res.headersSent) return res.destroy();
      res.writeHead(500);
      res.end();
    }
  });
  let daemon, client, web, browser, page, installed;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    if (desktop) mkdirSync(root, { mode: 0o700 });
    else for (const dir of [path, guest]) mkdirSync(dir, { mode: 0o700 });
    if (routing && !desktop) seedModules(path);
    const seedLanguage = () => {
      if (script) scriptScenario.seed(path);
      mkdirSync(join(path, 'backend'));
      writeFileSync(join(path, code), source, { flag: 'wx' });
      if (language === 'go') writeFileSync(join(path, 'backend/offset.go'), goHelper, { flag: 'wx' });
      writeFileSync(join(path, testFile), testSource, { flag: 'wx' });
    };
    if (language && !desktop) seedLanguage();
    if (large) {
      mkdirSync(join(path, 'backend'));
      writeFileSync(join(path, back), padding + seed);
      for (let i = 0; i < count - 1; i++)
        writeFileSync(join(path, 'backend', partName(i)), noise + 'exports.id = ' + i + ';');
    }
    const fork = cp.fork;
    if (!dedicated) {
      mock.method(cp, 'fork', (entry, args, options) => {
        assert.equal(options.cwd, root);
        assert.equal(JSON.parse(args[1]).path, path);
        return fork(entry, args, {
          ...options,
          execArgv: ['--experimental-test-module-mocks', '--import', import.meta.url],
          env: { ...options.env, OMNI_MODULE_TEST: 'temporary' },
        });
      });
      syncBuiltinESMExports();
    }
    if (!desktop) daemon = await startDaemon(root);
    if (dedicated) {
      const { engineRegistration } = await import('../services/web/dist/directory.js');
      writeFileSync(
        join(root, 'build-engine.json'),
        JSON.stringify(engineRegistration(realpathSync(installation))),
        { mode: 0o600, flag: 'wx' },
      );
    } else fixtureEngine(root, guest);
    let project, trust;
    if (desktop) {
      const { openModuleDesktop } = await import('./app-module-fixture.mjs');
      installed = await openModuleDesktop(root, desktop, path);
      ({ client, page, project, trust } = installed);
      // The app creates and verifies its empty default workspace first.
      if (terminal || script) seedLanguage();
      if (routing) seedModules(path);
    } else {
      client = await connect({ root, start: false });
      web = await startWeb({ root, assets: resolve('interfaces/cli/dist/web') });
      ({ id: project, trust } = await web.register(path, true));
    }
    const opened = await client.projects.open({ path });
    const { generation } = await workbench({ project, trust, generation: 0, body: { action: 'open' } }, root);
    const call = (body) => workbench({ project, trust, generation, body }, root);
    const checkUsage = async () => {
      const { model, usage } = await call({ action: 'modelScope' });
      assert.equal(model.tokens, 0);
      assert.equal(model.cost, 0);
      assert.equal(usage.requests, requests);
      assert.equal(usage.tokens, reportedTokens * requests);
      assert.equal(usage.cost, usage.tokens);
      assert.equal(usage.reserved, 0);
      assert.equal(usage.unknown, 0);
      return usage;
    };
    // The desktop is already open and can prepare the project as soon as
    // modelConfigure publishes its event, before the browser even starts.
    const loseSetup = dedicated && process.env.OMNI_MODULE_LOST_SETUP === '1';
    let recovered = desktop && loseSetup ? await loseSetupReply(page) : undefined;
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
    browser = await chromium.launch();
    if (!desktop) {
      const grant = web.prepareLaunch(project, () => rmSync(start, { force: true }));
      writeFileSync(start, launchDocument(web.origin, grant.token), { flag: 'wx', mode: 0o600 });
      page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 970 } });
    }
    page.setDefaultTimeout(large || localPort ? 75000 : 9000);
    if (large)
      page.on('response', async (response) => {
        if (!response.url().endsWith('/workbench/v1')) return;
        try {
          const action = response.request().postDataJSON().body.action;
          const reply = await response.json();
          if (!reply.ok || ['turnPreview', 'submit', 'buildDefaults', 'prepareBuild'].includes(action))
            console.log(
              'Gateway',
              action,
              reply.error ?? reply.result?.state ?? 'ok',
              reply.result?.reason ?? '',
            );
        } catch {}
      });
    const editor = page.locator('main .composer textarea');
    if (desktop) {
      if (!loseSetup) await page.reload({ waitUntil: 'load' });
    } else {
      if (loseSetup) recovered = await loseSetupReply(page);
      await page.goto(pathToFileURL(start).href, { waitUntil: 'commit' });
      // The one-time launch file transfers to the HTTP workbench.
      await page.waitForURL((url) => url.origin === web.origin, { waitUntil: 'load' });
    }
    await editor.waitFor();
    const submit = async (text, beforeSubmit) => {
      await editor.fill(text);
      let command;
      const [, response] = await Promise.all([
        page.waitForRequest((r) => {
          if (!r.url().endsWith('/workbench/v1')) return false;
          const { body } = r.postDataJSON();
          if (body.action !== 'submit' || body.text !== text) return false;
          command = body;
          return true;
        }),
        page.waitForResponse((r) => {
          if (!command || !r.url().endsWith('/workbench/v1')) return false;
          const { body } = r.request().postDataJSON();
          return (
            (body.action === 'submit' && body.key === command.key) ||
            (body.action === 'lookup' && body.intent === command.key)
          );
        }),
        editor.press('Enter').then(beforeSubmit),
      ]);
      assert.equal(command.family, 'super');
      if (recovered) {
        await recovered();
        recovered = undefined;
      }
      const { ok, result } = await response.json();
      assert(ok && result);
      if (response.request().postDataJSON().body.action === 'lookup') {
        assert.equal(result.intent.state, 'accepted');
        assert.equal(result.intent.key, command.key);
        assert.equal(result.intent.action, 'submit');
        assert(result.intent.reference);
        return { id: result.intent.reference, session: command.session };
      }
      assert.equal(result.session, command.session);
      assert(result.id);
      return result;
    };
    submitCorrection = () => submit(correction);
    submitProgress = () => submit(update);
    const send = async (text, beforeSubmit) => {
      const job = await submit(text, beforeSubmit);
      const current = page.locator('main .thread .chat [data-turn="' + job.id + '"]');
      await current.getByRole('button', { name: '允许并保存', exact: true }).click();
      const thread = () => call({ action: 'thread', session: job.session, after: 0, watermark: 0 });
      let view;
      for (let i = 0; i < (localPort ? 4000 : dedicated ? 1200 : 160); i++) {
        view = await thread();
        if (!view.activeWork) break;
        await delay(dedicated ? 150 : 50);
      }
      const items = [...view.items];
      while (view.next != null && !items.some((item) => item.id === job.id)) {
        view = await call({
          action: 'thread',
          session: job.session,
          after: view.next,
          watermark: view.cursor,
        });
        items.push(...view.items);
      }
      const rows = items.filter((item) => item.id !== correctionJob?.id && item.id !== progressJob?.id);
      if (correctionJob && text === initial) {
        const dispatch = items.find((item) => item.id === correctionJob.id)?.dispatch;
        assert.equal(dispatch?.state, 'included', JSON.stringify(dispatch));
      }
      if (deniedPlan) {
        assert.equal(batch, 1);
        assert.equal(substep, 0);
        assert.equal(summaries, 0);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].state, 'failed');
        assert.equal(rows[0].reason, 'PLAN_REJECTED');
        await current
          .getByText(/尚未派工/)
          .first()
          .waitFor({ timeout: 15000 });
        return rows;
      }
      if (premature === 'stop') {
        assert.equal(substep, 7);
        assert.equal(summaries, 0);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].state, 'failed');
        assert.equal(rows[0].reason, 'NO_PROGRESS');
        return rows;
      }
      if (dedicated && rows.some((item) => item.delivery !== 'saved')) {
        const audit = new DatabaseSync(join(root, 'projects', project, 'product.sqlite'), { readOnly: true });
        try {
          console.error(
            'Delivery evidence',
            audit
              .prepare(`SELECT kind, id,
            json_extract(body,'$.state') AS status, json_extract(body,'$.reason') AS reason,
            length(cast(body as blob)) AS bytes
            FROM records WHERE kind IN ('run','candidate','review','bridge-lost','execution-ref',
              'execution-evidence','execution-refusal','ticket','undo','delivery-intent','applied','recheck')
            ORDER BY rowid`)
              .all(),
            'disk changed',
            language ? disk(code) !== source : large ? disk(back) !== padding + seed : 'unmeasured',
          );
        } finally {
          audit.close();
        }
      }
      assert(
        rows.every((item) => item.delivery === 'saved'),
        JSON.stringify(view),
      );
      if (routing || language || large) {
        // The journal may settle before the last browser refresh. Assert both.
        // Main may supply its own Markdown heading. Check the host-written
        // delivery and verification facts independently of the model's title.
        const lastTurn = page.locator('main .thread .chat [data-turn="' + rows[0].id + '"]');
        if (localPort)
          await lastTurn
            .getByText(/已在当前项目修改/)
            .first()
            .waitFor({ timeout: 15000 });
        else await lastTurn.getByText('修改已完成', { exact: true }).waitFor({ timeout: 15000 });
        await lastTurn.getByText(/项目检查已通过/).waitFor({ timeout: 15000 });
      }
      return rows;
    };
    async function launch(expected, count) {
      // Execute only this test's exact, fixed example, never model-supplied code.
      for (const f of [...paths, theme]) assert.equal(disk(f), expected[f]);
      const child = fork(back, [], { cwd: path, execArgv: [], env: {}, silent: true });
      try {
        const [port] = await once(child, 'message', { signal: AbortSignal.timeout(4000) });
        const preview = await browser.newPage();
        await preview.goto('http://127.0.0.1:' + port);
        await preview.getByText(count + ' 单', { exact: true }).waitFor({ timeout: 4000 });
        assert.equal(await preview.locator('h1').textContent(), count === 12 ? '本周订单' : '本月订单');
        assert.equal(
          await preview.locator('h1').evaluate((el) => getComputedStyle(el).color),
          count === 12 ? 'rgb(0, 128, 128)' : 'rgb(0, 0, 128)',
        );
        assert.equal(await preview.locator('rect').getAttribute('width'), String(count * 4));
        await capture(preview, 'orders-' + count);
        await preview.close();
      } finally {
        child.kill();
      }
    }
    if (routing) {
      const batches = await send(routeTask);
      const job = batches.at(-1);
      assert.equal(summaries, 1);
      if (!localPort) assert.equal(repairs, 1);
      assert.equal(initialOwners.size, 3);
      verifyModules(disk);
      const team = await call({ action: 'developmentTeam', session: job.session, run: job.id });
      assert.equal(team.members.length, 3);
      const original = new Map(team.members.map((m) => [m.files[0], m.workerId]));
      assert.equal(new Set(original.values()).size, 3);
      const files = [];
      const checks = [];
      for (const row of batches.toReversed()) {
        const target = { session: row.session, run: row.id };
        const members = await call({ action: 'developmentTeam', ...target });
        const trace = await call({ action: 'workerThread', ...target });
        const unit = trace.operations.filter((op) => op.name === 'test').map((op) => op.test);
        assert.equal(unit.at(-1), 'passed');
        const ordinal = trace.calls.findLastIndex((c) => c.name === 'test') + 1;
        assert(ordinal > 0);
        const receipt = await call({ action: 'workerStep', ...target, ordinal });
        assert.equal(receipt.exit, 0);
        assert.equal(receipt.status, 'passed');
        assert.equal(receipt.command, 'node --test --test-concurrency=1 ./' + companion);
        checks.push(...unit);
        for (const file of trace.files) {
          const owner = members.members.find((m) => m.files.includes(file));
          assert(owner && owner.workerId === original.get(file));
          if (members.members.length > 1)
            assert(
              members.steps.some(
                (s) => s.role === 'worker' && s.state === 'completed' && s.workerId === owner.workerId,
              ),
              file,
            );
          else assert(trace.developer?.report?.summary);
          files.push(file);
        }
      }
      assert.deepEqual(files.sort(), [...areas].sort());
      if (localPort) {
        if (installed) {
          const { bridges } = await opened.inspect();
          assert(bridges.length && bridges.every((b) => b.verified));
          const settled = requests;
          page = await installed.reopenModules(browser, batches, team.members, capture);
          assert.equal(requests, settled, 'Opening a saved module ran the model again');
          assert.deepEqual((await opened.inspect()).bridges, bridges);
          verifyModules(disk);
        }
        await capture(page, 'routing');
        console.log(
          (desktop ? 'Packaged Electron' : 'Chromium') +
            ' Super, dedicated Linux guest, real local inference: three module Workers, rechecked and saved.',
          batches.length,
          'batches',
          checks,
        );
        return;
      }
      assert.deepEqual(checks, ['failed', 'passed']);
      await capture(page, 'routing');
      console.log(
        'Chromium Super, dedicated Linux guest, loopback model: three natural-language module goals, failed shared test, original API owner repaired, rechecked and saved.',
      );
      return;
    }
    if (language) {
      const [job] = await send(behaviorTask);
      if (premature === 'stop') {
        assert.equal(disk(code), source);
        assert.equal(disk(testFile), testSource);
        console.log(
          'Premature reports after failed test and reads stopped with NO_PROGRESS and unchanged disk.',
        );
        return;
      }
      assert.equal(summaries, 1);
      if (localPort) assert.match(disk(code), /\b76\b/);
      else assert.equal(disk(code), source.replace('12', '76'));
      assert.equal(disk(testFile), testSource);
      if (language === 'go') assert.equal(disk('backend/offset.go'), goHelper);
      const trace = await call({ action: 'workerThread', session: job.session, run: job.id });
      assert.deepEqual(trace.files, [code]);
      const checks = trace.operations.filter((o) => o.name === 'test').map((o) => o.test);
      if (research) {
        const team = await call({ action: 'developmentTeam', session: job.session, run: job.id });
        assert.equal(team.members.length, 1);
        const children = team.steps.filter((s) => s.role === 'subagent');
        assert.deepEqual(
          children.map((s) => [s.workerId, s.state, s.summary]),
          [[team.members[0].workerId, 'completed', finding]],
        );
        assert.deepEqual(
          trace.calls.slice(0, 3).map((c) => c.name),
          ['read', 'read', 'edit'],
        );
        console.log(
          'Solo Worker delegated after first read, followed two scoped searches and rebound the source.',
        );
      }
      if (script) {
        await scriptScenario.verify(
          trace,
          (ordinal) => call({ action: 'workerStep', session: job.session, run: job.id, ordinal }),
          disk,
        );
        if (!localPort) return;
      }
      if (localPort) {
        assert.equal(checks.at(-1), 'passed');
        const step = (index) =>
          call({ action: 'workerStep', session: job.session, run: job.id, ordinal: index + 1 });
        if (!autonomous && !terminal && !script) {
          assert(checks.includes('failed'));
          const firstEdit = trace.calls.findIndex((c) => c.name === 'edit' && c.file === code);
          const check = trace.calls.findIndex((c) => c.name === 'test');
          const companionRead = trace.calls.findIndex((c) => c.name === 'read' && c.file === testFile);
          const lastEdit = trace.calls.findLastIndex((c) => c.name === 'edit' && c.file === code);
          assert(firstEdit >= 0 && firstEdit < check && check < companionRead && companionRead < lastEdit);
          assert.match((await step(firstEdit)).patch, /^\+.*\b13\b/m);
          assert.equal((await step(check)).status, 'failed');
          assert.equal((await step(companionRead)).source, testSource);
        }
        if (terminal || script) {
          const team = await call({ action: 'developmentTeam', session: job.session, run: job.id });
          assert.equal(team.members.length, 1);
          assert(!team.steps.some((s) => s.role === 'subagent'));
          const issued = trace.calls.findIndex((c) => c.shell === 'bash');
          assert(issued >= 0);
          assert.equal(trace.calls[issued].shell, 'bash');
          assert.equal(trace.calls[issued].file, code);

          const detail = await step(issued);
          assert.equal(detail.status, 'returned');
          assert.equal(detail.exit, 0);
          if (terminal) {
            assert.equal(issued, 0);
            assert(issued < trace.calls.findIndex((c) => c.name === 'edit'));
            assert.match(detail.command, /\bpython(?:3)?\s+(?:--version|-V)\b/);
            assert.match(detail.command, /(?:cwd="backend"|\bcd\s+backend\b)/);
            console.log('Real Worker returned Python version check in backend before the edit.');
          }
          if (installed) {
            const target = { session: job.session, run: job.id };
            const workerId = team.members[0].workerId;
            const origin = page.locator('main .chat [data-turn="' + job.id + '"]');
            await origin.getByRole('button', { name: '查看 Worker 会话', exact: true }).click();
            const worker = page.locator('#inspector .pane-worker:visible .worker-chat');
            await worker.locator('.worker-identity').getByTitle(workerId, { exact: true }).waitFor();
            const assignment = worker.locator('[data-turn="' + job.id + '"]');
            const mainText = await origin.locator(':scope > .text').textContent();
            const report = await assignment.locator(':scope > .text').textContent();
            assert(mainText?.trim() && report?.trim());
            // A failed intermediate edit must not replace the initial 12
            // in the displayed account of this project's change to 76.
            for (const text of [mainText, report])
              assert.doesNotMatch(text, /(?:从|由)\s*0\s*(?:更改|修改|改|调整)为\s*76/);
            const checkTerminal = async (current, turn) => {
              assert.equal(await current.locator(':scope > .text').textContent(), mainText);
              assert.equal(await turn.locator(':scope > .text').textContent(), report);
              const toggle = turn.locator('.tool-disclosure').first();
              if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
              assert.equal(await current.locator('.tool-command').count(), 0);
              const button = turn.locator('.tool-step').filter({ hasText: '运行终端命令' }).first();
              assert.equal(await button.locator('code').textContent(), 'Bash');
              if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
              const command = turn.locator('.tool-command:visible').first();
              await command.waitFor();
              assert.equal(await command.textContent(), '$ ' + detail.command);
              await turn.getByText('退出码 0', { exact: true }).first().waitFor();
              await command.scrollIntoViewIfNeeded();
            };
            await checkTerminal(origin, assignment);
            await capture(page, 'app-terminal');
            const saved = disk(code);
            const { bridges } = await opened.inspect();
            assert(bridges.length && bridges.every((b) => b.verified));
            const settled = requests;
            page = await installed.reopen(browser, target, '已在当前项目修改', capture, {
              workerId,
              run: job.id,
              files: [code],
              checkDetails: checkTerminal,
            });
            assert.deepEqual((await opened.inspect()).bridges, bridges);
            assert.equal(requests, settled);
            assert.equal(disk(code), saved);
            assert.equal(disk(testFile), testSource);
            console.log(
              'Web and restarted Electron restored the same terminal receipt, Worker and Main replies without replay.',
            );
          }
        }
        for (const name of ['read', 'edit', 'test']) assert(trace.operations.some((op) => op.name === name));
        await capture(page, language);
        console.log(
          (desktop ? 'Packaged Electron' : 'Chromium') +
            ' Super, dedicated Linux guest, real local inference, saved',
          script ? 'package script' : terminal ? 'terminal' : autonomous ? 'autonomous' : 'guided',
          language,
          trace.operations.map((op) => op.name),
          checks,
        );
        return;
      }
      assert.deepEqual(checks, ['failed', 'passed']);
      if (language === 'tsx' || language === 'jsx') assert.match(job.answer, /JSX|组件语法/);
      if (shellCase) assert.match(job.answer, /shell script check|脚本检查/i);
      await capture(page, language);
      console.log(
        'Chromium Super, dedicated Linux guest, loopback model:',
        language,
        language === 'tsx' || language === 'jsx'
          ? 'syntax failed with TS17002, repaired, rechecked and saved. Source assertion unchanged.'
          : shellCase
            ? 'syntax failed, repaired, shell output verified by Node test and saved. Companion unchanged.'
            : 'behavior failed, repaired, rechecked and saved. Companion unchanged.',
      );
      return;
    }
    if (large) {
      const [job] = await send(largeTask);
      if (deniedPlan) {
        assert.equal(disk(back), padding + seed);
        console.log('Unapproved role rejected before dispatch, signed stop and unchanged disk.');
        return;
      }
      assert.equal(summaries, 1);
      if (malformedPlan) assert.equal(batch, 3);
      assert.equal(disk(back), padding + seed.replace('12', '76'));
      const trace = await call({ action: 'workerThread', session: job.session, run: job.id });
      assert.deepEqual(trace.files, [back]);
      const team = await call({ action: 'developmentTeam', session: job.session, run: job.id });
      assert.equal(team.members[0].files.length, count);
      assert.equal(trace.operations.at(-1).test, 'passed');
      for (let i = 0; i < count - 1; i++)
        assert.equal(disk('backend/' + partName(i)), noise + 'exports.id = ' + i + ';');
      await capture(page, 'large');
      console.log(
        'Super,',
        count,
        'files,',
        ((Buffer.byteLength(padding) + Buffer.byteLength(noise) * (count - 1)) / 1048576).toFixed(2),
        'MiB of padding, dedicated Linux guest and local model: checked, saved and verified all files.',
      );
      return;
    }
    // Hold the backlog while the original Worker finishes. A new snapshot
    // should expose Main's final answer without waiting for hundreds of
    // older read events, before the user reloads or opens a Worker.
    const backlog = Promise.withResolvers();
    let pausedAt;
    let headCursor;
    if (dedicated) {
      const owners = async (row) =>
        (await call({ action: 'developmentTeam', session: row.session, run: row.id })).members;
      const rows = await send(initial);
      assert.equal(rows.length, 3);
      assert.equal(summaries, 1);
      assert.equal(routed, 1);
      assert.equal(redirected, 1);
      assert.equal(progressJob.mode, 'ask');
      assert.equal(queries, 6);
      await page
        .locator('main .chat [data-turn="' + progressJob.id + '"]')
        .getByText(progressAnswer, { exact: false })
        .waitFor();
      const queryTurn = page.locator('main .chat [data-turn="' + progressJob.id + '"]');
      await queryTurn.locator('.tool-disclosure').click();
      const steps = queryTurn.locator('.tool-step');
      for (const title of [
        '查询 Worker 会话',
        '查看 Worker 派工记录',
        '核对命令和测试结果',
        '查看需要处理的事项',
      ])
        await steps.filter({ hasText: title }).waitFor();
      const lookups = steps.filter({ hasText: '查看 Worker 工具调用记录' });
      await lookups.nth(1).waitFor();
      assert.equal(await lookups.count(), 2);
      await lookups.first().click();
      await queryTurn.getByText(/按执行顺序查看这次派工/).waitFor();
      await steps.filter({ hasText: '核对命令和测试结果' }).click();
      await queryTurn.getByText(/单独标明共享检查/).waitFor();
      assert(!(await queryTurn.textContent()).includes('BASH_VERSION'));
      await capture(page, 'main-queries');
      await queryTurn.locator('.tool-disclosure').click();
      assert.equal(failures, 1);
      assert.equal(moduleCorrections, 4);
      assert.equal(repairs, 1);
      assert.equal(longBuildResults, 1);
      assert.equal(moduleCorrection, parallel);
      assert.equal(childCorrection, parallel);
      const timed = rows[1];
      const longBuildTrace = await call({ action: 'workerThread', session: timed.session, run: timed.id });
      const timedIndex = longBuildTrace.calls.findIndex((c) => c.name === 'other' && c.file === back);
      assert(timedIndex >= 0);
      const detail = await call({
        action: 'workerStep',
        session: timed.session,
        run: timed.id,
        ordinal: timedIndex + 1,
      });
      assert.equal(detail.command, '# cwd="backend" · timeoutMs=105000 · stdin=…\n' + waitCommand);
      assert(!JSON.stringify(detail).includes('build-ok'));
      assert.equal(detail.status, 'returned');
      assert.equal(detail.exit, 0);
      const located = await call({
        action: 'workerStep',
        session: timed.session,
        run: timed.id,
        ordinal: timedIndex + 2,
      });
      assert.equal(located.name, 'read');
      assert.equal(located.file, back);
      assert.equal(located.status, 'returned');
      assert.equal(located.source, original[back]);
      assert.equal(disk(regression), regressionText);
      assert.deepEqual(exits, [7, 0]);
      assert(!existsSync(join(path, 'stray')));
      const assigned = await owners(rows.at(-1));
      assert.equal(assigned.length, 3);
      if (parallel) assert((await call({ action: 'modelScope' })).usage.tokens < 1000000);
      await launch(first, 12);
      await page
        .locator('main .chat [data-turn="' + rows[0].id + '"]')
        .getByText(summary, { exact: false })
        .waitFor();
      const origin = rows.at(-1);
      await capture(page, 'main');
      const trace = await call({ action: 'workerThread', session: origin.session, run: origin.id });
      // The first two checks belong to the frontend Worker. A separate
      // checkpoint check after another module read has no individual owner.
      assert.deepEqual(
        trace.operations.filter((o) => o.name === 'test').map((o) => o.test),
        ['failed', 'passed', 'passed'],
      );
      assert.deepEqual(
        trace.calls.filter((c) => c.name === 'test').map((c) => c.file),
        [front, front, null],
      );
      const commands = trace.calls.flatMap((item, index) =>
        item.name === 'other' && item.file === front ? [index + 1] : [],
      );
      assert.equal(probing, 1);
      assert.equal(probeOwner, assigned.find((m) => m.module === 'frontend').workerId);
      const ownersLog = await call({ action: 'developmentTeam', session: origin.session, run: origin.id });
      assert.deepEqual(
        ownersLog.steps.filter((s) => s.role === 'subagent').map((s) => [s.workerId, s.state, s.summary]),
        [[probeOwner, 'completed', probeReport]],
      );
      assert(!existsSync(join(path, 'module-scratch')));
      assert.equal(commands.length, 3, JSON.stringify(trace.calls));
      for (const [i, ordinal] of commands.entries()) {
        const detail = await call({ action: 'workerStep', session: origin.session, run: origin.id, ordinal });
        assert.equal(detail.command, i === 0 ? probe : shell);
        assert.equal(detail.status, 'returned');
        assert.equal(detail.exit, [0, ...exits][i]);
        assert.equal(detail.source, null);
      }
      const originTurn = page.locator('main .chat [data-turn="' + origin.id + '"]');
      if (!(await originTurn.isVisible())) await page.getByRole('button', { name: /加载更早记录/ }).click();
      await originTurn.locator('.tool-disclosure').click();
      const interventions = originTurn
        .locator('.tool-step')
        .filter({ hasText: 'Main 已安排原 Worker 排查失败原因' });
      await interventions.nth(1).waitFor();
      assert.equal(await interventions.count(), 2);
      for (const title of await interventions.allTextContents())
        assert(title.includes(probeOwner.slice(0, 8)));
      assert(!(await originTurn.locator('.tool-activity').textContent()).includes('BASH_VERSION'));
      await capture(page, 'main-repair');
      await originTurn.locator('.tool-disclosure').click();
      await originTurn.locator('.worker-links button').filter({ hasText: 'frontend' }).click();
      const worker = page.locator('#inspector .pane-worker:visible .chat');
      await worker.locator('.tool-disclosure').click();
      assert.notEqual(await worker.locator('.tool-outcome').count(), 0);
      assert.doesNotMatch(await worker.locator('.tool-outcome').textContent(), /未收到可确认的执行结果/);
      const bash = worker.locator('.tool-step').filter({ hasText: '运行终端命令' });
      await bash.nth(1).waitFor();
      const tests = worker.locator('.tool-step').filter({ hasText: '运行测试' });
      assert.equal(await tests.count(), 2);
      for (const [i, exit] of [1, 0].entries()) {
        await tests.nth(i).click();
        await worker
          .locator('.tool-command')
          .filter({ hasText: 'node --test --test-concurrency=1 ./' + regression })
          .first()
          .waitFor();
        await worker
          .getByText('退出码 ' + exit, { exact: true })
          .first()
          .waitFor();
        await capture(page, 'test-' + exit);
        await tests.nth(i).click();
      }
      assert.equal(await bash.count(), 3);
      for (const [i, exit] of [0, ...exits].entries()) {
        await bash.nth(i).click();
        await worker.getByText('退出码 ' + exit, { exact: true }).waitFor();
        await worker.locator('.tool-command').filter({ hasText: 'BASH_VERSION' }).first().waitFor();
        await capture(page, i === 0 ? 'subagent' : 'bash-' + exit);
        await bash.nth(i).click();
      }
      if (await page.locator('main .latest').isVisible()) await page.locator('main .latest').click();
      const updated = await send(change);
      assert.equal(summaries, 2);
      const next = { session: updated[0].session, run: updated[0].id };
      const parent = parallel ? { session: updated[1].session, run: updated[1].id } : next;
      const current = await owners(updated[parallel ? 1 : 0]);
      assert.equal(investigations, 1);
      assert.equal(childResults, 1);
      const children = (await call({ action: 'developmentTeam', ...parent })).steps.filter(
        (s) => s.role === 'subagent',
      );
      assert.equal(children.length, 1);
      assert.equal(children[0].workerId, reportedTo);
      assert.equal(children[0].state, 'completed');
      assert.equal(children[0].summary, childReport);
      const childTrace = await call({ action: 'workerThread', ...next });
      assert.equal(companionReads, 1);
      assert.equal(childTrace.calls.filter((c) => c.name === 'read' && c.file === regression).length, 1);
      assert(!childTrace.calls.some((c) => c.name === 'edit' && c.file === regression));
      const assertionRead = await call({
        action: 'workerStep',
        ...next,
        ordinal: childTrace.calls.findIndex((c) => c.name === 'read' && c.file === regression) + 1,
      });
      assert.equal(assertionRead.status, 'returned');
      assert.equal(assertionRead.source, parallel ? regressionText : regressionText.split('\n')[2]);
      // A valid module result cannot prove patches integrated afterwards.
      // Require both tests in order, with no later mutation or extra retry.
      const checks = childTrace.calls.filter((c) => c.name === 'test');
      assert.equal(checks.length, 2);
      if (parallel) {
        assert.equal(resume, 10);
        assert.equal(shellCorrection, 3);
        assert.equal(corrections, 3);
        assert.equal(childTrace.operations.filter((o) => o.name === 'edit').length, 3);
        const attempts = [];
        for (const [i, c] of childTrace.calls.entries()) {
          if (c.name !== 'edit') continue;
          const detail = await call({ action: 'workerStep', ...next, ordinal: i + 1 });
          attempts.push([c.file, detail.status]);
        }
        assert.deepEqual(
          attempts,
          [front, front, theme].flatMap((file) => [
            [file, 'requested'],
            [file, 'returned'],
          ]),
        );
        assert.equal(repairs, 2);
        const finalTeam = await call({ action: 'developmentTeam', ...next });
        assert.deepEqual(
          finalTeam.members.map((m) => m.workerId),
          [probeOwner],
        );
        assert(!finalTeam.steps.some((s) => s.role === 'subagent'));
        const firstTest = await call({
          action: 'workerStep',
          ...next,
          ordinal: childTrace.calls.indexOf(checks[0]) + 1,
        });
        assert.equal(firstTest.exit, 1);
      } else assert([front, theme].includes(checks[0].file));
      assert(childTrace.calls.findLastIndex((c) => c.name === 'edit') > childTrace.calls.indexOf(checks[0]));
      assert(!checks[1].file);
      assert.equal(childTrace.calls.at(-1), checks[1]);
      const finalCheck = await call({ action: 'workerStep', ...next, ordinal: childTrace.calls.length });
      assert.equal(finalCheck.exit, 0);
      assert.equal(finalCheck.status, 'passed');
      if (!parallel)
        assert.deepEqual(
          current.filter((m) => m.files.includes(regression)).map((m) => m.module),
          ['frontend'],
        );
      const initialTrace = parallel ? await call({ action: 'workerThread', ...parent }) : childTrace;
      const childOrdinal =
        initialTrace.calls.findIndex((c) => c.name === 'other' && c.file === children[0].files[0]) + 1;
      assert(childOrdinal > 0);
      const investigationDetail = await call({ action: 'workerStep', ...parent, ordinal: childOrdinal });
      assert.equal(investigationDetail.command, investigation);
      assert.equal(investigationDetail.exit, 0);
      assert(!existsSync(join(path, 'child-scratch')));
      assert.equal(current.length, 3);
      for (const member of current)
        assert.equal(member.workerId, assigned.find((m) => m.module === member.module).workerId);
      await launch(second, 76);
      assert.equal(disk(regression), regressionText);
      const finalReply = page
        .locator('main .chat [data-turn="' + updated[0].id + '"]')
        .getByText(summary, { exact: false });
      await finalReply.waitFor();
      const latest = page.locator('main button.latest');
      if (await latest.isVisible()) await latest.click();
      await finalReply.scrollIntoViewIfNeeded();
      await capture(page, 'follow-up');
      const info = await opened.inspect();
      assert.equal(info.bridges.length, parallel ? 10 : 8);
      assert(info.bridges.every((b) => b.verified));
      if (parallel) {
        const usage = await checkUsage();
        assert(usage.tokens > 1000000);
        console.log('Settled loopback usage', requests, 'requests,', usage.tokens, 'tokens');
      }
      if (installed) {
        const settled = requests;
        page = await installed.reopen(browser, next, summary, capture, {
          workerId: probeOwner,
          run: origin.id,
          report: '页面样式已更新',
          files: parallel ? [front, theme] : undefined,
        });
        assert.deepEqual((await opened.inspect()).bridges, info.bridges);
        assert.equal(requests, settled, 'Opening a saved conversation ran the model again');
        for (const file of [...paths, theme]) assert.equal(disk(file), second[file]);
        console.log(
          'Shared Web and restarted App restored the same Super turn without another model call or bridge',
        );
      }
      console.log(
        (desktop ? 'Packaged Electron' : 'Chromium') +
          ' Super, dedicated Linux guest, loopback model: Node test 1 → 0, live CSS correction, Bash 7 → 0, 62s Bash build, module delegate and automatic subagent Bash exit 0, Main redirected repeats and queried recovery, same 3 Worker IDs, read-only companion, HTTP/DOM/SVG 12 → 76.',
        parallel
          ? 'Parallel continuation: no repeated child, solo recovery, 3 command and 3 edit corrections, 10 bridges verified.'
          : 'Merged candidate rechecked, 8 bridges verified.',
      );
      return;
    }
    let approvals = 0;
    let stale = false;
    let lost,
      written,
      submits = 0,
      lookups = 0;
    const race = async (route) => {
      const { request, body } = route.request().postDataJSON();
      if (body.action === 'submit') {
        assert.equal(++submits, 1);
        lost = body.key;
        // Accept the real command once, then lose only its response. The
        // browser must find that exact run without a second submission.
        const received = await (await route.fetch({ maxRetries: 0 })).json();
        assert(received.ok && received.result.id);
        written = received.result.id;
        return route.abort();
      }
      if (body.action === 'lookup' && body.intent === lost) lookups++;
      if (body.action === 'decide') approvals++;
      if (approvals && body.action === 'overview' && !body.session && !stale) {
        stale = true;
        return route.fulfill({
          status: 409,
          json: { ok: false, request, error: 'CONFLICT', accepted: 'no' },
        });
      }
      if (approvals && body.action === 'events' && !body.session && body.after >= 16) {
        pausedAt ??= body.after;
        await backlog.promise;
      }
      return route.continue();
    };
    await page.route('**/workbench/v1', race);
    // The second batch starts and finishes entirely behind the paused
    // events feed. Make sure its live roster has actually been rendered.
    let observed = false;
    observeSecondBatch = async () => {
      await page
        .locator('main .thread .chat .worker-roster header small')
        .filter({ hasText: '0/2 已回报' })
        .waitFor({ timeout: 3500 });
      observed = true;
    };
    const rosterFor = (job) => page.locator('main .thread .chat [data-turn="' + job.id + '"] .worker-roster');
    const checkReports = async (job, next) => {
      const team = await call({ action: 'developmentTeam', session: job.session, run: job.id });
      if (team.members.length === 3) checkTeamVersions(team);
      const card = rosterFor(job);
      const reports = team.steps.filter((s) => s.role === 'worker' && s.state === 'completed');
      assert.equal(reports.length, 1);
      await card
        .locator('header small')
        .filter({ hasText: reports.length + '/' + team.members.length + ' 已回报' })
        .waitFor({ timeout: 3500 });
      const links = card.locator('.worker-links button');
      assert.equal(await links.count(), team.members.length);
      assert.equal(await links.filter({ hasText: '执行中' }).count(), 0);
      const remaining = await call({ action: 'developmentTeam', session: job.session, run: next.id });
      for (const member of team.members) {
        const continued = remaining.members.some((m) => m.workerId === member.workerId);
        assert.equal(member.continuedIn, continued ? next.id : undefined, member.module);
        assert.equal(continued, !reports.some((step) => step.workerId === member.workerId));
        assert.equal(
          await links
            .filter({ hasText: member.workerId.slice(0, 8) })
            .locator('small')
            .textContent(),
          continued ? '已转入下一批' : '已回报',
        );
      }
    };
    let views;
    try {
      views = await send(initial);
      assert.equal(submits, 1);
      assert.equal(lookups, 1);
      assert(views.some((r) => r.id === written));
      assert.equal(approvals, 1);
      assert(stale);
      await page
        .locator('main .chat [data-turn="' + views[0].id + '"]')
        .getByText(summary, { exact: false })
        .waitFor({ timeout: 3500 });
      assert.equal(await page.getByText(/工作台未同步/).count(), 0);
      headCursor = (await call({ action: 'snapshot', after: 0, watermark: 0 })).cursor;
      assert(pausedAt > 0 && pausedAt < headCursor);
      assert.equal(Number(await page.locator('main').getAttribute('data-events-through')), pausedAt);
      assert.equal(approvals, 1);
      assert(observed);
      await checkReports(views[1], views[0]);
      await checkReports(views.at(-1), views[1]);
    } finally {
      backlog.resolve();
      await page.unrouteAll({ behavior: 'wait' });
    }
    await page.waitForFunction(
      (at) => Number(document.querySelector('main')?.dataset.eventsThrough) >= at,
      headCursor,
    );
    assert.equal(views.length, 3, JSON.stringify(views));
    // The next cross-module user request must start after the old caps.
    const initialUsage = await checkUsage();
    assert(initialUsage.tokens < 1000000);
    assert.equal(routed, 1);
    assert.equal(summaries, 1);
    assert.equal(views.filter((row) => row.input === initial).length, 1);
    assert(views[0].answer.includes(summary), views[0].answer);
    assert(views[0].answer.includes(theme));
    const members = async (job) =>
      (await call({ action: 'developmentTeam', session: job.session, run: job.id })).members;
    const owners = await members(views.at(-1));
    assert.equal(owners.length, 3);
    const frontend = owners.find((m) => m.module === 'frontend');
    assert(frontend.files.includes(theme));
    assert(owners.every((owner) => owner === frontend || !owner.files.includes(theme)));
    for (const row of views) {
      for (const member of await members(row))
        assert.equal(member.workerId, owners.find((m) => m.module === member.module).workerId);
    }
    const originalTurn = page.locator('main .thread .chat [data-turn="' + views.at(-1).id + '"]');
    const carried = owners.find((m) => m.module === 'visualization');
    await originalTurn.locator('.worker-links button').filter({ hasText: carried.module }).click();
    const pane = page.locator('#inspector .pane-worker:visible');
    for (const job of views.toReversed()) {
      const active = pane.filter({ has: page.locator('[data-turn="' + job.id + '"]') });
      await active.waitFor({ timeout: 3500 });
      await active.locator('.worker-identity button[title="' + carried.workerId + '"]').waitFor();
      const button = active.getByRole('button', { name: '查看下一批', exact: true });
      if (job !== views[0]) {
        await button.waitFor();
        if (job === views[1]) await capture(page, 'orders-handoff');
        await button.click();
      } else {
        assert.equal(await button.count(), 0);
        await active.getByRole('button', { name: '返回主会话' }).click();
      }
    }
    const run = views.at(-1).id;
    const threadRequest = { action: 'workerThread', session: views[0].session, run };
    const head = await call(threadRequest);
    assert.equal(head.calls.length, 256);
    assert(head.page?.calls > 256, 'Executable steps after #256 disappeared from the Worker conversation');
    const tail = await call({ ...threadRequest, offset: 256 });
    assert.equal(tail.page.offset, 256);
    assert.equal(tail.calls.length + 256, head.page.calls);
    assert.equal(tail.operations.at(-1).test, 'passed');
    await assert.rejects(call({ ...threadRequest, offset: 512 }), /DENIED/);
    await assert.rejects(
      call({ action: 'workerStep', session: views[0].session, run, ordinal: head.page.calls + 1 }),
      /DENIED/,
    );
    const proof = await call({ action: 'toolTrace', run, offset: 256 });
    assert.equal(proof.page.total, head.page.operations);
    assert.equal(proof.operations[0].ordinal, 257);
    assert(proof.operations.every((o) => o.result && o.stop));
    await originalTurn.locator('.worker-links button').filter({ hasText: 'frontend' }).click();
    const worker = page.locator('#inspector .pane-worker:visible .chat');
    await worker.locator('.tool-disclosure').click();
    const steps = worker.locator('.tool-step');
    assert.equal(await steps.filter({ hasText: back }).count(), 0);
    assert.equal(await steps.count(), 100);
    const [detail] = await Promise.all([
      page.waitForResponse((r) => {
        if (!r.url().endsWith('/workbench/v1')) return false;
        const { body } = r.request().postDataJSON();
        return body.action === 'workerStep' && body.run === run && body.ordinal > 256;
      }),
      steps.filter({ hasText: theme }).last().click(),
    ]);
    await worker.locator('.tool-patch .plus').filter({ hasText: 'teal' }).waitFor();
    const css = (await detail.json()).result;
    assert.equal(css.file, theme);
    await worker.getByRole('button', { name: '显示更早的 100 条记录' }).click();
    assert.equal(await steps.count(), 200);
    await worker.getByRole('button', { name: /显示更早的/ }).click();
    assert.equal(
      await steps.count(),
      [...head.calls, ...tail.calls].filter((c) => frontend.files.includes(c.file)).length,
    );
    assert.equal(await steps.filter({ hasText: back }).count(), 0);
    await worker.getByRole('button', { name: '返回主会话' }).click();
    await launch(first, 12);
    historyQuery = moduleHistory(motion, {
      session: views[0].session,
      batches: views.map((job) => job.id),
      run,
      frontend,
      calls: [...head.calls, ...tail.calls],
    });
    progressJob = await submit(historyQuery.question);
    assert.equal(progressJob.mode, 'ask');
    assert.equal(progressJob.session, views[0].session);
    const checked = page.locator('main .chat [data-turn="' + progressJob.id + '"]');
    await checked.getByText(historyQuery.answer, { exact: true }).waitFor();
    await checked.locator('.response-actions').waitFor();
    await capture(page, 'orders-history');
    historyQuery = undefined;
    const queried = await checkUsage();
    assert(queried.tokens > 1000000);
    // An external editor preserved the text but saved Windows line endings.
    // The following turn must keep the on-disk BOM and CRLF byte for byte.
    const windowsTheme = (text) => '\uFEFF' + text.replaceAll('\n', '\r\n');
    writeFileSync(join(path, theme), windowsTheme(first[theme]));
    // Make the race deterministic. The editor can accept text before the
    // current session's draft and model directory finish loading.
    let draft = Promise.withResolvers();
    let directory = Promise.withResolvers();
    const submissions = [];
    const session = views[0].session;
    await page.route('**/workbench/v1', async (route) => {
      const { body } = route.request().postDataJSON();
      if (body.action === 'submit') submissions.push(body);
      if (body.session === session) {
        if (body.action === 'draft') await draft.promise;
        if (body.action === 'modelConnections') await directory.promise;
      }
      return route.continue();
    });
    await page.reload();
    const button = page.locator('main .composer .send');
    await editor.fill('等待目录时打开设置');
    await editor.press('Enter');
    assert.equal(await button.getAttribute('aria-busy'), 'true');
    await page.getByRole('button', { name: '打开设置', exact: true }).click();
    await page.locator('main .composer .send[aria-busy=false]').waitFor();
    directory.resolve();
    draft.resolve();
    await page.getByRole('button', { name: '关闭设置', exact: true }).click();
    await page.locator('main .composer[data-draft-ready=true] .model-picker-trigger:enabled').waitFor();
    assert.equal(await editor.inputValue(), '等待目录时打开设置');
    assert.equal(submissions.length, 0);
    await editor.fill('');
    directory = Promise.withResolvers();
    draft = Promise.withResolvers();
    await page.reload();
    await editor.fill('修改之前的内容');
    await editor.press('Enter');
    assert.equal(await button.getAttribute('aria-busy'), 'true', 'Enter lost during session reload');
    await editor.fill('换一条需求');
    await page.locator('main .composer .send[aria-busy=false]').waitFor();
    assert.equal(await editor.inputValue(), '换一条需求');
    assert.equal(submissions.length, 0);
    const updated = await send(change, async () => {
      directory.resolve();
      await page.locator('main .composer .model-picker-trigger:enabled').waitFor();
      assert.equal(await button.getAttribute('aria-busy'), 'true', 'Matching model discarded the send');
      await editor.press('Enter');
      assert.equal(await button.getAttribute('aria-busy'), 'true', 'Enter lost before draft arrived');
      assert.equal(submissions.length, 0);
      draft.resolve();
    });
    assert.deepEqual(
      submissions.map((body) => [body.session, body.text]),
      [[session, change]],
    );
    assert.equal(summaries, 2);
    assert.equal(batch, 4);
    assert.deepEqual(continued, new Set([back, chart, theme]));
    const current = await members(updated[0]);
    assert.equal(current.length, 3);
    for (const member of current)
      assert.equal(member.workerId, owners.find((m) => m.module === member.module).workerId);
    await launch({ ...second, [theme]: windowsTheme(second[theme]) }, 76);
    const settled = await checkUsage();
    assert(settled.tokens > queried.tokens);
    console.log(
      'Cross-module loopback usage',
      initialUsage.tokens,
      '→',
      queried.tokens,
      '→',
      settled.tokens,
      'in',
      requests,
      'requests',
    );
    await page
      .locator('main .chat [data-turn="' + updated[0].id + '"]')
      .getByText(summary, { exact: false })
      .waitFor();
    await page
      .locator('main .chat [data-turn="' + updated[0].id + '"] .change-summary')
      .getByText('已编辑 · 4 个文件', { exact: true })
      .waitFor();
    await capture(page, 'orders-follow-up');
    // Three deliveries, one discussion and one follow-up span two WB pages.
    if (!(await originalTurn.isVisible())) await page.getByRole('button', { name: /加载更早记录/ }).click();
    await originalTurn.locator('.question').waitFor();
    await checkReports(views[1], views[0]);
    await checkReports(views.at(-1), views[1]);
    assert(current.every((m) => !m.continuedIn));
    assert((await members(views[0])).every((m) => !m.continuedIn));
    assert.equal(await page.locator('main .question').count(), 3);
    assert.deepEqual(await checkUsage(), settled);

    // Restoring a different permission must never silently upgrade a send.
    directory = Promise.withResolvers();
    await page.reload();
    await page.locator('main .composer[data-draft-ready=true]').waitFor();
    await editor.fill('等确认权限后再发');
    await editor.press('Enter');
    assert.equal(await button.getAttribute('aria-busy'), 'true');
    const model = await call({ action: 'modelConnections', session, includePermission: true });
    await call({
      action: 'setSessionPermission',
      key: crypto.randomUUID(),
      session,
      mode: 'full',
      revision: model.permission.revision,
      binding: { revision: model.revision },
    });
    directory.resolve();
    await page.getByText('会话设置已更新', { exact: false }).waitFor();
    assert.equal(await editor.inputValue(), '等确认权限后再发');
    await editor.fill('');
    // Keep both drafts if another client saved while the read was pending.
    draft = Promise.withResolvers();
    await page.reload();
    await page.locator('main .composer .model-picker-trigger:enabled').waitFor();
    await editor.fill('本地草稿');
    await button.click();
    assert.equal(await button.getAttribute('aria-busy'), 'true');
    const saved = await call({ action: 'draft', session });
    await call({
      action: 'save',
      key: crypto.randomUUID(),
      session,
      revision: saved.revision,
      text: '远端草稿',
    });
    draft.resolve();
    await page.locator('main .draft-conflict pre').filter({ hasText: '远端草稿' }).waitFor();
    assert.equal(await editor.inputValue(), '本地草稿');
    assert.equal(await button.getAttribute('aria-busy'), 'false');
    assert.equal(submissions.length, 1);
    await browser.close();
    browser = page = undefined;
    await web.close();
    web = undefined;
    client.close();
    client = undefined;
    await daemon.close();
    daemon = undefined;
    const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
    try {
      const usage = db.need('charge', updated[0].id);
      assert.equal(usage.state, 'settled');
      assert.equal(usage.tokens, usage.requests * reportedTokens);
      assert.deepEqual(db.chargeTotals(), { project, ...settled });
      assert(usage.requests >= 5);
      const job = db.need('run', run);
      checkBatchHistory(db, trust, views, updated[0].id);
      const read = (journal) => readWorkerThread(journal, job, trust, session, 256);
      const restored = read(db);
      assert.deepEqual(restored.calls, tail.calls);
      assert.deepEqual(restored.operations, tail.operations);
      assert.equal(readWorkerStep(db, restored, css.ordinal).patch, css.patch);
      const pages = 'worker-pages:' + run;
      const wrong = (key, replace) => ({
        ...db,
        get(kind, id) {
          const entry = db.get(kind, id);
          return kind === pages && id === key ? replace(entry) : entry;
        },
      });
      assert.throws(() => read(wrong('calls:256', () => undefined)), /REVIEW/);
      const swapped = wrong('calls:256', (entry) => {
        const payload = { ...entry.payload, run: updated[0].id };
        return { payload, seal: digest(payload) };
      });
      assert.throws(() => read(swapped), /REVIEW/);
      assert.throws(
        () =>
          readWorkerStep(
            wrong('steps:256', () => db.need(pages, 'steps:240')),
            restored,
            css.ordinal,
          ),
        /REVIEW/,
      );
      assert.throws(() => readWorkerThread(db, job, trust + 1, session, 256), /DENIED/);
    } finally {
      db.close();
    }
    console.log(
      'Super browser: recovered lost submit once, 3 saves, same Worker IDs, one Main report, CSS detail #' +
        css.ordinal +
        ', reopen, rejected missing/foreign pages, runnable HTTP/DOM/SVG 12 → 76. Local model and synthetic guest.',
    );
  } catch (e) {
    if (existsSync(join(base, 'failure'))) console.error(readFileSync(join(base, 'failure'), 'utf8'));
    if (page && !page.isClosed()) console.error((await page.locator('body').textContent()).slice(-1300));
    throw e;
  } finally {
    const cleanup = new AsyncDisposableStack();
    cleanup.defer(() => rmSync(base, { recursive: true, force: true }));
    cleanup.defer(() => {
      server.close();
      server.closeAllConnections();
      mock.restoreAll();
      syncBuiltinESMExports();
    });
    cleanup.defer(() => daemon?.close());
    cleanup.defer(() => (installed ? installed.close() : client?.close()));
    cleanup.defer(() => web?.close());
    cleanup.defer(() => browser?.close());
    await cleanup.disposeAsync();
  }
}
