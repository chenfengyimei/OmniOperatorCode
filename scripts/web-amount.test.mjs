// No engine or program execution. Only the trusted F-C fixture defines the two allowed edits.
import assert from 'node:assert/strict';
import { amountMode, amounts } from './web-amount.mjs';
import { verifyFeedback } from './web-journey.mjs';

const flags = ['--web', '--intervene', '--inspect-governance', '--web-amount=undo', 'kit'];
assert.equal(amountMode(flags), 'undo');
assert.equal(amountMode(flags.map((s) => s.replace('undo', 'window'))), 'window');
for (const change of [
  '--live',
  '--web-extensions',
  '--web-amount=commit',
  '--web-cuts',
  '--manual',
  '--publish-lab',
  'other-kit',
])
  assert.throws(() => amountMode([...flags, change]));
assert.throws(() => amountMode(flags.slice(1)));
assert.throws(() => amountMode(flags.map((s) => s.replace('undo', 'unknown'))));
const initial = {
  'packages/amount/index.mjs': '  return refund ? cents : cents;\n',
  'packages/fees/index.mjs': '  return cents - fee;\r\n',
  'RATES.md': 'private',
  'amount.test.mjs': 'fixed',
};
const result = amounts(initial);
assert.deepEqual(result.fixed, {
  ...initial,
  'packages/amount/index.mjs': '  return refund ? -cents : cents;\n',
  'packages/fees/index.mjs': '  return cents + fee;\r\n',
});
assert.deepEqual(result.writable, ['packages/amount/index.mjs', 'packages/fees/index.mjs']);
assert.deepEqual(result.files, [...result.writable, 'amount.test.mjs']);
assert.throws(() =>
  amounts({ ...initial, 'packages/fees/index.mjs': 'ambiguous cents - fee + cents - fee' }),
);
assert.throws(() => amounts({ ...initial, 'packages/amount/index.mjs': 'missing return' }));
const change = { file: result.writable[0], line: 2, end: 2, side: 'candidate' };
const command = { text: 'Inspect this line', run: 'a-b-test', change };
const header =
  command.text + '\n\n[Diff reference ' + JSON.stringify({ run: command.run, ...change }) + ']\n';
for (const line of [
  'module.exports=(a,b)=>a+b;',
  '  return refund ? -120 : cents;\n',
  '  return cents + fee;\r\n',
]) {
  verifyFeedback(header + line, command, line);
  for (const altered of [
    line.trimEnd() + '\n\n',
    line + 'extra',
    line.replace('return', 'throw').replace('a+b', 'a-b'),
  ])
    assert.throws(() => verifyFeedback(header + altered, command, line));
  assert.throws(() => verifyFeedback(header + line, { ...command, change: { ...change, line: 1 } }, line));
}
console.log('F-C trial modes, pinned edits, read-only scope and line endings checked');
