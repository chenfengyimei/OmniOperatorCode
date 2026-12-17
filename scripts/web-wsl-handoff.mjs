// WF25, only in the dedicated Windows test project's first child.
// Keep the pinned launcher, all bwrap arguments and the original sealed channel.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const original = '/home/omnicode/omnicode-v2/lib/node_modules/@omnioperator/product-host/dist/guest.js';
let fixture;

export function entry(instance, program, settings = fixture) {
  const { calls, phase, expected, guest } = settings;
  assert.equal(instance, settings.instance);
  assert.equal(program, settings.program);
  assert.match(guest, /^\/home\/omnicode\/web-handoff\.[a-zA-Z0-9]{10}$/);
  assert.match(expected, /^[a-f0-9]{64}$/);
  assert(['before', 'after', 'timing'].includes(phase));
  appendFileSync(calls, '1', { mode: 0o600 });
  const n = statSync(calls).size;
  assert(n <= (phase === 'timing' ? 8 : 2), 'Unexpected additional bridge connection');
  return n === 1 ? [guest + '/stop.mjs', phase, expected] : [original];
}

// Only the verified guest entry argument can change, once. Fail closed on
// different code generation or a different set of entry points.
const times = [];
export function observe(event) {
  times.push([event, Math.round(performance.now())]);
}

export function instrument(source, timing = false) {
  if (timing) {
    for (const [needle, replacement] of [
      [
        'const child = launch(cfg);',
        "const child = launch(cfg); child.once('close',code=>note('exit-'+code));",
      ],
      [
        'const m = await wire.read();',
        "const m = await wire.read(); if(m.type==='build-ready')note('ready'); if(m.type==='model')note('model'); if(m.type==='committed')note('committed');",
      ],
      ['live, wire.send);', "live, frame=>{wire.send(frame);note('renew')});"],
      [
        'const response = await wire.read();',
        "const response = await wire.read(); if(response.type==='receipt')note('receipt');",
      ],
    ]) {
      const pieces = source.split(needle);
      assert.equal(pieces.length, 2, 'Unexpected host code');
      source = pieces.join(replacement);
    }
    source = 'import {observe as note} from ' + JSON.stringify(import.meta.url) + ';\n' + source;
  }
  const parts = source.split("'" + original + "'");
  assert.equal(parts.length, 2, 'Unexpected guest entry');
  return (
    'import {entry as observedGuest} from ' +
    JSON.stringify(import.meta.url) +
    ';\n' +
    parts.join('...observedGuest(instance,program)')
  );
}

export function install({ kit, root, tmp, pin, ...settings }) {
  assert(process.platform === 'win32' && process.arch === 'x64' && !fixture);
  assert.equal(process.argv[2], root);
  assert.equal(realpathSync(root), join(tmp, 'profile'));
  assert.equal(settings.calls, join(tmp, 'calls'));
  const file = pathToFileURL(join(kit, 'lib/node_modules/@omnioperator/product-host/dist/bridge.js')).href;
  fixture = settings;
  if (settings.phase === 'timing')
    process.once('exit', () =>
      writeFileSync(settings.calls + '.timing', JSON.stringify(times), { flag: 'wx', mode: 0o600 }),
    );
  registerHooks({
    load(url, context, next) {
      const content = next(url, context);
      if (url !== file) return content;
      const raw = Buffer.from(content.source);
      assert.equal(createHash('sha256').update(raw).digest('hex'), pin);
      return { ...content, source: instrument(raw.toString('utf8'), settings.phase === 'timing') };
    },
  });
}
