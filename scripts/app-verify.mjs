import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { checkFile, keyPin, readCandidate } from '../interfaces/app/src/candidate.ts';

const { values: opts } = parseArgs({
  options: {
    directory: { type: 'string' },
    pin: { type: 'string' },
    platform: { type: 'string' },
    'allow-test': { type: 'boolean' },
  },
});
assert(opts.directory && opts.pin, 'Provide --directory and an independently trusted --pin.');
const pem = readFileSync(join(opts.directory, 'candidate.pub'), 'utf8');
assert.equal(keyPin(pem), opts.pin, 'Untrusted signing key');
const platform = opts.platform ?? process.platform + '-' + process.arch;
const m = readCandidate(
  readFileSync(join(opts.directory, 'candidate.json'), 'utf8'),
  pem,
  platform,
  opts['allow-test'],
);
await checkFile(join(opts.directory, m.file), m);
console.log(
  JSON.stringify({ verified: true, platform, version: m.version, signing: m.signing, sha256: m.sha256 }),
);
