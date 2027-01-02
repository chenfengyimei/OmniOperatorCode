import assert from 'node:assert/strict';
import { test } from 'node:test';
import { developmentLimits, replaceExact, textDigest } from '@omnioperator/cp-core';
import { snapshotInput } from '@omnioperator/engineering-host/snapshot-v1';
import { candidateLimits, extendedCandidateLimits } from '@omnioperator/wb-contracts';
import {
  candidateBytes,
  candidateFileLimit,
  fitsCandidate,
  maxBuildFileBytes,
} from '../product/composition/dist/build-files.js';
import { proposal } from '../product/composition/dist/module-proposal.js';
import { moduleAction, moduleTools } from '../product/composition/dist/module-tools.js';

const file = 'src/orders.js';

test('the product and engineering host agree on the negotiated candidate limits', () => {
  const limits = { files: candidateFileLimit, fileBytes: maxBuildFileBytes, bytes: candidateBytes };
  assert.deepEqual(limits, extendedCandidateLimits);
  for (const [field, limit] of Object.entries(limits)) assert.equal(limit, developmentLimits[field]);
  const entries = Array.from({ length: limits.files }, (_, i) => [i + '.js', '']);
  assert(fitsCandidate(entries));
  assert(!fitsCandidate([...entries, ['extra.js', '']]));
  assert(fitsCandidate([[file, 'x'.repeat(candidateLimits.fileBytes + 1)]]));
  assert(!fitsCandidate([[file, '', 'extra']]));
});

test('snapshot bytes preserve escapes, line endings and pairs split at the chunk boundary', () => {
  const text = 'a'.repeat(65535) + '🌲' + '\\n"\\\r\n中文\u0001'.repeat(12000);
  const entries = [
    [file, text],
    ['empty.js', ''],
  ];
  assert(fitsCandidate(entries));
  assert.deepEqual(snapshotInput(entries), Buffer.from(JSON.stringify({ files: entries })));
});
const encode = (text) => JSON.stringify(text).slice(1, -1);
const code = 'module.exports = {\n  count: 12,\n  render() { return "订单"; }\n};';

function patch(text, before, after, local = true, path = file, max = 4096) {
  const raw = JSON.stringify({ summary: 'change', edits: [{ file: path, before, after }] });
  return proposal(
    raw,
    [file],
    [[file, text]],
    () => assert.fail('premature merge'),
    {
      before: max,
      after: max,
    },
    local,
  ).edits.get(file);
}

test('a module can initialize only a complete, observed and assigned empty source', () => {
  const member = { files: [file] };
  const seen = { file, callId: 'read', text: '', digest: textDigest('') };
  const args = { file, before: '', after: code, expected: 'observed' };
  const command = moduleAction('edit', args, member, seen, []);
  assert.deepEqual(command, { name: 'edit', args: patch('', '', code) });
  const field = { type: 'string', maxLength: 4096 };
  const cursor = { type: 'integer', maximum: 4096 };
  const request = {
    tools: ['read', 'edit'].map((name) => ({
      name,
      parameters: JSON.stringify({
        type: 'object',
        additionalProperties: false,
        properties: {
          file: field,
          before: field,
          after: field,
          expected: field,
          limit: cursor,
          offset: cursor,
        },
      }),
    })),
  };
  const schema = (page) =>
    JSON.parse(moduleTools(request, member, page, [], []).find((t) => t.name === 'edit').parameters)
      .properties.before;
  assert.deepEqual(schema(seen).enum, ['']);
  for (const page of [
    { ...seen, digest: textDigest('x') },
    { ...seen, offset: 1, next: 1, total: 1 },
    { ...seen, text: 'x' },
  ]) {
    assert.equal(schema(page).minLength, 1);
    assert.throws(() => moduleAction('edit', args, member, page, []), /DENIED/);
  }
  assert.throws(() => moduleAction('edit', args, member, undefined, []), /DENIED/);
  assert.throws(() => moduleAction('edit', args, { files: [] }, seen, [file]), /DENIED/);
  assert.throws(() => patch('x', '', code), /INVALID/);
});

test('a complete JSON spelling preserves line endings, literal backslashes and the pinned digest', () => {
  for (const eol of ['\n', '\r\n']) {
    const original = code.replace('订单', '订单\\n').replaceAll('\n', eol);
    const text = original + eol;
    for (const view of [original, text]) {
      const { file: path, ...edit } = patch(text, encode(view), encode(view.replace('12', '76')));
      assert.equal(edit.expected, textDigest(text));
      assert.equal(replaceExact(text, { path, ...edit }), text.replace('12', '76'));
      assert.throws(() => replaceExact(text + ' ', { path, ...edit }), /STALE/);
    }
  }
});

test('literal matches stay literal and ambiguous or partial fragments do not become whole-file edits', () => {
  const literal = 'prefix\\nbody';
  const text = 'const raw = "' + literal + '";\n';
  const changed = 'prefix\\nnew';
  const edit = patch(text, literal, changed);
  assert.equal(edit.before, literal);
  assert.equal(edit.after, changed);
  const before = encode(code);
  const after = before.replace('12', '76');
  for (const run of [
    () => patch(text + text, literal, changed),
    () => patch(code, before, after, false),
    () => patch('prefix\n' + code, before, after),
    () => patch(code, encode(code.slice(1)), after),
    () => patch(code, before, after.replace('render', 'draw')),
    () => patch(code, before, before.replace('订单', '金额')),
    () => patch(code, before, after.replace('76', '76\\n')),
    () => patch(code, before, after.replace('76', '\\u0037\\u0036')),
    () => patch(code, before, after + '"'),
  ])
    assert.throws(run, /AMBIGUOUS/);
  assert.throws(() => patch(code, before, after, true, 'other.js'), /DENIED/);
  assert.throws(() => patch(code, before, after, true, file, before.length - 1), /DENIED/);
});
