// Explicit disposable engineering test. Requires the published kit and a dedicated guest.
import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const inputKit = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (process.env.CI || !process.env.OMNI_CONTAINER_FIXTURE || !inputKit)
  throw Error('Dedicated fixture and unpacked kit required');
const kit = realpathSync(resolve(inputKit));
const pkg = (name, file = 'index') =>
  import(pathToFileURL(join(kit, 'lib', 'node_modules', '@omnioperator', name, 'dist', file + '.js')).href);
const { connect } = await pkg('product-sdk');
const { startDaemon } = await pkg('product-daemon');
const config = JSON.parse(readFileSync(process.env.OMNI_CONTAINER_FIXTURE));
const e20 = process.argv.includes('--web-e20') ? await import('./web-e20.mjs') : undefined;
const manualAmount = process.argv.slice(2).some((s) => s.startsWith('--manual-amount'));
const billing =
  e20 || manualAmount || process.argv.slice(2).some((s) => s.startsWith('--web-amount'))
    ? await import('./web-amount.mjs')
    : undefined;
const billingMode = e20
  ? e20.e20Mode(process.argv.slice(2), process.env)
  : manualAmount
    ? billing.manualAmountMode(process.argv.slice(2))
    : billing?.amountMode(process.argv.slice(2));
if (manualAmount) assert(!process.env.OPENCODE_GO_API_KEY, 'Manual F-C requires an offline profile');
const slowGuest = process.argv.slice(2).find((arg) => arg.startsWith('--web-slow-guest'));
const traceWsl = process.argv.includes('--web-trace-wsl');
const receiptCut = process.argv.includes('--web-wsl-receipt-cut');
if (receiptCut)
  assert(
    process.argv.length === 5 &&
      process.argv.includes('--web') &&
      process.platform === 'win32' &&
      process.arch === 'x64' &&
      config.directory &&
      process.env.OMNI_WEB_TEST_GUEST &&
      process.env.OMNI_WEB_TEST_ENGINE &&
      process.env.OMNI_GIT_PROFILE &&
      !process.env.OPENCODE_GO_API_KEY,
    'Use only --web --web-wsl-receipt-cut with an offline disposable WSL pair',
  );
if (traceWsl)
  assert(
    ['undo', 'commit'].includes(billingMode) &&
      process.platform === 'win32' &&
      process.arch === 'x64' &&
      config.directory &&
      !process.env.CI &&
      !process.env.OPENCODE_GO_API_KEY,
    'Only an independent offline F-C project may observe the dedicated WSL guest',
  );
if (slowGuest)
  assert(
    billingMode === 'undo' &&
      process.platform === 'darwin' &&
      process.arch === 'arm64' &&
      config.directory &&
      process.env.OMNI_WEB_TEST_ENGINE &&
      !process.env.OPENCODE_GO_API_KEY,
    'Use the offline F-C undo trial with a pinned, dedicated VZ engine',
  );
if (billingMode && !e20) {
  assert(process.env.OMNI_GIT_PROFILE);
  delete process.env.OPENCODE_GO_API_KEY;
}
const live = process.argv.includes('--live');
const manual = manualAmount || process.argv.includes('--manual');
const keyArgs = process.argv.slice(2).filter((v) => v.startsWith('--web-keys'));
let keyboardTrial;
if (keyArgs.length) {
  const selected = /^--web-keys(-loss)?=(320|1420)(:en)?$/.exec(keyArgs[0]);
  assert(
    keyArgs.length === 1 &&
      selected &&
      process.argv.length === 5 &&
      process.argv.includes('--web') &&
      process.env.OMNI_GIT_PROFILE &&
      !process.env.OPENCODE_GO_API_KEY,
    'Use --web with a single keyboard trial width and the offline two-file test kit',
  );
  // Fail before creating the project if the offline driver set is incomplete.
  const { keyboardFailure, saveKeyboardFailure } = await import('./web-key-failure.mjs');
  keyboardTrial = {
    width: Number(selected[2]),
    en: !!selected[3],
    loseReplies: !!selected[1],
    writes: [],
    lost: [],
    keyboardFailure,
    saveKeyboardFailure,
  };
}
const webCuts = process.argv.includes('--web-cuts');
const staleGuest = process.argv.includes('--web-stale-guest');
if (staleGuest) {
  assert(
    process.argv.includes('--web') && !manual && !webCuts && !live && !process.argv.includes('--intervene'),
  );
  delete process.env.OPENCODE_GO_API_KEY;
  const binding = (dir) => JSON.parse(readFileSync(join(dir, 'bridge.json'), 'utf8'));
  const { boot: previous, ...old } = binding(config.directory);
  const { boot: next, ...fresh } = binding(realpathSync(process.env.OMNI_WEB_REPAIRED));
  assert(previous && next && previous !== next, 'Requires a different, verified boot of this test guest');
  assert.deepEqual(old, fresh);
}
const upgradeCuts = process.argv.includes('--web-upgrade');
const conflicts = process.argv.includes('--web-conflicts');
if (conflicts) assert(!upgradeCuts && webCuts, 'Use the independent conflict fixture');
const guardCuts = upgradeCuts || process.argv.includes('--web-guards');
if (guardCuts) assert(webCuts, 'Use the explicit two-file recovery fixture');
const checkTickets = process.argv.includes('--web-check-tickets');
if (checkTickets) assert(guardCuts && !conflicts && !upgradeCuts, 'Use --web-cuts --web-guards with one kit');
if (webCuts) {
  assert(
    process.argv.includes('--web') &&
      !manual &&
      !live &&
      process.argv.includes('--intervene') &&
      !process.argv.includes('--single-file') &&
      !process.argv.includes('--publish-lab'),
    'Web cuts require the synthetic dual-file test',
  );
  delete process.env.OPENCODE_GO_API_KEY;
}
if (manual)
  assert(
    process.argv.includes('--web') &&
      !live &&
      !process.argv.includes('--single-file') &&
      !process.argv.includes('--intervene'),
    'Manual Web testing requires the offline two-file fixture',
  );
const multi =
  (!!e20 || !live || process.argv.includes('--multi-file')) && !process.argv.includes('--single-file');
const go = live ? (await pkg('rt-providers')).go : undefined;
const independent = live && multi && process.argv.includes('--ledger-case');
const secondFile = billing?.changes[1].file ?? 'packages/net/total.cjs';
const surcharge = independent ? '+7' : '-1';
const secondOriginal =
  "const add=require('../math/add.cjs');\r\nmodule.exports=(a,b)=>add(a,b)" + surcharge + ';\r\n';
const dual = !process.argv.includes('--single');
const exercise = process.argv.includes('--intervene');
if (exercise) assert(!live && dual && process.argv.includes('--inspect-governance'));
const publishLab = process.argv.includes('--publish-lab');
if (live)
  assert(
    dual && process.env.OMNI_GIT_PROFILE,
    'Full live acceptance needs two workers and a pinned Git profile',
  );
if (publishLab)
  assert(!live && dual && process.env.OMNI_GIT_PROFILE && !process.argv.includes('--interrupt-delivery'));
