import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { developmentLimits, replaceExact, textDigest } from '@omnioperator/cp-core';
import { snapshotInput } from '@omnioperator/engineering-host/snapshot-v1';
import { verifyCandidateState } from '../coding/host/dist/candidate-state.js';
// Pure codec and edit semantics only. No project or guest process is run.
import { applyExactEdit, readStateFile, stateChunks } from '../sandbox/providers/dist/development-guest.js';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'omni-state-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { dev, ino } = lstatSync(root);
  const id = dev + '/' + ino;
  return { root, id, input: join(root, 'candidate.json'), state: join(root, 'candidate-state.json') };
}

test('standalone guest and host agree on initialization and exact replacement', () => {
  for (const [original, before, after, expected] of [
    ['', '', 'export const name = "🌱";\r\n', 'export const name = "🌱";\n'],
    ['\uFEFFx\r\n', 'x', 'a\nb', '\uFEFFa\r\nb\r\n'],
    ['', '', ''],
    ['', '', '\r\n '],
    ['', '', '\uFEFFdata'],
    ['', '', '\ud800'],
    ['', '', 'x\0'],
    ['x', '', 'y'],
    ['\uFEFF', '', 'y'],
    ['aaa', 'aa', 'y'],
    ['', 'x', 'y'],
  ]) {
    for (const edit of [
      () => applyExactEdit(original, before, after),
      () => replaceExact(original, { path: 'app.js', expected: textDigest(original), before, after }),
    ]) {
      if (expected === undefined) assert.throws(edit);
      else assert.equal(edit(), expected);
    }
  }
});

test('pinned input and subsequent states preserve exact bytes across 64 KiB boundaries', (t) => {
  const { root, id, input, state } = fixture(t);
  const name = 'src/任务.js';
  const prefix = Buffer.byteLength('{"files":[[' + JSON.stringify(name) + ',"');
  const entries = [];
  for (const [i, marker] of ['🌳', '汉', '\\', '"', '\r\n', '\u0001', '\ufeff', ''].entries()) {
    for (let split = 0; split <= 6; split++) {
      const text = 'a'.repeat(65536 - prefix - split) + marker;
      const files = [
        [name, text],
        ['a.js', '[],"\\\n'],
      ];
      const bytes = snapshotInput(files);
      assert.deepEqual(bytes, Buffer.from(JSON.stringify({ files })));
      writeFileSync(input, bytes);
      assert.deepEqual(readStateFile(input, sha(bytes)), files);
    }
    entries.push([i + '.js', 'x'.repeat(65535) + '🌲' + marker]);
  }
  const spelling = [...stateChunks(entries)].join('');
  assert.equal(spelling, JSON.stringify({ files: entries }));
  writeFileSync(state, spelling);
  const digest = sha(spelling);
  assert.equal(verifyCandidateState(root, id, entries), digest);
  assert.equal(verifyCandidateState(root, id, digest), digest);
  assert.deepEqual(readStateFile(state, digest), entries);
  assert.throws(() => verifyCandidateState(root, 'wrong', digest));
  assert.throws(() => verifyCandidateState(root, id, entries.toReversed()));
  assert.throws(() => verifyCandidateState(root, id, sha('stale')));
  assert.throws(() => readStateFile(state, sha('stale')));
  for (const files of [
    [],
    [['a.js', '']],
    [
      ['a.js', '\ufeff文\n'],
      ['other.js', 'new'],
    ],
  ]) {
    const bytes = snapshotInput(files);
    writeFileSync(state, bytes);
    assert.deepEqual(readStateFile(state, sha(bytes)), files);
    assert.equal(verifyCandidateState(root, id, files), sha(bytes));
  }
});

test('reject invalid framing, duplicate paths, malformed UTF-8, binary content and stale output', (t) => {
  const { root, id, state } = fixture(t);
  const expected = [
    ['first.js', 'one'],
    ['next.js', 'two'],
  ];
  const [a, b] = expected.map((entry) => JSON.stringify(entry));
  const valid = JSON.stringify({ files: expected });
  const invalid = [
    ...[
      ',' + a + ',' + b,
      a + ',' + b + ',',
      a + ',,' + b,
      a + b,
      a + ',' + a,
      'null',
      '{}',
      '["a",["b"]]',
      '["a",0]',
      '["a","\\u0000"]',
      '["a","\\ud800"]',
      '["a","x","y"]',
      '["","x"]',
      '["a","\\x"]',
      JSON.stringify(['a'.repeat(4097), 'x']),
    ].map((fields) => '{"files":[' + fields + ']}'),
    valid.slice(0, -1),
    valid + 'x',
    valid.replace(']}', '],"extra":1}'),
    '',
    Buffer.concat([Buffer.from('{"files":[["a","'), Buffer.from([0xff]), Buffer.from('"]]}')]),
  ];
  for (const raw of invalid) {
    writeFileSync(state, raw);
    // Even with a matching input digest, malformed data must fail closed.
    assert.throws(() => readStateFile(state, sha(raw)));
    assert.throws(() => verifyCandidateState(root, id, expected));
  }
  for (const fields of [
    a,
    b + ',' + a,
    a + ',' + b + ',["extra.js","more"]',
    a + ',' + b.replace('two', 'changed'),
  ]) {
    const raw = '{"files":[' + fields + ']}';
    writeFileSync(state, raw);
    assert.throws(() => verifyCandidateState(root, id, expected));
    assert.throws(() => readStateFile(state, sha(valid)));
  }
});

test('new candidate count boundary is shared by the copied decoder and the host', (t) => {
  const { root, id, state } = fixture(t);
  const files = Array.from({ length: developmentLimits.files }, (_, i) => [i + '.js', '']);
  const raw = JSON.stringify({ files });
  writeFileSync(state, raw);
  assert.equal(readStateFile(state, sha(raw)).length, files.length);
  assert.equal(verifyCandidateState(root, id, files), sha(raw));
  files.push(['extra.js', '']);
  const overflow = JSON.stringify({ files });
  writeFileSync(state, overflow);
  assert.throws(() => readStateFile(state, sha(overflow)));
  assert.throws(() => verifyCandidateState(root, id, files));
});
