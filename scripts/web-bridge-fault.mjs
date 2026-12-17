// Explicit N185/WF25 tests for disposable VZ and WSL2 pairs. The launcher relays the
// original sealed stream. No production fault flag or guest binary change.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { verifyKit } from './product-integrity.mjs';
import { attachProject } from './web-handoff.mjs';

const sha = (data) => createHash('sha256').update(data).digest('hex');
const docker = '/usr/bin/docker --host=unix:///var/run/docker.sock ';
export function linkCut(dir, tmp, stop) {
  const path = join(dir, 'bridge.json'),
    profile = JSON.parse(readFileSync(path, 'utf8'));
  const { program, launcher, home, instance } = profile;
  const windows = process.platform === 'win32';
  assert(process.platform === 'darwin' || (windows && stop && process.arch === 'x64'));
  if (windows) {
    assert.equal(program, join(process.env.SystemRoot, 'System32', 'wsl.exe'));
    assert.match(instance, /^omnicode-[a-f0-9]{12}$/);
    assert.equal(instance, process.env.OMNI_WEB_TEST_GUEST);
  } else {
    assert.equal(basename(program), 'limactl');
    assert.equal(process.env.LIMA_HOME, home);
    assert(/^[a-z][a-z0-9-]{0,30}$/.test(instance));
  }
  assert.equal(realpathSync(program), program);
  assert.equal(sha(readFileSync(program)), launcher);
  const bound = process.env.OMNI_WEB_TEST_ENGINE;
  assert(bound && /^[a-f0-9-]{36}$/.test(bound));
  const prefix = windows
    ? ['--distribution', instance, '--user', 'omnicode', '--cd', '/tmp', '--exec']
    : ['shell', '--workdir', '/tmp', instance, '--'];
  const guest = (args, input) =>
    execFileSync(program, [...prefix, ...args], {
      env: windows
        ? { SystemRoot: process.env.SystemRoot }
        : { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env.HOME, LIMA_HOME: home },
      windowsHide: true,
      input,
      encoding: 'utf8',
      timeout: 4500,
    }).trim();
  const inspect = (args) => guest(['/usr/bin/sg', 'docker', '-c', docker + args]);
  const empty = () => {
    assert(inspect("info -f '{{.ID}}'") === bound);
    return inspect('ps -aq') === '';
  };
  assert(empty(), 'Only an empty dedicated engine may be used');
  const shim = join(tmp, 'limactl'),
    sent = join(tmp, 'issued'),
    lost = join(tmp, 'link-lost'),
    calls = join(tmp, 'calls');
  if (windows) {
    assert.equal(guest(['/usr/bin/cat', '/proc/sys/kernel/random/boot_id']), profile.boot);
    for (const [file, expected] of [
      ['/etc/machine-id', profile.machine],
      ['/home/omnicode/omnicode-v2/manifest.json', profile.packageDigest],
      ['/home/omnicode/.omnicode-v2/bridge.key', sha(readFileSync(join(dir, 'bridge.key')))],
    ])
      assert(guest(['/usr/bin/sha256sum', file]).split(' ')[0] === expected, 'Guest identity mismatch');
  }
  const delayed = stop?.phase === 'qualification';
  const timing = stop?.phase === 'timing';
  const receiptCut = stop?.phase === 'receipt-cut';
  if (delayed) {
    assert(!windows && guest(['/bin/cat', '/proc/sys/kernel/random/boot_id']) === profile.boot);
    const guestHome = guest(['/usr/bin/printenv', 'HOME']);
    assert.match(guestHome, /^\/home\/[a-z_][a-z0-9_.-]*$/i);
    const manifest = guest(['/usr/bin/sha256sum', `${guestHome}/omnicode-v2/manifest.json`]);
    assert.equal(manifest.split(' ')[0], profile.packageDigest);
  }
  const handoff = stop && prepareProbe(stop, profile, guest, windows);
  let child;
  if (windows) {
    child = attachProject({ ...stop, tmp }, new URL('./web-wsl-handoff.mjs', import.meta.url).href, {
      calls,
      instance,
      program,
      phase: stop.phase,
      expected: profile.packageDigest,
      guest: handoff.dir,
      pin: handoff.pin,
    });
  } else {
    assert(!/\s/.test(process.execPath));
    // The only affected process is this fixture's own transport child. The
    // monitor reads the registered tool's process name, never project content.
    const script =
      '#!' +
      process.execPath +
      '\n' +
      [
        "const {spawn,execFileSync}=require('node:child_process'),fs=require('node:fs');",
        'const {program,sent,lost,calls,instance,docker}=' +
          JSON.stringify({ program, sent, lost, calls, instance, docker }) +
          ';',
        "fs.appendFileSync(calls,'1',{mode:0o600});",
        'const args=process.argv.slice(2);',
        handoff?.launch ?? '',
        "const proc=spawn(program,args,{stdio:'inherit'});",
        "proc.on('exit',code=>process.exit(code??86));",
        "proc.on('error',()=>process.exit(87));",
        ...(handoff
          ? []
          : [
              'if(!fs.existsSync(lost)) setInterval(()=>{',
              ' if(!fs.existsSync(sent)||fs.existsSync(lost))return;',
              " const query=(q)=>execFileSync(program,['shell','--workdir','/tmp',instance,'--','/usr/bin/sg','docker','-c',docker+q],{encoding:'utf8',timeout:1600,stdio:['ignore','pipe','ignore']}).trim();",
              ' try{',
              "  const id=query('ps -q --filter label=omni.attempt');",
              '  if(!/^[a-f0-9]{12}$/.test(id))return;',
              "  if(!query('top '+id+' -eo pid,args').includes('node packages/check/check.cjs'))return;",
              "  if(!proc.kill('SIGTERM'))process.exit(88);",
              "  fs.writeFileSync(lost,'confirmed',{mode:0o600,flag:'wx'});",
              ' }catch{ /* No match never counts as a cut. */ }',
              '},80);',
            ]),
      ].join('\n');
    writeFileSync(shim, script, { flag: 'wx', mode: 0o700 });
    writeFileSync(path, JSON.stringify({ ...profile, program: shim, launcher: sha(script) }), {
      mode: 0o600,
    });
  }
  return {
    transport: windows ? 'wsl2' : 'vz',
    restore: child?.restore,
    arm() {
      writeFileSync(sent, 'test', { flag: 'wx', mode: 0o600 });
    },
    async check() {
      child?.confirm();
      const observation = handoff?.observe();
      if (!handoff) assert.equal(readFileSync(lost, 'utf8'), 'confirmed');
      // F-C has two builds and two rechecks, each with a separate inspection.
      assert.equal(readFileSync(calls, 'utf8'), '11'.repeat(delayed || timing ? 4 : 1));
      if (receiptCut) {
        const { checkCutTrace } = await import('./web-wsl-handoff.mjs');
        observation.host = JSON.parse(readFileSync(calls + '.timing', 'utf8'));
        checkCutTrace(observation.host, observation.guest);
      } else if (timing) {
        const host = JSON.parse(readFileSync(calls + '.timing', 'utf8'));
        assert(host.some(([event]) => event === 'ready'));
        assert(host.some(([event]) => event === 'model'));
        assert.equal(host.filter(([event]) => event === 'exit-0').length, 8);
        assert.equal(host.filter(([event]) => event === 'committed').length, 4);
        assert.equal(host.filter(([event]) => event === 'receipt').length, 4);
        observation.host = host;
      }
      for (let i = 0; i < 12; i++) {
        if (empty()) return observation;
        await pause(250);
      }
      assert.fail('The test engine is not clear. Keep the profile for review.');
    },
  };
}

