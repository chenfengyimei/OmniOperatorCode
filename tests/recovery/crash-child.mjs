// Only an isolated test process may terminate at these checkpoints.
import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { openContainer, openJournal } from '@omnioperator/sb-providers';
import { RecoveryLog } from '@omnioperator/sb-recovery';
import { unwrap, signal, hash } from '../sandbox/fixtures.ts';

const [directory, cut] = process.argv.slice(2);
const { attempt: a, policy: p, options } = JSON.parse(readFileSync(join(directory, 'input.json'), 'utf8'));
const checkpoint = (name) => {
  if (name === cut) {
    writeFileSync(join(directory, 'crashed'), name, { flush: true });
    process.kill(process.pid, 'SIGKILL');
  }
};
const driver = unwrap(openJournal(directory));
const log = unwrap(RecoveryLog.open(driver, a.bootId, Date.now));
const candidate = options ? unwrap(await openContainer(options)) : undefined;
const provider = candidate?.provider;
checkpoint('before-intent');
unwrap(log.begin(a, candidate?.identity ?? hash));
checkpoint('before-create');
const h = provider ? unwrap(await provider.create(a, p)) : undefined;
checkpoint('after-create');
unwrap(log.ready(a, candidate ? unwrap(candidate.resourceId(h)) : hash));
checkpoint('before-start');
unwrap(log.running(a));
checkpoint('after-intent');
let evidence;
if (provider) {
  const launched = provider.execute(h, signal);
  const wait = async (file) => {
    for (let i = 0; i < 200; i++) {
      if (existsSync(join(options.root, 'out', file))) return;
      await sleep(20);
    }
    throw Error('missing test effect');
  };
  if (cut === 'after-start' || cut === 'before-effect') {
    await wait('started');
    checkpoint(cut);
  }
  if (cut === 'after-effect') {
    await wait('effect');
    checkpoint(cut);
  }
  evidence = unwrap(await launched).evidence;
  if (evidence.status !== 'ok') throw Error('container fixture failed');
} else {
  checkpoint('after-start');
  checkpoint('before-effect');
  appendFileSync(join(directory, 'effect'), '1', { flush: true });
  checkpoint('after-effect');
  evidence = { attempt: a, status: 'ok', effect: 'applied', resultDigest: hash, stopped: false };
}
checkpoint('before-result');
unwrap(log.result(evidence));
checkpoint('after-result');
checkpoint('before-destroy');
const proof = provider ? unwrap(await provider.destroy(h)) : { ...evidence, stopped: true, stopDigest: hash };
checkpoint('after-destroy');
unwrap(log.stopped(proof));
checkpoint('after-release');
throw Error('unknown checkpoint');