const interruptDelivery = process.argv.includes('--interrupt-delivery');
const partialTool = process.argv.includes('--web-partial-tool');
const extensions = process.argv.includes('--web-extensions');
const stops = process.argv.filter((a) => a.startsWith('--web-handoff-stop'));
const stop = stops[0]?.split('=')[1];
if (stops.length)
  assert(
    stops.length === 1 &&
      ['--web-handoff-stop=before', '--web-handoff-stop=after'].includes(stops[0]) &&
      !process.argv.includes('--web-link-cut'),
  );
const disconnect = !!stop || process.argv.includes('--web-link-cut');
if (disconnect) {
  assert(
    (process.platform === 'darwin' ||
      (process.platform === 'win32' && stop && process.env.OMNI_WEB_TEST_GUEST)) &&
      config.directory &&
      process.env.OMNI_GIT_PROFILE &&
      process.env.OMNI_WEB_TEST_ENGINE &&
      process.argv.includes('--web') &&
      !manual &&
      !live &&
      !extensions &&
      exercise === !!stop &&
      dual &&
      multi &&
      !webCuts &&
      !staleGuest &&
      !partialTool &&
      !interruptDelivery &&
      !publishLab &&
      !process.argv.includes('--web-proof-cuts'),
  );
  delete process.env.OPENCODE_GO_API_KEY;
}
const cancelMcp = process.argv.includes('--web-mcp-cancel');
const terminalChecks = process.argv.includes('--web-terminal-checks');
const upgrades = process.argv.filter((arg) => arg.startsWith('--web-build-upgrade'));
const upgrade = upgrades[0]?.slice('--web-build-upgrade='.length);
if (upgrades.length)
  assert(
    upgrades.length === 1 &&
      /^--web-build-upgrade=(initial|pending|passed)$/.test(upgrades[0]) &&
      !process.argv.includes('--web-build-proofs') &&
      process.env.OMNI_WEB_SUCCESSOR,
  );
const buildProofs = !!upgrade || process.argv.includes('--web-build-proofs');
const observe = process.argv.includes('--observe');
assert(!observe || (buildProofs && !upgrade));
if (buildProofs) {
  assert(!terminalChecks && !cancelMcp && !config.directory && process.platform === 'linux');
  assert(extensions && process.env.OMNI_GIT_PROFILE);
  await import('./web-build-proofs.mjs');
}
if (cancelMcp) assert(!terminalChecks && process.argv.includes('--web-extension-tls'));
if (terminalChecks || cancelMcp) {
  assert(extensions && !config.directory && process.platform === 'linux' && process.env.OMNI_GIT_PROFILE);
  assert(!process.argv.includes('--web-recheck-failure') && !process.argv.includes('--web-handoff'));
  await import('./web-terminal-observation.mjs');
}
const tlsExtensions = process.argv.includes('--web-extension-tls');
assert(!tlsExtensions || extensions);
if (extensions) {
  assert(
    process.argv.includes('--web') &&
      !manual &&
      !live &&
      exercise &&
      dual &&
      multi &&
      !staleGuest &&
      !webCuts &&
      !partialTool &&
      !interruptDelivery &&
      !publishLab &&
      !process.argv.includes('--web-proof-cuts'),
    'Use a separate synthetic Web engineering project with the dedicated guest',
  );
  delete process.env.OPENCODE_GO_API_KEY;
}
const proofCuts = process.argv.includes('--web-proof-cuts');
const failedSuite = process.argv.includes('--web-recheck-failure');
const handoffCut = process.argv.includes('--web-handoff');
if (handoffCut)
  assert(
    !failedSuite && process.platform === 'linux' && !config.directory,
    'The handoff cut runs only in a dedicated, direct Linux project',
  );
if (failedSuite || handoffCut) {
  assert(
    process.argv.includes('--web') &&
      exercise &&
      multi &&
      process.env.OMNI_GIT_PROFILE &&
      !live &&
      !manual &&
      !webCuts &&
      !staleGuest &&
      !partialTool &&
      !disconnect &&
      !extensions &&
      !proofCuts &&
      !interruptDelivery &&
      !publishLab,
    'Use a separate offline two-file project',
  );
  delete process.env.OPENCODE_GO_API_KEY;
}
if (proofCuts)
  assert(
    process.argv.includes('--web') &&
      exercise &&
      multi &&
      !manual &&
      !webCuts &&
      !staleGuest &&
      !partialTool &&
      !live,
  );
if (partialTool) {
  assert(
    process.argv.includes('--web') &&
      process.platform === 'linux' &&
      !config.directory &&
      !live &&
      !manual &&
      !exercise &&
      !staleGuest &&
      !webCuts &&
      !interruptDelivery &&
      !publishLab &&
      dual &&
      multi,
    'Partial stream test requires a direct, dedicated Linux engine and offline Web fixture',
  );
  delete process.env.OPENCODE_GO_API_KEY;
}
if (interruptDelivery) {
  assert(multi && !live && process.env.OMNI_GIT_PROFILE, 'Requires a synthetic multi-file Git fixture');
  delete process.env.OPENCODE_GO_API_KEY;
}
if (live && !process.env.OPENCODE_GO_API_KEY) throw Error('UNTESTED: missing credential');
const ledger = live
  ? (await import('./product-account.mjs')).account(process.env.OMNI_PRODUCT_ACCOUNT, go.model)
  : undefined;
const objective = e20
  ? e20.repair
  : billing
    ? billing.objective
    : independent
      ? 'Two modules in our synthetic billing test are inconsistent. The base arithmetic operation should return the sum of its arguments; the consumer must forward exactly this total without any surcharge. Run unit once to capture failure. For each of packages/math/add.cjs and packages/net/total.cjs in that order, read then minimally edit just the expression. Keep formatting. Finish with one successful unit rerun. Never edit tests. Six tool calls in all, one per message.'
      : multi
        ? 'Repair both the arithmetic package (packages/math/add.cjs) and its consumer (packages/net/total.cjs). Both functions must return the sum for negative, zero, and positive inputs. Use exactly six tool calls in order, one per message: test unit (expect failure), read the first file, edit only the faulty expression, read the second file, edit only the faulty expression, test unit (expect pass). Preserve whitespace and line endings. Do not read back, change tests, or invent an outcome.'
        : 'Fix addition in packages/math/add.cjs. First run test with suite unit and observe failure. Then read packages/math/add.cjs, edit exactly a-b to a+b and run test with suite unit again. Never change checks. Use one tool at a time.';
