// Explicit UI run in a synthetic project. Never part of offline verify.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { verifyKit } from './product-integrity.mjs';

const env = { ...process.env, OMNI_WEB_TEST_FORMS: '1' };
for (const k of [
  'OPENCODE_GO_API_KEY',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNICODE_HOME',
  'OMNI_CONTAINER_FIXTURE',
  'NODE_PATH',
  'NODE_OPTIONS',
])
  delete env[k];
const scenario = 'tests/product/collaboration.test.ts';
const args = process.argv.slice(2);
const restart = args[0] === '--restart';
delete env.OMNI_WEB_FORMS_RESTART;
if (restart) {
  args.shift();
  env.OMNI_WEB_FORMS_RESTART = '1';
}
const selector = restart ? 'via read-only pages' : 'via browser';
const runner = [resolve('node_modules/vitest/vitest.mjs'), 'run', scenario, '-t', selector];
const moz = args[0] === '--moz-firefox';
delete env.OMNI_WEB_FORMS_BIDI;
delete env.OMNI_WEB_FORMS_RESULT;
if (moz) {
  args.shift();
  assert(
    env.OMNI_WEB_BROWSER === 'firefox' && env.OMNI_WEB_EXECUTABLE,
    'Select the verified Firefox executable',
  );
  env.OMNI_WEB_FORMS_BIDI = '1';
}
const [label, directory] = args;
if (args.length === 0) {
  execFileSync(process.execPath, runner, { env, stdio: 'inherit' });
} else {
  assert(args.length === 2 && /^R[1-9]\d*$/.test(label), 'Expected R<number> and unpacked kit');
  const index = JSON.parse(readFileSync(new URL('../docs/acceptance/web-candidate.json', import.meta.url)));
  const platform = process.platform + '-' + process.arch;
  const pin = index.builds[label]?.[platform];
  const record = index[label.toLowerCase()];
  assert(pin && record && pin.source === record.source, 'Unknown candidate');
  assert(
    ['local review only', 'local materials only'].includes(record.status) &&
      !record.unverifiedRuntimes?.includes(platform) &&
      label !== 'R21',
    'Unavailable collaboration candidate',
  );
  const kit = realpathSync(directory);
  const { id } = verifyKit(kit);
  assert.equal(id, pin.manifestSha256, 'Wrong candidate manifest');
  const packages = join(kit, 'lib/node_modules/@omnioperator');
  const cli = join(packages, 'omnicode/dist');
  assert.equal(JSON.parse(readFileSync(join(cli, 'web/manifest.json'))).build, pin.web);
  // Reuse the owner scenario and its form driver verbatim. Keep all test tools
  // outside the kit and give this test root no fallback to workspace packages.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wb-forms-')));
  try {
    function mount(name, from) {
      const dest = join(root, name);
      mkdirSync(dirname(dest), { recursive: true });
      symlinkSync(realpathSync(from), dest, process.platform === 'win32' ? 'junction' : 'dir');
      assert.equal(realpathSync(dest), realpathSync(from));
    }
    for (const name of [
      scenario,
      'tests/product/fixture.ts',
      'tests/web/forms.ts',
      'tests/web/editor.ts',
      'tests/web/bidi.ts',
      'tests/web/publish-restart.ts',
    ]) {
      const file = join(root, name);
      mkdirSync(dirname(file), { recursive: true });
      copyFileSync(resolve(name), file);
    }
    for (const tool of ['vitest', 'playwright-core'])
      mount('node_modules/' + tool, resolve('node_modules', tool));
    // A symlink to the test helper resolves its imports beside the original
    // checkout. Give its copy only the dependencies from the verified kit.
    const helper = 'node_modules/@omnioperator/testing';
    cpSync(realpathSync(join(helper, 'dist')), join(root, helper, 'dist'), { recursive: true });
    copyFileSync(join(helper, 'package.json'), join(root, helper, 'package.json'));
    mount('node_modules/ajv', join(kit, 'lib/node_modules/ajv'));
    for (const name of [
      'protocols',
      'contracts',
      'composition',
      'product-daemon',
      'product-sdk',
      'web-gateway',
      'wb-contracts',
    ])
      mount('node_modules/@omnioperator/' + name, join(packages, name));
    mount('interfaces/cli/dist', cli);
    const output = join(root, 'results.json');
    if (moz || restart) env.OMNI_WEB_FORMS_RESULT = join(root, 'observation.json');
    try {
      execFileSync(
        join(kit, 'bin', process.platform === 'win32' ? 'node.exe' : 'node'),
        [...runner, '--reporter=json', '--outputFile=' + output],
        { cwd: root, env, stdio: 'pipe' },
      );
    } catch (failure) {
      // Browser exceptions may contain the original request. Only expose
      // the exit status, never the captured runner output or test profile.
      throw Error('Packaged collaboration scenario failed, exit ' + (failure.status ?? 'unknown'));
    }
    const result = JSON.parse(readFileSync(output));
    assert(result.success && result.numPassedTests === 1 && result.numFailedTests === 0);
    const [passed] = result.testResults.flatMap((suite) =>
      suite.assertionResults.filter((item) => item.status === 'passed'),
    );
    assert(passed?.fullName.endsWith(selector), 'Filtered out the browser scenario');
    let observation;
    if (restart) {
      const { before, source, readings } = JSON.parse(readFileSync(env.OMNI_WEB_FORMS_RESULT));
      assert.equal(readings.length, 2);
      assert.equal(source.lookups, 0);
      assert.equal(before.publications, 1);
      for (const [i, row] of readings.entries()) {
        assert.equal(row.generation, before.generation + i + 1);
        assert.equal(row.cursor, before.cursor);
        assert.equal(row.publications, 1);
        assert.equal(row.lookups, 1);
        assert.deepEqual(row.writes, []);
      }
      observation = { before, source, readings };
    } else if (moz) {
      const result = JSON.parse(readFileSync(env.OMNI_WEB_FORMS_RESULT));
      assert.match(result.browser, /^\d+(?:\.\d+)+$/);
      assert.equal(result.channel, 'moz-firefox');
      assert.deepEqual(result.checked, ['publish', 'intervene']);
      assert.equal(result.actions, 30);
      assert(Number.isSafeInteger(result.repeatedAndDenied) && result.repeatedAndDenied >= 0);
      assert(Number.isSafeInteger(result.responsesWithoutPostBody) && result.responsesWithoutPostBody >= 0);
      const { browser, channel, checked, actions, repeatedAndDenied, responsesWithoutPostBody } = result;
      observation = { browser, channel, checked, actions, repeatedAndDenied, responsesWithoutPostBody };
    }
    assert.equal(verifyKit(kit).id, id);
    console.log(
      JSON.stringify({
        label,
        platform,
        manifest: id,
        build: pin.web,
        passed: result.numPassedTests,
        filtered: result.numPendingTests,
        observation,
      }),
    );
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
