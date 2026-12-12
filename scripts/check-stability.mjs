// Offline evidence reader. This does not run a workload or establish host authenticity.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { parseArgs } from 'node:util';
const { values } = parseArgs({ options: { log: { type: 'string' }, signature: { type: 'boolean' } } });
if (values.signature) {
  const files = ['scripts/sandbox-smoke.mjs'];
  for (const dir of ['sandbox', 'protocols']) {
    for (const f of readdirSync(dir, { recursive: true })) {
      const path = join(dir, f).split(sep).join('/');
      if (path.includes('/src/') && !path.includes('node_modules') && /\.(ts|json|mjs)$/.test(path))
        files.push(path);
    }
  }
  const hash = createHash('sha256');
  for (const path of files.sort()) hash.update(path).update('\0').update(readFileSync(path));
  console.log(JSON.stringify({ files: files.length, sha256: hash.digest('hex') }));
}
if (!values.log) {
  assert(values.signature, 'Expected --log <file> or --signature');
} else {
  const bytes = readFileSync(values.log);
  const rows = bytes
    .toString('utf8')
    .split(/\r?\n/)
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line));
  const ready = rows.shift();
  assert(
    ready?.event === 'ready' &&
      ready.long === true &&
      ready.backend === 'linux-container' &&
      ready.platform === 'linux',
    'Missing real long run',
  );
  assert.match(ready.image, /^sha256:[0-9a-f]{64}$/);
  assert.match(ready.identity, /^[0-9a-f]{64}$/);
  const start = Date.parse(ready.at);
  assert(Number.isFinite(start));
  const final = rows.at(-1);
  assert(
    final?.event === 'complete' &&
      final.residual === 0 &&
      Number.isFinite(final.seconds) &&
      final.seconds >= 28800,
    'Incomplete run',
  );
  assert(rows.length >= 13 && rows[10]?.event === 'series' && rows[10].perSecond > 0);
  let prev = ready.elapsedMs,
    completed = 0;
  for (const [i, row] of rows.entries()) {
    assert(Number.isSafeInteger(row.elapsedMs) && row.elapsedMs >= prev);
    assert(
      Math.abs(Date.parse(row.at) - start - (row.elapsedMs - ready.elapsedMs)) < 60000,
      'Timestamp drift',
    );
    assert(row.peak >= row.rss && row.rss > 0);
    assert(Number.isSafeInteger(row.completed) && row.completed >= completed);
    if (i < 10) {
      assert(row.event === 'cycles' && row.completed === (i + 1) * 100, 'Missing serial batch');
    } else if (i === 10) assert.equal(row.completed, 1000);
    else {
      assert(row === final || row.event === 'heartbeat', 'Unrecognized stage');
      assert(
        row.elapsedMs - prev <= 360000 &&
          (row.completed > completed || (row === final && row.elapsedMs - prev <= 5000)),
        'Heartbeat gap',
      );
    }
    for (const phase of ['prepare', 'create', 'execute', 'destroy']) {
      const samples = row.timings[phase];
      assert(Array.isArray(samples) && samples.length === 3 && samples.every(Number.isFinite));
      const [a, b, c] = samples;
      assert(0 <= a && a <= b && b <= c);
    }
    prev = row.elapsedMs;
    completed = row.completed;
  }
  assert(
    final.elapsedMs - ready.elapsedMs >= 28800000 &&
      Math.abs(final.elapsedMs - ready.elapsedMs - final.seconds * 1000) < 5000,
  );
  console.log(
    JSON.stringify({
      sha256: createHash('sha256').update(bytes).digest('hex'),
      identity: ready.identity,
      image: ready.image,
      heartbeats: rows.length - 12,
      completed,
      seconds: final.seconds,
      residual: final.residual,
    }),
  );
}
