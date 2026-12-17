// Offline F-C only. Pause the first VZ child after the authenticated reader
// starts. The original build and all later connections run unmodified.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const sha = (data) => createHash('sha256').update(data).digest('hex');
const base = import.meta.dirname;
assert.match(base, /^\/tmp\/web-handoff\.[a-zA-Z0-9]{10}$/);
const owner = fs.lstatSync(base);
assert(fs.realpathSync(base) === base && owner.uid === process.getuid() && !(owner.mode & 0o077));
assert(process.platform === 'linux' && process.arch === 'arm64' && process.getuid() > 0);
const kit = join(homedir(), 'omnicode-v2'),
  m = fs.readFileSync(join(kit, 'manifest.json'));
const [phase, expected] = process.argv.slice(2);
assert.equal(phase, 'qualification');
assert.equal(sha(m), expected);
assert.equal(process.execPath, join(kit, 'bin/node'));
const name = 'lib/node_modules/@omnioperator/product-host/dist/guest.js';
const url = pathToFileURL(join(kit, name)).href;
let begin, wait, first;
const received = [];
export async function slow(ready) {
  assert(!begin && ready?.type === 'build-ready');
  begin = performance.now();
  await new Promise((resolve) => setTimeout(resolve, 6532));
  wait = performance.now() - begin;
}
export function observed() {
  if (begin && !first) received.push(Math.round(performance.now() - begin));
}
export function model() {
  if (first) return;
  first = performance.now();
  fs.writeFileSync(
    join(base, 'observed.json'),
    JSON.stringify({ delay: Math.round(wait), received, first: Math.round(first - begin) }),
    { flag: 'wx', mode: 0o600, flush: true },
  );
}
registerHooks({
  load(id, context, next) {
    const result = next(id, context);
    if (id !== url) return result;
    const src = Buffer.from(result.source);
    assert.equal(sha(src), JSON.parse(m).files[name]);
    let code = src.toString();
    for (const [find, insert] of [
      ['const answer = await build(', 'await slow(ready);'],
      ['deadline = Date.now() + 5000;\n                continue;', 'observed();'],
      ["wire.send({ type: 'model', req });", 'model();'],
    ]) {
      const parts = code.split(find);
      assert.equal(parts.length, 2);
      code = parts[0] + insert + find + parts[1];
    }
    return {
      ...result,
      source: 'import {slow,observed,model} from ' + JSON.stringify(import.meta.url) + ';\n' + code,
    };
  },
});
void import(url);
