// Explicit N185 test for a disposable Mac/VZ pair only. The launcher relays the
// original sealed stream. No production fault flag or guest binary change.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { verifyKit } from './product-integrity.mjs';

const sha = (data) => createHash('sha256').update(data).digest('hex');
const docker = '/usr/bin/docker --host=unix:///var/run/docker.sock ';
export function linkCut(dir, tmp, stop) {
  const path = join(dir, 'bridge.json'),
    profile = JSON.parse(readFileSync(path, 'utf8'));
  const { program, launcher, home, instance } = profile;
  assert.equal(process.platform, 'darwin');
  assert.equal(realpathSync(program), program);
  assert.equal(basename(program), 'limactl');
  assert.equal(sha(readFileSync(program)), launcher);
  assert.equal(process.env.LIMA_HOME, home);
  assert(/^[a-z][a-z0-9-]{0,30}$/.test(instance));
  const bound = process.env.OMNI_WEB_TEST_ENGINE;
  assert(bound && /^[a-f0-9-]{36}$/.test(bound));
  const guest = (args, input) =>
    execFileSync(program, ['shell', '--workdir', '/tmp', instance, '--', ...args], {
      env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env.HOME, LIMA_HOME: home },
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
  assert(!/\s/.test(process.execPath));
  const handoff = stop && prepareStop(stop, profile, guest);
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
  writeFileSync(path, JSON.stringify({ ...profile, program: shim, launcher: sha(script) }), { mode: 0o600 });
  return {
    arm() {
      writeFileSync(sent, 'test', { flag: 'wx', mode: 0o600 });
    },
    async check() {
      const observation = handoff?.observe();
      if (!handoff) assert.equal(readFileSync(lost, 'utf8'), 'confirmed');
      assert.equal(readFileSync(calls, 'utf8'), '11', 'one original connection, one inspection');
      for (let i = 0; i < 12; i++) {
        if (empty()) return observation;
        await pause(250);
      }
      assert.fail('The test engine is not clear. Keep the profile for review.');
    },
  };
}

function prepareStop({ kit, phase }, { packageDigest: expected, instance }, guest) {
  assert(['before', 'after'].includes(phase) && !process.env.CI && !process.env.OPENCODE_GO_API_KEY);
  const { id } = verifyKit(kit);
  const { builds } = JSON.parse(
    readFileSync(new URL('../docs/acceptance/web-candidate.json', import.meta.url)),
  );
  const pins = Object.values(builds).find((row) => row['darwin-arm64']?.manifestSha256 === id);
  assert.match(expected, /^[a-f0-9]{64}$/);
  assert.equal(pins?.['linux-arm64']?.manifestSha256, expected);
  const dir = guest(['/usr/bin/mktemp', '-d', '/tmp/web-handoff.XXXXXXXXXX']);
  assert.match(dir, /^\/tmp\/web-handoff\.[a-zA-Z0-9]{10}$/);
  const code = readFileSync(new URL('./web-handoff-guest.mjs', import.meta.url), 'utf8');
  assert.equal(guest(['/usr/bin/tee', `${dir}/stop.mjs`], code), code.trim());
  const first = `exec "$HOME/omnicode-v2/bin/node" ${dir}/stop.mjs ${phase} ${expected}`;
  // Only the first transport may use the private test entry. Inspection always uses the original kit.
  const entry =
    'exec "$HOME/omnicode-v2/bin/node" "$HOME/omnicode-v2/lib/node_modules/@omnioperator/product-host/dist/guest.js"';
  const expectedArgs = ['shell', '--workdir', '/tmp', instance, '--', '/usr/bin/sg', 'docker', '-c', entry];
  const launch = [
    'const n=fs.statSync(calls).size;',
    `if(n>2||JSON.stringify(args)!==JSON.stringify(${JSON.stringify(expectedArgs)}))process.exit(89);`,
    `if(n===1)args[args.length-1]=${JSON.stringify(first)};`,
  ].join('\n');
  return {
    launch,
    observe() {
      const record = JSON.parse(guest(['/usr/bin/cat', `${dir}/observed.json`]));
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
