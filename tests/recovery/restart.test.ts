import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  readFileSync,
  writeFileSync,
  rmSync,
  mkdtempSync,
  realpathSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { ok } from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';
import { containerInspector, openJournal, type ContainerOptions } from '@omnioperator/sb-providers';
import { RecoveryLog } from '@omnioperator/sb-recovery';
import { fixtures, unwrap, hash } from '../sandbox/fixtures.js';
import { containers, enabled } from '../isolation/container-fixture.js';

const cuts = [
  'before-intent',
  'before-create',
  'after-create',
  'before-start',
  'after-intent',
  'after-start',
  'before-effect',
  'after-effect',
  'before-result',
  'after-result',
  'before-destroy',
  'after-destroy',
  'after-release',
];
const uncertain = new Set(['after-intent', 'after-start', 'before-effect', 'after-effect', 'before-result']);
function directory() {
  return realpathSync.native(mkdtempSync(join(tmpdir(), 'omni-restart-')));
}
function tally(path: string) {
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

async function trial(cut: string, linux: boolean) {
  const dir = directory(),
    bootId = 'boot' + randomBytes(8).toString('hex');
  const baseline = linux ? containers() : [];
  let options: ContainerOptions | undefined;
  const p = fixtures().sb03;
  const automatic = linux ? join(dir, 'pool', 'app', 'out', 'effect') : join(dir, 'effect');
  try {
    if (linux) {
      const pool = join(dir, 'pool'),
        root = join(pool, 'app');
      mkdirSync(pool);
      mkdirSync(root, { mode: 0o700 });
      mkdirSync(join(root, 'out'));
      const config = process.env['OMNI_CONTAINER_FIXTURE'];
      if (!config) throw Error('missing image');
      const image = JSON.parse(readFileSync(config, 'utf8')) as { image: string; executableDigest: string };
      const pauseBefore = ['before-effect', 'after-start'].includes(cut);
      writeFileSync(
        join(root, 'main.mjs'),
        `import fs from 'node:fs';
    fs.writeFileSync('out/started','1');
    if(${pauseBefore})await new Promise(r=>setTimeout(r,15000));
    fs.appendFileSync('out/effect','1',{flush:true});
    if(${cut === 'after-effect'})await new Promise(r=>setTimeout(r,15000));`,
      );
      options = { root, inputs: ['main.mjs'], bootId, targetId: 'root', spaceId: 'space', ...image };
      const { directoryPort } = await import('@omnioperator/sb-providers');
      const scratch = join(dir, 'scratch');
      mkdirSync(scratch);
      const port = unwrap(directoryPort({ pool, scratch, protectedPaths: [] }));
      const id = unwrap(port.observe('app', '.')).line.at(-1);
      if (!id) throw Error('missing physical identity');
      p.backendId = 'linux-container';
      p.mode = 'workspace-write';
      p.workspace = {
        targetId: 'root',
        identity: id,
        revision: 1,
        readable: ['.'],
        writable: ['out'],
        denied: [],
      };
      p.program = {
        executable: 'node',
        executableDigest: image.executableDigest,
        cwd: '.',
        args: ['main.mjs'],
        environment: [],
      };
      p.requirements.features.push('write');
    }
    const until = Date.now() + 30000;
    const a = {
      ...fixtures().sb01,
      backendId: p.backendId,
      bootId,
      policyDigest: unwrap(S.policyDigest(p)),
      until,
      deadline: until,
    };
    writeFileSync(join(dir, 'input.json'), JSON.stringify({ attempt: a, policy: p, options }));
    const child = spawnSync(process.execPath, [resolve('tests/recovery/crash-child.mjs'), dir, cut], {
      encoding: 'utf8',
      timeout: 20000,
    });
    expect(child.error).toBeUndefined();
    expect(tally(join(dir, 'crashed')), child.stderr).toBe(cut);
    expect(child.status).not.toBe(0);
    const expected = cuts.indexOf(cut) >= cuts.indexOf('after-effect') ? '1' : '';
    expect(tally(automatic)).toBe(expected);
    for (const boot of ['restart-one', 'restart-two']) {
      const db = unwrap(openJournal(dir));
      try {
        const log = unwrap(RecoveryLog.open(db, boot, Date.now));
        const inspector = options
          ? containerInspector({ ...options, bootId: boot })
          : {
              async stop(r: S.Registration) {
                return ok({ attempt: r.environment.attempt, stopDigest: hash });
              },
            };
        const decisions = unwrap(await log.recover(inspector));
        expect(
          decisions.filter((d) => d.state === 'held'),
          cut,
        ).toHaveLength(0);
        const recovered = unwrap(log.lookup(a));
        if (cut === 'before-intent') expect(recovered).toBeUndefined();
        else {
          expect(recovered?.evidence?.stopped).toBe(true);
          expect(recovered?.evidence?.effect).toBe(
            uncertain.has(cut) ? 'unknown' : expected ? 'applied' : 'none',
          );
          expect(log.begin({ ...a, bootId: boot }, hash).ok).toBe(false);
        }
        expect(log.pending().length).toBe(uncertain.has(cut) ? 1 : 0);
        if (uncertain.has(cut))
          expect(log.begin({ ...a, operationId: 'retry', bootId: boot, fence: 2 }, hash)).toMatchObject({
            error: { code: 'BLOCKED' },
          });
      } finally {
        db.close();
      }
      expect(tally(automatic)).toBe(expected);
      if (linux) expect(containers()).toEqual(baseline);
    }
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}
test.each(cuts)('two fresh journal owners after crash at %s', async (cut) => trial(cut, false), 30000);
test.skipIf(!enabled)(
  'Linux real crash windows with separate host, container and two recoveries',
  async () => {
    for (const cut of cuts) await trial(cut, true);
  },
  180000,
);
