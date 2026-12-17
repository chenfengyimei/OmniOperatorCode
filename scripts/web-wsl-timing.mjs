// First authenticated build of a disposable WSL trial. Never record message bodies.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const dir = import.meta.dirname;
assert.match(dir, /^\/home\/omnicode\/web-handoff\.[a-zA-Z0-9]{10}$/);
const owner = lstatSync(dir);
assert.equal(realpathSync(dir), dir);
assert(
  process.platform === 'linux' &&
    process.arch === 'x64' &&
    process.getuid() > 0 &&
    owner.uid === process.getuid() &&
    !(owner.mode & 0o077),
);
const kit = '/home/omnicode/omnicode-v2/';
const sha = (data) => createHash('sha256').update(data).digest('hex');
assert.equal(process.execPath, kit + 'bin/node');
const [phase, expected] = process.argv.slice(2);
assert(['timing', 'receipt-cut'].includes(phase));
const bytes = readFileSync(kit + 'manifest.json');
assert.equal(sha(bytes), expected);
const files = JSON.parse(bytes).files;
const prefix = 'lib/node_modules/@omnioperator/product-host/dist/';
const target = (file) => pathToFileURL(kit + prefix + file).href;
const times = [];
export function observe(event) {
  times.push([event, Math.round(performance.now())]);
}
process.once('exit', (code) => {
  observe('exit-' + code);
  writeFileSync(dir + '/observed.json', JSON.stringify(times), { mode: 0o600, flag: 'wx' });
});
const committed = "wire.send({ type: 'committed', id, binding });";
// Suppress just the final notification after the original signed receipt is flushed.
// The guest returns normally and closes the channel. Never stop a running worker.
const flushed = "writeFileSync(receipt, saved, { flag: 'wx', mode: 0o600, flush: true });";
const steps = {
  'guest.js': [
    ['wire.send(ready);', "{wire.send(ready);note('ready')}"],
    ["if (m['type'] === 'renew') {", "if (m['type'] === 'renew') { note('renew');"],
    ["wire.send({ type: 'model', req });", "note('model');wire.send({ type: 'model', req });"],
    phase === 'receipt-cut'
      ? [flushed + '\n        ' + committed, flushed + "note('receipt-cut');"]
      : [committed, committed + "note('committed');"],
  ],
  'engineering.js': [
    [
      'const probe = await openContainer(options);',
      "note('probe');const probe = await openContainer(options);",
    ],
    ["requireThat(probe.ok, 'UNAVAILABLE');", "requireThat(probe.ok, 'UNAVAILABLE');note('qualified');"],
  ],
};
registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    const file = Object.keys(steps).find((k) => target(k) === url);
    if (!file) return loaded;
    const raw = Buffer.from(loaded.source);
    assert.equal(sha(raw), files[prefix + file]);
    let source = raw.toString();
    for (const [needle, wrapped] of steps[file]) {
      const parts = source.split(needle);
      assert.equal(parts.length, 2);
      source = parts.join(wrapped);
    }
    return {
      ...loaded,
      source: 'import {observe as note} from ' + JSON.stringify(import.meta.url) + ';\n' + source,
    };
  },
});
void import(target('guest.js'));