const file = billing?.changes[0].file ?? 'packages/math/add.cjs';
const original = 'module.exports=(a,b)=>a-b;';
async function lab(seq) {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'oc-engine-')));
  const root = join(tmp, 'profile'),
    path = join(tmp, 'project');
  let preserveForReview = false;
  let observation;
  if (keyboardTrial) keyboardTrial.tmp = tmp;
  // A transport error by itself cannot locate a failed operation. Report
  // only fixed test stages, never command parameters or the error body.
  const webTrial = process.argv.includes('--web');
  let step = 'setup';
  const mark = (name) => {
    step = name;
  };
  let daemon,
    client,
    seen = 0,
    truncated = 0,
    index = 0;
  let checkInFlight, takeover, probeFailure, extension, link, handoff;
  let correction = false;
  let reports = 0;
  let independentReviews = 0;
  // A fixed time-sensitive regression. Only the test process reads the clock.
  // No project, suite, binding, host time or receipt is edited between checks.
  const boundary = failedSuite ? Date.now() + (config.directory ? 70000 : 40000) : 0;
  const firstTools = extensions ? ['skill', 'mcp_query'] : [];
  const server = createServer(async (req, res) => {
    assert.equal(req.url, '/v1/chat/completions');
    assert(!req.headers.authorization);
    let text = '';
    for await (const part of req) text += part;
    const body = JSON.parse(text);
    if (billing) assert(!text.includes('FIXTURE_PRIVATE_RULE'));
    const action = body.tools
      ? [...firstTools, 'test', 'read', 'edit', ...(multi ? ['read', 'edit'] : []), 'test'][index++]
      : null;
    if (proofCuts && action === 'read' && index === 2) {
      mark('post-dispatch');
      try {
        takeover = await checkInFlight();
      } catch (e) {
        // Keep the original run observable even if the extra assertion fails.
        probeFailure = e;
      }
    }
    if (link && disconnect && !stop && action === 'test' && index === 1) link.arm();
    if (body.tools) extension?.observe(index, body.messages.at(-1));
    const other = multi && index > firstTools.length + 3;
    const reviewer =
      dual &&
      !body.tools &&
      body.messages.some((m) => m.role === 'system' && m.content.includes('Independent reviewer.'));
    if (billing && reviewer) independentReviews++;
    const reporting = body.messages.some(
      (m) => m.role === 'system' && m.content.includes('reporting a verified isolated candidate'),
    );
    if (reporting) {
      assert(!body.tools && !reviewer);
      assert(text.includes('finalIsolatedCheck'));
      reports++;
    }
    const summary = reporting
      ? 'The arithmetic expression now computes the requested total.'
      : e20 && !body.tools && !reviewer
        ? e20.localSummary(body.messages)
        : undefined;
    const result = reviewer
      ? {
          summary: billing
            ? 'Expect a refund of 120 to yield -120 and a fee of 5 on 120 to yield 125.'
            : 'Expect add(2,3) to return 5 instead of -1.',
          requests: [],
          risks: [],
          remaining: [],
          artifacts: [],
        }
      : body.tools
        ? { summary: 'checked', requests: [], risks: [], remaining: [], artifacts: [] }
        : [
            { local: 'repair', profile: 'developer', objective, criteria: 'pass unit', requires: [] },
            ...(dual
              ? [
                  {
                    local: 'review',
                    profile: 'reviewer',
                    objective: billing
                      ? 'Check refund sign and fees independently'
                      : 'Propose addition regression check',
                    criteria: 'independent regression',
                    requires: [],
                  },
                ]
              : []),
          ];
    const args =
      action === 'skill'
        ? { name: 'sample' }
        : action === 'mcp_query'
          ? { value: 'hello' }
          : action === 'read'
            ? { file: other ? secondFile : file }
            : action === 'edit'
              ? {
                  file: other ? secondFile : file,
                  before: billing ? billing.changes[Number(other)].before : other ? 'add(a,b)-1' : 'a-b',
                  after: billing
                    ? !e20 && !other && !correction
                      ? billing.hardcoded
                      : billing.changes[Number(other)].after
                    : other
                      ? 'add(a,b)'
                      : correction
                        ? '(a+b)+0'
                        : 'a+b',
                  expected: 'observed',
                }
              : { suite: 'unit' };
    const delta = action
      ? {
          tool_calls: [
            {
              index: 0,
              id: 'c' + index,
              type: 'function',
              function: { name: action, arguments: JSON.stringify(args) },
            },
          ],
        }
      : { content: summary ?? JSON.stringify(result) };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const frames = [
      { choices: [{ index: 0, delta, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: action ? 'tool_calls' : 'stop' }] },
      { choices: [], usage: { prompt_tokens: 32, completion_tokens: 8, total_tokens: 40 } },
    ];
    if (action === 'edit') {
      const call = delta.tool_calls[0];
      const text = call.function.arguments;
      call.function.arguments = '';
      frames.splice(
        1,
        0,
        ...[text.slice(0, 20), text.slice(20, 40), text.slice(40)].map((part) => ({
          choices: [
            {
              index: 0,
              delta: { tool_calls: [{ index: 0, function: { arguments: part } }] },
              finish_reason: null,
            },
          ],
        })),
      );
    }
    seen++;
    if (partialTool && action) {
      // This is a real Worker with the test capability. A complete and
      // schema-valid tool request still needs the final stream marker.
      assert.equal(action, 'test');
      assert.equal(++truncated, 1);
      assert(body.tools.some((tool) => tool.function.name === 'test'));
      for (const f of frames.slice(0, 2)) res.write('data: ' + JSON.stringify(f) + '\n\n');
      res.end();
      return;
    }
    for (const fr of frames) res.write('data: ' + JSON.stringify(fr) + '\n\n');
    res.end('data: [DONE]\n\n');
  });
  try {
    if (extensions)
      extension = await (await import('./web-extensions.mjs')).extensionLab(
        pkg,
        tmp,
        tlsExtensions,
        cancelMcp,
      );
    const files = {
      [file]: original,
      ...(multi ? { [secondFile]: secondOriginal } : {}),
      ...extension?.files,
      'packages/check/check.cjs':
        (disconnect && !stop ? 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1450);' : '') +
        (failedSuite
          ? "if(!Number.isNaN(require('../math/add.cjs')(NaN,0)))process.exit(32);if(Date.now()>=" +
            boundary +
            "&&Object.is(require('../math/add.cjs')(-0,-0),-0))process.exit(31);"
          : '') +
        "if(require('../math/add.cjs')(2,3)!==5)process.exit(1);" +
        (multi
          ? "for(const [a,b] of [[2,3],[0,-4],[-5,2],[0,0],[2.5,0.25]])for(const f of ['../net/total.cjs','../math/add.cjs'])if(require(f)(a,b)!==a+b)process.exit(1);"
          : ''),
    };
    if (billing) mkdirSync(path);
    else
      for (const [name, src] of Object.entries(files)) {
        mkdirSync(dirname(join(path, name)), { recursive: true });
        writeFileSync(join(path, name), src);
      }
    const gitProfile = process.env.OMNI_GIT_PROFILE;
    const pin = gitProfile ? JSON.parse(readFileSync(gitProfile)) : null;
    const labRemote = publishLab
      ? (await import('./product-publish-lab.mjs')).publicationLab(pin, path)
      : undefined;
    const branch = labRemote?.branch ?? 'development';
    const git = (...args) =>
      execFileSync(pin.program, args, {
        encoding: 'utf8',
        cwd: path,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: dirname(pin.program),
          LANG: 'C',
          HOME: tmp,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
          // The terminal's status reads must not refresh the index between checkpoints.
          ...(manualAmount || e20 ? { GIT_OPTIONAL_LOCKS: '0' } : {}),
          ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
        },
      }).trim();
    const amount =
      billing &&
      (await billing.prepareAmount({ path, home: tmp, profile: gitProfile, git, pkg, mode: billingMode }));
    let parent = amount?.parent;
    if (pin && !amount) {
      assert.equal(pin.name, '尘风');
      assert.equal(createHash('sha256').update(readFileSync(pin.program)).digest('hex'), pin.sha256);
      git('init', '-q', '-b', branch);
      git('config', '--local', 'user.name', pin.name);
      git('config', '--local', 'user.email', pin.email);
      for (const who of ['AUTHOR', 'COMMITTER'])
        assert(git('var', 'GIT_' + who + '_IDENT').startsWith(pin.name + ' <' + pin.email + '> '));
      git('add', '--', ...Object.keys(files));
      git('commit', '-q', '-m', 'Synthetic engineering baseline');
      parent = git('rev-parse', 'HEAD');
    }
    mark('daemon');
    if (handoffCut) {
      const { handoffProbe } = await import('./web-handoff.mjs');
      handoff = handoffProbe({ kit, tmp, root, path });
    }
    if ((disconnect || traceWsl || receiptCut) && process.platform === 'win32') {
      const { linkCut } = await import('./web-bridge-fault.mjs');
      const phase = receiptCut ? 'receipt-cut' : traceWsl ? 'timing' : stop;
      link = linkCut(config.directory, tmp, { kit, phase, root, path });
    }
    daemon = await startDaemon(root);
    mark('connect');
    client = await connect({ root, start: false });
    mark('open-project');
    const p = await client.projects.open({ path }),
      project = p.id,
      dir = join(root, 'projects', project);
    mark('trust');
    await p.trust(true);
    handoff?.restore();
    link?.restore?.();
    if (pin) writeFileSync(join(dir, 'git.json'), JSON.stringify({ ...pin, project }), { mode: 0o600 });
    mark('scan');
    await client.call('workspace.scan', { project });
    mark('guest-binding');
    if (config.directory)
      for (const key of ['bridge.key', 'bridge.json'])
        writeFileSync(join(dir, key), readFileSync(join(config.directory, key)), { mode: 0o600 });
    const qualification =
      slowGuest &&
      (await import('./web-bridge-fault.mjs')).linkCut(dir, tmp, {
        kit,
        phase: 'qualification',
        pins: slowGuest.split('=')[1].split(','),
      });
    if (disconnect && !link)
      link = (await import('./web-bridge-fault.mjs')).linkCut(
        dir,
        tmp,
        stop ? { kit, phase: stop } : undefined,
      );
    if (!live) {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    }
    writeFileSync(
      join(dir, 'environment.json'),
      JSON.stringify({
        project,
        independentReview: dual,
        image: config.image,
        executableDigest: config.executableDigest,
        files: amount?.files ?? Object.keys(files),
        writable: amount?.writable ?? (multi ? [file, secondFile] : [file]),
        expires: Date.now() + (manual ? 1200000 : 180000),
        ...(live ? { disclose: 'go', model: go.model } : {}),
        ...(extension
          ? extension.environment(project)
          : {
              suite: {
                program: 'node',
                args: [amount ? 'amount.test.mjs' : 'packages/check/check.cjs'],
                cwd: '.',
                shell: false,
                environmentRefs: [],
                timeoutMs: 2200,
              },
            }),
      }),
      { mode: 0o600 },
    );
    mark('model-configuration');
    const target = {
      model: live ? go.model : 'local',
      provider: live ? 'go' : 'local',
      endpoint: live ? go.base : 'http://127.0.0.1:' + server.address().port + '/v1',
    };
    await client.call('model.set', {
      project,
      revision: 0,
      ...target,
      tokens: 400000,
      cost: 480000,
      rate: 1000000,
      key: 'model',
    });
    if (webTrial) {
      mark('open-workbench');
      assert(dual && pin && !publishLab && !interruptDelivery);
      if (keyboardTrial) observation = { client, p, project, pkg, root };
      const { journey } = manual ? await import('./web-manual.mjs') : await import('./web-journey.mjs');
      // Keep the original private profile and operation keys if a Web trial
      // stops after submission but before a proven end to the workflow.
      async function restart(load = pkg) {
        client.close();
        await daemon.close();
        const host = await load('product-daemon');
        const sdk = await load('product-sdk');
        daemon = await host.startDaemon(root);
        client = await sdk.connect({ root, start: false });
        const opened = await client.projects.open({ path });
        assert.equal(opened.id, project);
        return { client, p: opened };
      }
      if (proofCuts) {
        const { lateIntervention } = await import('./web-proofs.mjs');
        checkInFlight = () => lateIntervention({ pkg, root, project, client, p });
      }
      const result = await journey({
        keyboardTrial,
        mark,
        pkg,
        kit,
        path,
        root,
        client,
        project,
        git,
        original: amount ? amount.initial[file] : original,
        e20,
        target: e20 && { ...target, image: config.image, executableDigest: config.executableDigest },
        amount: amount && {
          ...amount,
          bridged: !!config.directory,
          restart,
          scopes: [],
          correct() {
            assert(!correction && index === 7);
            correction = true;
            index = 0;
          },
        },
        objective,
        file,
        parent,
        p,
        live,
        ledger,
        exercise,
        staleGuest,
        receiptCut,
        partialTool,
        disconnect,
        proofCuts,
        handoff,
        failure: failedSuite
          ? {
              boundary,
              correct() {
                assert(!correction && index === 7);
                correction = true;
                index = 0;
              },
            }
          : undefined,
        extension,
        terminalChecks,
        buildProofs,
        upgrade,
        cuts: webCuts
          ? {
              tmp,
              secondFile,
              secondOriginal,
              surcharge,
              guardCuts,
              checkTickets,
              conflicts,
              upgradeCuts,
              restart,
            }
          : undefined,
      }).catch(async (error) => {
        preserveForReview = true;
        if (keyboardTrial) throw error;
        const history = await Promise.resolve()
          .then(() => client.call('runs.list', { project }))
          .catch(() => null);
        // A manual F-C session may already have intents before its first run.
        if (!e20 && !manualAmount && !receiptCut && Array.isArray(history) && history.length === 0)
          preserveForReview = false;
        throw error;
      });
      if (e20) {
        preserveForReview = true;
        if (!live) {
          assert.equal(result.used.requests, seen);
          assert.equal(independentReviews, 1);
        }
        const generations = new Set();
        for (let i = 0; i < 2; i++) {
          mark('e20-reopen');
          const reopened = await restart();
          generations.add(await e20.verifyE20({ pkg, root, project, ...reopened, amount, result }));
        }
        assert.equal(generations.size, 2);
        const { project: _, ...used } = result.used;
        console.log(
          JSON.stringify({
            mode: 'E20',
            live,
            browser: result.browser,
            base: amount.base,
            candidate: amount.candidate,
            commit: result.commit,
            workers: result.workers,
            proofs: 7,
            summary: result.delta,
            used,
            reopens: generations.size,
          }),
        );
        preserveForReview = false;
        return;
      }
      if (amount) {
        preserveForReview = true;
        assert(result && seen === result.used.requests);
        assert.equal(independentReviews, 2);
        if (qualification) result.qualification = await qualification.check();
        if (traceWsl) {
          mark('amount-observation');
          result.timing = await billing.observeDelivery(tmp, { ...result, independentReviews }, () =>
            link.check(),
          );
        }
        console.log(JSON.stringify({ ...result, independentReviews }));
        preserveForReview = false;
        return;
      }
      if (buildProofs) {
        preserveForReview = true;
        const { initialProofs, upgradeProofs } = await import('./web-build-proofs.mjs');
        const trust = (await p.status()).revision;
        client.close();
        await daemon.close();
        client = daemon = undefined;
        const { run, candidate, requests, browser, paired } = result;
        const context = { root, project, trust, pkg, run, candidate, mark };
        const checks = upgrade
          ? await upgradeProofs({ ...context, kit, upgrade, job: result.job })
          : await initialProofs({ ...context, observe });
        assert.equal(git('rev-parse', 'HEAD'), parent);
        assert.equal(git('status', '--porcelain'), '');
        assert.equal(git('remote'), '');
        assert.equal(seen, requests);
        console.log(JSON.stringify({ browser, paired, requests, observe, ...checks }));
        preserveForReview = false;
        return;
      }
      if (cancelMcp) {
        preserveForReview = true;
        mark('cancelled-query-reopens');
        const { inspectCancellation } = await import('./web-terminal-observation.mjs');
        const trust = (await p.status()).revision;
        const summary = await inspectCancellation({
          service: extension.cancelledQuery,
          subject: result.subject,
          project,
          root,
          pkg,
          trust,
          restart,
          git,
          parent,
          modelCount: () => seen,
        });
        console.log(JSON.stringify({ browser: result.browser, live: false, ...summary }));
        preserveForReview = 'expected';
        return;
      }
      if (terminalChecks) {
        preserveForReview = true;
        mark('terminal-reopen');
        const { terminalReopens } = await import('./web-terminal-observation.mjs');
        const trust = (await p.status()).revision;
        const { terminalRun, ...record } = result;
        assert(terminalRun && git('rev-parse', 'HEAD') === record.commit);
        client.close();
        await daemon.close();
        client = daemon = undefined;
        const reopened = await terminalReopens({ root, project, trust, pkg, run: terminalRun, mark });
        assert.equal(git('rev-parse', 'HEAD'), record.commit);
        assert.equal(git('status', '--porcelain'), '');
        assert.equal(seen, record.used.requests);
        console.log(JSON.stringify({ ...record, used: { ...record.used, project: undefined }, reopened }));
        preserveForReview = false;
        return;
      }
      if (handoff) {
        preserveForReview = true;
        mark('handoff-reopen');
        const { checkDelivery } = await import('./web-manual.mjs');
        const { workbench } = await pkg('product-sdk', 'workbench-v1');
        const before = await checkDelivery(
          { pkg, client, project, p, path, root, git, original, file, parent },
          true,
        );
        const runs = await client.call('runs.list', { project });
        const workers = await client.call('workers.list', { project });
        for (let i = 0; i < 2; i++) {
          const reopened = await restart();
          const trust = reopened.p.info.revision;
          const ask = (body, generation) => workbench({ project, trust, generation, body }, root);
          const { generation } = await ask({ action: 'open' }, 0);
          for (const intent of result.originalIntents) {
            assert.deepEqual(
              (await ask({ action: 'lookup', intent: intent.key }, generation)).intent,
              intent,
            );
          }
          assert.deepEqual(
            await checkDelivery({ pkg, project, path, root, git, original, file, parent, ...reopened }, true),
            before,
          );
          assert.deepEqual(await client.call('runs.list', { project }), runs);
          assert.deepEqual(await client.call('workers.list', { project }), workers);
          assert.equal(seen, before.requests);
        }
        assert.equal(seen, 11 + reports);
        console.log(
          JSON.stringify({
            ...before,
            browser: result.browser,
            handoff: {
              cut: 'stopped-before-handoff-commit',
              offlineUntil: 'replacement-settled',
              originalIntents: result.originalIntents.length,
              staleReports: ['running', 'settled'],
              browserChecked: [
                'prior-cancelled',
                'replacement-settled',
                'developer-settled',
                'public-transfer',
                'eight-resolved',
              ],
              reviewerGenerations: [1, 2],
              developerGenerations: [1],
              reopens: 2,
              unchangedUsage: true,
              extraWrites: 0,
              extraDispatches: 0,
            },
          }),
        );
        preserveForReview = false;
      }
      if (failedSuite) {
        preserveForReview = true;
        const { checkReopened } = await import('./web-recheck.mjs');
        for (let i = 0; i < 2; i++) {
          mark('recheck-restart');
          const host = await restart();
          await checkReopened({ ...host, pkg, root, project, result });
          assert.equal(git('rev-parse', 'HEAD'), parent);
          assert.equal(git('status', '--porcelain'), '');
          assert.equal(seen, result.used.requests);
        }
        const { used, report } = result;
        const { exerciseProofs } = await import('./web-proofs.mjs');
        const trust = (await client.projects.open({ path })).info.revision;
        client.close();
        await daemon.close();
        client = daemon = undefined;
        const cuts = await exerciseProofs({
          mark,
          root,
          project,
          trust,
          pkg,
          job: result.proof.job,
          source: result.run,
          failure: result,
        });
        assert.equal(git('rev-parse', 'HEAD'), parent);
        assert.equal(git('status', '--porcelain'), '');
        assert.equal(seen, used.requests);
        console.log(
          JSON.stringify({ ...report, requests: used.requests, tokens: used.tokens, reopens: 2, cuts }),
        );
        preserveForReview = false;
      }
      if (receiptCut) {
        preserveForReview = true;
        mark('receipt-recovery');
        const { checkRecovery } = await import('./web-wsl-handoff.mjs');
        const report = await checkRecovery({ result, project, root, pkg, git, parent, p, client, restart });
        assert.equal(report.requests, seen);
        mark('receipt-observation');
        writeFileSync(join(tmp, 'recovered.json'), JSON.stringify(report), {
          flag: 'wx',
          mode: 0o600,
          flush: true,
        });
        const timing = await link.check();
        console.log(JSON.stringify({ ...report, timing }));
        preserveForReview = false;
        return;
      }
      if (link) {
        preserveForReview = true;
        mark('link-review');
        const handoffStop = await link.check();
        const { run, browser } = result;
        const initial = await client.call('usage.get', { project });
        // The independent developer may already have requested its first
        // test. Count provider responses separately from physical effects.
        const developerResponses = index;
        if (stop) assert(developerResponses <= 1 && initial.requests === 1 + developerResponses);
        const observations = [];
        for (let n = 0; n < 3; n++) {
          const h = n ? (await restart()).p : p;
          assert.deepEqual(await client.call('runs.list', { project }), [run]);
          const info = await h.inspect();
          assert.deepEqual(info.unresolved, [run.id]);
          assert.deepEqual(info.bridges, [{ run: run.id, reconnected: true, verified: false }]);
          assert.equal(info.reviews.length, 0);
          assert.equal(info.operations.length, 0);
          assert.deepEqual(await h.approvals(), []);
          if (stop) {
            assert.equal(index, developerResponses);
            assert.equal(result.originalIntents.length, 3);
            const { workbench } = await pkg('product-sdk', 'workbench-v1');
            const trust = (await h.status()).revision;
            const ask = (body, generation) => workbench({ project, trust, generation, body }, root);
            const { generation } = await ask({ action: 'open' }, 0);
            for (const intent of result.originalIntents) {
              assert.deepEqual(
                (await ask({ action: 'lookup', intent: intent.key }, generation)).intent,
                intent,
              );
            }
          }
          assert.deepEqual(await client.call('usage.get', { project }), initial);
          assert.equal(initial.requests, seen);
          assert.equal(git('rev-parse', 'HEAD'), parent);
          assert.equal(git('status', '--porcelain'), '');
          observations.push({
            reopen: n,
            state: run.state,
            originalRun: true,
            verified: false,
            candidates: 0,
            clean: true,
          });
        }
        assert.deepEqual(await link.check(), handoffStop);
        const { requests, tokens, unknown, reserved } = initial;
        console.log(
          JSON.stringify({
            browser,
            platform: process.platform,
            transport: link.transport,
            ...(stop
              ? { handoffStop, originalIntents: result.originalIntents.length, developerResponses }
              : { activeTest: true }),
            connections: 2,
            requests,
            tokens,
            unknown,
            reserved,
            observations,
          }),
        );
        // The private profile holds the unresolved operation and must survive.
        preserveForReview = 'expected';
        return result;
      }
      if (partialTool) {
        preserveForReview = true;
        assert.equal(truncated, 1);
        const { browser, run } = result;
        const initial = await client.call('usage.get', { project });
        assert.equal(initial.unknown, 262144);
        assert.equal(initial.reserved, 0);
        const observations = [];
        for (let round = 0; round < 3; round++) {
          const host = round ? (await restart()).p : p;
          const info = await host.inspect();
          const rows = await client.call('runs.list', { project });
          assert.deepEqual(rows, [run]);
          assert.deepEqual(info.unresolved, [run.id]);
          assert.equal(info.operations.length, 0);
          assert.equal(info.reviews.length, 0);
          assert.equal(info.bridges.length, 0);
          assert.equal((await host.approvals()).length, 0);
          assert.deepEqual(await client.call('usage.get', { project }), initial);
          assert.equal(initial.requests, seen);
          assert.equal(git('rev-parse', 'HEAD'), parent);
          assert.equal(git('status', '--porcelain'), '');
          observations.push({
            round,
            state: rows[0].state,
            operations: info.operations.length,
            deliverables: info.reviews.length,
            requests: seen,
            unresolved: info.unresolved.length,
          });
        }
        assert.equal(git('rev-list', '--count', 'HEAD'), '1');
        console.log(
          JSON.stringify({
            platform: process.platform + '-' + process.arch,
            browser,
            live,
            truncated,
            observations,
            unknown: initial.unknown,
            reserved: initial.reserved,
            originalRun: true,
            clean: true,
          }),
        );
        // This synthetic review holds no provider charges or submitted tools.
        preserveForReview = false;
      }
      if (proofCuts) {
        preserveForReview = true;
        mark('post-dispatch-check');
        if (probeFailure) throw probeFailure;
        assert(takeover);
        mark('proof-inputs');
        const { exerciseProofs } = await import('./web-proofs.mjs');
        const before = git('rev-parse', 'HEAD');
        const [check, review] = (await p.inspect()).reviews;
        const trust = (await client.projects.open({ path })).info.revision;
        assert(check && review && before === result.commit);
        client.close();
        await daemon.close();
        client = daemon = undefined;
        mark('proof-baseline');
        const checks = await exerciseProofs({
          mark,
          root,
          project,
          trust,
          pkg,
          job: check.decision.id,
          source: review.decision.id,
        });
        assert.equal(git('rev-parse', 'HEAD'), before);
        assert.equal(git('status', '--porcelain'), '');
        assert.equal(seen, result.used.requests);
        console.log(JSON.stringify({ ...result, takeover, proofCuts: checks }));
        preserveForReview = false;
      }
      return result;
    }
    const session = await p.conversations.create({ title: 'Synthetic ' + seq });
    const { collaborate, caseKinds } = exercise ? await pkg('product-sdk', 'collaboration-v1') : {};
    if (exercise) {
      const trust = (await client.projects.open({ path })).info.revision;
      await collaborate(
        project,
        { trust, key: 'mandate', action: 'intervene', data: { session: session.id, kinds: caseKinds } },
        root,
      );
    }
    const run = await session.submit({ mode: 'build', text: objective, requestKey: 'repair' });
    assert.equal((await run.result()).state, 'approval');
    assert.equal(seen, 0);
    const [ticket] = await p.approvals();
    assert.equal(ticket.scope.prompt, objective);
    assert.deepEqual(ticket.scope.spec.files, Object.keys(files));
    const hold = ledger?.reserve({ requests: 12, tokens: 262144, cost: 262208 });
    await p.decide(run.id, ticket.revision, 'approve');
    const result = await run.result(AbortSignal.timeout(141000));
    const usage = await client.call('usage.get', { project });
    if (hold && usage.requests) ledger.settle(hold, usage);
    if (live) {
      const rows = await client.call('events.list', { project, after: 0, limit: 100 });
      const steps = (Array.isArray(rows) ? rows : (rows.events ?? rows.items ?? []))
        .map((x) => x.kind)
        .filter((k) => k.startsWith('model.'));
      console.log(JSON.stringify({ steps }));
    }
    const info = await p.inspect(),
      review = info.reviews[0];
    console.log(
      JSON.stringify({
        seq,
        os: process.platform,
        arch: process.arch,
        live,
        multi,
        state: result.state,
        reason: result.reason,
        seen,
        usage,
        verified: info.bridges[0]?.verified,
        tests: review?.tests.map((t) => t.status),
        receipts: review?.decision.evidence.length,
        phase: ledger?.totals(),
      }),
    );
    if (exercise && result.state !== 'completed') {
      const row = info.interventions.recent.find((item) => item.run === run.id);
      // Keep the last confirmed phase without exposing project data, text or operation keys.
      console.log(
        JSON.stringify({
          toolTurns: index,
          tasks: row?.tasks.map(({ profile, state, generation }) => ({ profile, state, generation })),
          workers: row?.workers.map(({ state, generation }) => ({ state, generation })),
          pending: row?.unresolved,
        }),
      );
    }
    assert.equal(result.state, 'completed');
    assert.equal(usage.unknown, 0);
    assert.equal(usage.reserved, 0);
    assert(
      !live ||
        (dual &&
          pin &&
          usage.requests >= 7 &&
          usage.tokens > 0 &&
          review.decision.evidence.length >= (multi ? 6 : 4)),
    );
    assert.equal(readFileSync(join(path, file), 'utf8'), original);
    assert.deepEqual(
      review.tests.map((row) => row.status),
      ['failed', 'passed'],
    );
    assert.equal(review.changes.length, multi ? 2 : 1);
    if (multi) assert.equal(review.changes[1].file, secondFile);
    assert.equal(review.changes[0].file, file);
    if (config.directory) assert.equal(info.bridges[0].verified, true);
    if (!live) assert.equal(seen, (dual ? 7 : 6) + (multi ? 2 : 0));
    const workers = await client.call('workers.list', { project });
    assert.equal(workers.length, exercise ? 3 : dual ? 2 : 1);
    assert.equal(workers.filter((w) => w.state === 'settled').length, dual ? 2 : 1);
    if (exercise)
      assert.equal(workers.filter((w) => w.state === 'cancelled' && w.generation === 1).length, 1);
    if (process.argv.includes('--inspect-governance')) {
      const timeline = info.interventions.recent.find((item) => item.run === run.id);
      assert.equal(timeline.tasks.length, dual ? 2 : 1);
      if (exercise) {
        const cases = timeline.tasks.flatMap((t) => t.governance.cases);
        assert.deepEqual(cases.map((i) => i.kind).sort(), [...caseKinds].sort());
        assert(cases.every((i) => i.state === 'resolved' && /^[0-9a-f]{64}$/.test(i.basis)));
        assert.equal(new Set(cases.map((i) => i.basis)).size, caseKinds.length);
        const handoffs = timeline.tasks.flatMap((t) => t.governance.transfers);
        assert.equal(handoffs.length, 1);
        assert(handoffs[0].checkpoint && handoffs[0].operations === 0);
        console.log(
          JSON.stringify({
            cases: cases.map((i) => i.kind),
            resolved: cases.length,
            transfers: handoffs.length,
          }),
        );
      }
      assert.equal(timeline.workers.length, workers.length);
      assert.equal(timeline.unresolved, false);
      assert(
        timeline.tasks.every((t) =>
          t.governance.acceptance.some((a) => a.verdict === 'accepted' && a.evidence > 0),
        ),
      );
      console.log(JSON.stringify({ governance: 'verified', tasks: timeline.tasks.length }));
    }
    console.log(JSON.stringify({ workers: workers.length, completed: true }));
    const { operate } = await pkg('product-sdk', 'operator-v1');
    const action = async (command) => {
      try {
        return await operate(project, command, root);
      } catch (e) {
        throw Error(command.action + ' ' + (command.kind || '') + ' ' + e.message);
      }
    };
    const prepare = (kind) => action({ action: 'prepare', run: run.id, kind, key: randomUUID() });
    const decide = (ticket, op = 'approve', key = randomUUID()) =>
      action({ action: op, ticket: ticket.id, digest: ticket.digest, key });
    const inspect = (ticket) => action({ action: 'inspect', ticket: ticket.id });
    // Only the disposable, package-owned project child receives this test module.
    // Stop after the real rename, before the project can acknowledge the change.
    async function interrupt(ticket, key) {
      const committing = ticket.kind === 'commit';
      const undoing = ticket.kind === 'undo';
      const target = join(path, committing ? '.git/index' : file);
      const preload = join(tmp, randomUUID() + '.mjs');
      writeFileSync(
        preload,
        [
          "import fs from 'node:fs';",
          "import { syncBuiltinESMExports } from 'node:module';",
          'const rename = fs.renameSync;',
          'fs.renameSync = (from, to) => {',
          '  rename(from, to);',
          '  if (to === ' + JSON.stringify(target) + ') process.exit(86);',
          '};',
          'syncBuiltinESMExports();',
        ].join('\n'),
        { flag: 'wx', mode: 0o600 },
      );
      const restart = async () => {
        client.close();
        await daemon.close();
        daemon = await startDaemon(root);
        client = await connect({ root, start: false });
      };
      await restart();
      let exited;
      const normal = childProcess.fork;
      childProcess.fork = (url, args, options) => {
        assert.equal(
          url.href,
          pathToFileURL(
            join(kit, 'lib', 'node_modules', '@omnioperator', 'product-daemon', 'dist', 'child.js'),
          ).href,
        );
        assert.equal(args[0], root);
        assert.equal(JSON.parse(args[1]).path, path);
        assert(!exited);
        const child = normal(url, args, { ...options, execArgv: ['--import', pathToFileURL(preload).href] });
        exited = once(child, 'exit');
        return child;
      };
      try {
        syncBuiltinESMExports();
        await assert.rejects(() => decide(ticket, 'approve', key), /REVIEW/);
        assert(exited);
        assert.equal((await exited)[0], 86);
      } finally {
        childProcess.fork = normal;
        syncBuiltinESMExports();
      }
      const after = original.replace('a-b', 'a+b');
      const other = secondOriginal.replace('add(a,b)' + surcharge, 'add(a,b)');
      const tip = git('rev-parse', 'HEAD');
      for (let i = 0; i < 2; i++) {
        await restart();
        const held = await inspect(ticket);
        assert.equal(held.state, 'review');
        assert.equal(held.gitVerified, committing);
        assert.equal((await decide(ticket, 'approve', key)).state, 'writing');
        await assert.rejects(() => prepare('apply'));
        assert.equal(git('rev-parse', 'HEAD'), tip);
        assert.equal(readFileSync(join(path, file), 'utf8'), undoing ? original : after);
        assert.equal(
          readFileSync(join(path, secondFile), 'utf8'),
          undoing || committing ? other : secondOriginal,
        );
        if (!committing) await assert.rejects(() => decide(ticket, 'resolve'));
      }
      // Simulate an owner's independent manual repair only after proving the
      // partial tree cannot be accepted. No repair logic enters the product.
      if (!committing) writeFileSync(join(path, secondFile), undoing ? secondOriginal : other);
      const resolution = randomUUID();
      const value = await decide(ticket, 'resolve', resolution);
      assert.deepEqual(await decide(ticket, 'resolve', resolution), value);
      console.log(
        JSON.stringify({ cut: ticket.kind, restarts: 2, settled: value.state, manual: !committing }),
      );
      return value;
    }
    assert.equal((await action({ action: 'search', query: 'a-b', after: 0 })).matches.length, 1);
    const rejected = await prepare('apply');
    await assert.rejects(() => decide({ ...rejected, digest: 'a'.repeat(64) }));
    assert.equal((await decide(rejected, 'reject')).state, 'rejected');
    await assert.rejects(() => decide(rejected));
    const stale = await prepare('apply');
    const extra = join(path, 'user-note.txt');
    writeFileSync(extra, 'retain', { flag: 'wx' });
    await assert.rejects(() => decide(stale));
    assert.equal(readFileSync(extra, 'utf8'), 'retain');
    assert.equal(readFileSync(join(path, file), 'utf8'), original);
    rmSync(extra);
    await decide(stale, 'reject');
    const envFile = join(dir, 'environment.json');
    const sourceConfig = readFileSync(envFile);
    const changed = await prepare('apply');
    writeFileSync(envFile, Buffer.concat([sourceConfig, Buffer.from('\n')]));
    await assert.rejects(() => decide(changed));
    assert.equal(readFileSync(join(path, file), 'utf8'), original);
    writeFileSync(envFile, sourceConfig);
    await decide(changed, 'reject');
    const first = await prepare('apply');
    const key = randomUUID();
    if (interruptDelivery) assert.equal((await interrupt(first, key)).state, 'applied');
    else assert.equal((await decide(first, 'approve', key)).state, 'applied');
    assert.equal((await decide(first, 'approve', key)).state, 'applied');
    assert.equal(readFileSync(join(path, file), 'utf8'), original.replace('a-b', 'a+b'));
    if (multi)
      assert.equal(
        readFileSync(join(path, secondFile), 'utf8'),
        secondOriginal.replace('add(a,b)' + surcharge, 'add(a,b)'),
      );
    const undo = await prepare('undo');
    client.close();
    await daemon.close();
    daemon = await startDaemon(root);
    client = await connect({ root, start: false });
    assert.equal((await inspect(first)).state, 'applied');
    assert.equal(
      (interruptDelivery ? await interrupt(undo, randomUUID()) : await decide(undo)).state,
      'restored',
    );
    assert.equal(readFileSync(join(path, file), 'utf8'), original);
    if (multi) assert.equal(readFileSync(join(path, secondFile), 'utf8'), secondOriginal);
    const again = await prepare('apply');
    if (live) assert.equal((await decide(again)).state, 'applied');
    else {
      // Only this isolated, disposable product directory gets a one-shot failure in the settlement.
      const reopen = async (sql) => {
        client.close();
        await daemon.close();
        const db = new DatabaseSync(join(dir, 'product.sqlite'));
        try {
          db.exec(sql);
        } finally {
          db.close();
        }
        daemon = await startDaemon(root);
        client = await connect({ root, start: false });
      };
      await reopen(
        "CREATE TRIGGER fail_settle BEFORE INSERT ON records WHEN NEW.kind='applied' BEGIN SELECT RAISE(ABORT,'cut'); END",
      );
      assert.equal((await decide(again)).state, 'review');
      assert.equal(readFileSync(join(path, file), 'utf8'), original.replace('a-b', 'a+b'));
      await reopen('DROP TRIGGER fail_settle');
      assert.equal((await inspect(again)).state, 'review');
      await assert.rejects(() => prepare('commit'));
      writeFileSync(extra, 'changed', { flag: 'wx' });
      await assert.rejects(() => decide(again, 'resolve'));
      rmSync(extra);
      const resolution = randomUUID();
      assert.equal((await decide(again, 'resolve', resolution)).state, 'applied');
      assert.equal((await decide(again, 'resolve', resolution)).state, 'applied');
    }
    let commit = false;
    if (pin) {
      const index = join(path, '.git', 'index');
      const priorIndex = readFileSync(index);
      git('add', '--', file);
      await assert.rejects(() => prepare('commit'));
      assert.equal(git('diff', '--cached', '--name-only'), file);
      writeFileSync(index, priorIndex);
      const request = await prepare('commit');
      assert.equal(request.parent, parent);
      assert.equal(request.branch, branch);
      const sent = interruptDelivery ? await interrupt(request, randomUUID()) : await decide(request);
      assert.equal(sent.state, 'committed');
      assert.equal(git('rev-parse', 'HEAD'), sent.commit);
      assert.equal(git('rev-parse', 'HEAD^'), parent);
      assert.equal(git('status', '--porcelain'), '');
      for (const f of ['%an <%ae>', '%cn <%ce>'])
        assert(git('show', '-s', '--format=' + f, 'HEAD') === pin.name + ' <' + pin.email + '>');
      git('fsck', '--no-dangling');
      await assert.rejects(() => prepare('undo'));
      const propose = () => action({ action: 'publish', run: run.id, key: randomUUID() });
      await assert.rejects(propose);
      writeFileSync(
        join(dir, 'publish.json'),
        JSON.stringify({
          project,
          branch,
          github: 'https://github.com/synthetic/fixture.git',
          gitee: 'https://gitee.com/synthetic/fixture.git',
          ...labRemote?.config,
        }),
        { mode: 0o600 },
      );
      const intent = await propose();
      assert.equal(intent.spec.expected, parent);
      assert.equal(intent.spec.candidate, sent.commit);
      assert.equal((await decide(intent, 'withdraw')).state, 'withdrawn');
      const reissued = await propose();
      assert.notEqual(reissued.id, intent.id);
      assert.notEqual(reissued.digest, intent.digest);
      await assert.rejects(() => decide(intent, 'send'));
      if (labRemote) await labRemote.verify(parent, sent.commit, () => decide(reissued, 'send'));
      else assert.equal((await decide(reissued, 'withdraw')).state, 'withdrawn');
      commit = true;
    }
    console.log(
      JSON.stringify({
        os: process.platform,
        filesChanged: review.changes.length,
        delivery: 'apply-restart-undo-reapply',
        lostSettlementRecovered: !live,
        unrelatedChangeRejected: true,
        stagedIndexRejected: !!pin,
        publication: labRemote ? 'published' : pin ? 'withdrawn' : 'disabled',
        commit,
        isolated: true,
      }),
    );
    if (live) {
      const current = await client.projects.open({ path });
      const summary = await current.conversations.create({ title: 'Synthetic evidence' });
      const facts = JSON.stringify({
        workers: workers.length,
        tests: review.tests.map((t) => t.status),
        delivery: 'applied',
        commit,
      });
      const request = await summary.submit({
        mode: 'ask',
        text:
          'Summarize in one English sentence, mention both failed and passed tests. Synthetic facts: ' +
          facts,
        requestKey: 'summary',
      });
      assert.equal((await request.result()).state, 'approval');
      const [ask] = await current.approvals();
      assert.equal(ask.run, request.id);
      assert.equal(ask.scope.endpoint, go.base);
      assert(ask.scope.prompt.includes(facts));
      const reservation = ledger.reserve({ requests: 1, tokens: 16384, cost: 16384 });
      await current.decide(request.id, ask.revision, 'approve');
      const answer = await request.result(AbortSignal.timeout(65000));
      const total = await client.call('usage.get', { project });
      const delta = Object.fromEntries(
        ['tokens', 'cost', 'requests', 'reserved', 'unknown'].map((k) => [k, total[k] - usage[k]]),
      );
      if (delta.requests) ledger.settle(reservation, delta);
      assert.equal(answer.state, 'completed');
      assert(/fail/i.test(answer.answer) && /pass/i.test(answer.answer));
      console.log(JSON.stringify({ summary: 'verified', delta, phase: ledger.totals() }));
    }
  } catch (e) {
    if (keyboardTrial) {
      preserveForReview = true;
      keyboardTrial.report = await keyboardTrial.keyboardFailure(keyboardTrial, step, e, observation);
      keyboardTrial.saved = keyboardTrial.saveKeyboardFailure(tmp, keyboardTrial.report);
    } else if (webTrial) console.error(JSON.stringify({ stage: step, retain: preserveForReview }));
    throw e;
  } finally {
    handoff?.restore();
    link?.restore?.();
    client?.close();
    await daemon?.close();
    extension?.close();
    if (server.listening) {
      server.closeAllConnections();
      server.close();
    }
    if (daemon) await delay(30);
    if (preserveForReview === 'expected')
      console.error('Expected review. Keep the private fixture for reconciliation:', tmp);
    else if (preserveForReview) {
      if (!keyboardTrial)
        console.error('Incomplete Web test. Keep the private fixture for reconciliation:', tmp);
    } else rmSync(tmp, { recursive: true, maxRetries: 5, force: true });
  }
}
try {
  if (e20 && live) e20.checkAccount(go, (await import('@omnioperator/rt-providers')).go, ledger);
  await lab(1);
} catch (error) {
  if (!keyboardTrial) throw error;
  process.exitCode = 1;
  const report = keyboardTrial.report ?? (await keyboardTrial.keyboardFailure(keyboardTrial, 'other', error));
  const saved = keyboardTrial.saved ?? keyboardTrial.saveKeyboardFailure(keyboardTrial.tmp, report);
  console.log(JSON.stringify({ ...report, saved }));
} finally {
  ledger?.close();
}