function prepareProbe({ kit, phase, pins }, { packageDigest: expected, instance }, guest, windows) {
  assert(!process.env.CI && !process.env.OPENCODE_GO_API_KEY);
  const delayed = phase === 'qualification';
  const timing = phase === 'timing' || phase === 'receipt-cut';
  const { id, m } = verifyKit(kit);
  assert.match(expected, /^[a-f0-9]{64}$/);
  if (delayed) {
    assert(!windows && m.platform === 'darwin-arm64');
    assert.deepEqual(pins, [id, expected]);
    const bridge = join(kit, 'lib/node_modules/@omnioperator/product-host/dist/bridge.js');
    assert(readFileSync(bridge, 'utf8').includes('buildReady: true'), 'Host predates early renewals');
  } else {
    assert((windows && timing) || ['before', 'after'].includes(phase));
    const { builds } = JSON.parse(
      readFileSync(new URL('../docs/acceptance/web-candidate.json', import.meta.url)),
    );
    const pair = Object.values(builds).find((row) => row[m.platform]?.manifestSha256 === id);
    assert.equal(pair?.[windows ? 'linux-x64' : 'linux-arm64']?.manifestSha256, expected);
  }
  const base = windows ? '/home/omnicode' : '/tmp';
  const dir = guest(['/usr/bin/mktemp', '-d', base + '/web-handoff.XXXXXXXXXX']);
  assert(dir.startsWith(base + '/') && /^web-handoff\.[a-zA-Z0-9]{10}$/.test(dir.slice(base.length + 1)));
  const source = timing
    ? './web-wsl-timing.mjs'
    : delayed
      ? './web-qualification-guest.mjs'
      : './web-handoff-guest.mjs';
  const code = readFileSync(new URL(source, import.meta.url), 'utf8');
  assert.equal(guest(['/usr/bin/tee', `${dir}/stop.mjs`], code), code.trim());
  return {
    dir,
    pin: m.files['lib/node_modules/@omnioperator/product-host/dist/bridge.js'],
    launch: windows ? undefined : vzEntry(dir, instance, phase, expected),
    observe() {
      const record = JSON.parse(guest(['/usr/bin/cat', `${dir}/observed.json`]));
      if (phase === 'receipt-cut') return { guest: record };
      if (timing) {
        for (const event of ['ready', 'probe', 'qualified', 'model', 'committed', 'exit-0'])
          assert(record.some(([name]) => name === event));
        return { guest: record };
      }
      if (delayed) {
        const { delay, received, first } = record;
        assert(Number.isSafeInteger(delay) && delay >= 6500 && Number.isSafeInteger(first) && first > delay);
        assert(Array.isArray(received) && received.length >= 7);
        let prior = 0;
        for (const ms of [...received, first]) {
          assert(Number.isSafeInteger(ms) && ms >= prior && ms - prior < 5000);
          prior = ms;
        }
        return { delay, received, first };
      }
      const committed = phase === 'after';
      assert.deepEqual(record, {
        phase,
        prior: committed ? 'cancelled' : 'running',
        handoffs: Number(committed),
        stopped: true,
        replacements: 0,
      });
      return record;
    },
  };
}

function vzEntry(dir, instance, phase, expected) {
  const first = `exec "$HOME/omnicode-v2/bin/node" ${dir}/stop.mjs ${phase} ${expected}`;
  // Only the first transport may use the private test entry. Inspection always uses the original kit.
  const entry =
    'exec "$HOME/omnicode-v2/bin/node" "$HOME/omnicode-v2/lib/node_modules/@omnioperator/product-host/dist/guest.js"';
  const expectedArgs = ['shell', '--workdir', '/tmp', instance, '--', '/usr/bin/sg', 'docker', '-c', entry];
  return [
    'const n=fs.statSync(calls).size;',
    `if(n>${phase === 'qualification' ? 8 : 2}||JSON.stringify(args)!==JSON.stringify(${JSON.stringify(expectedArgs)}))process.exit(89);`,
    `if(n===1)args[args.length-1]=${JSON.stringify(first)};`,
  ].join('\n');
}
