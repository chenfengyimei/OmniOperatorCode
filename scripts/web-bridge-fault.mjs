// Explicit N185 test for a disposable Mac/VZ pair only. The launcher relays the
// original sealed stream. No production fault flag or guest binary change.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const sha = (data) => createHash('sha256').update(data).digest('hex');
const docker = '/usr/bin/docker --host=unix:///var/run/docker.sock ';
export function linkCut(dir, tmp) {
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
  const inspect = (args) =>
    execFileSync(
      program,
      ['shell', '--workdir', '/tmp', instance, '--', '/usr/bin/sg', 'docker', '-c', docker + args],
      {
        env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env.HOME, LIMA_HOME: home },
        encoding: 'utf8',
        timeout: 4500,
      },
    ).trim();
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
      "const proc=spawn(program,process.argv.slice(2),{stdio:'inherit'});",
      "proc.on('exit',code=>process.exit(code??86));",
      "proc.on('error',()=>process.exit(87));",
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
    ].join('\n');
  writeFileSync(shim, script, { flag: 'wx', mode: 0o700 });
  writeFileSync(path, JSON.stringify({ ...profile, program: shim, launcher: sha(script) }), { mode: 0o600 });
  return {
    arm() {
      writeFileSync(sent, 'test', { flag: 'wx', mode: 0o600 });
    },
    async check() {
      assert.equal(readFileSync(lost, 'utf8'), 'confirmed');
      assert.equal(readFileSync(calls, 'utf8'), '11', 'one original connection, one inspection');
      for (let i = 0; i < 12; i++) {
        if (empty()) return;
        await pause(250);
      }
      assert.fail('The test engine is not clear. Keep the profile for review.');
    },
  };
}
