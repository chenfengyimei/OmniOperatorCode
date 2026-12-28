import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// A source archive has no Git history. Keep the original N17 digest as an
// independent check on every byte outside the reviewed maintenance changes.
// Only exact, zero-context replacement hunks are accepted. No fuzzy matching,
// external patch command, source writes or automatic baseline updates.
const changes = [
  ['ADR-322', '30aad6328f622916b3cfe580a66ef45ca9fef0a1defe0e8fa8f82b301962e3a0'],
  ['ADR-323', '07ee6be06890da5cda28da99b31e9da64fd844416cd96ff6027e22617b05bd00'],
] as const;

export function originalLines(current: string, diff: string) {
  const lines = current.split('\n');
  const parts = diff.split(/^@@ /m);
  assert.equal(parts.shift(), '');
  assert(parts.length);
  for (const part of parts.reverse()) {
    const [header, ...body] = part.split('\n');
    assert.equal(body.pop(), '');
    const range = /^-\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header ?? '');
    assert(range);
    const removed = Number(range[1] ?? 1);
    const added = Number(range[3] ?? 1);
    const start = Number(range[2]) - Number(added !== 0);
    assert(start >= 0 && start + added <= lines.length);
    assert.equal(body.length, removed + added);
    const prior = body.slice(0, removed).map((line) => {
      assert(line.startsWith('-'));
      return line.slice(1);
    });
    assert.deepEqual(
      body.slice(removed),
      lines.slice(start, start + added).map((line) => '+' + line),
    );
    lines.splice(start, added, ...prior);
  }
  return lines.join('\n');
}

export function reviewedSources(files: string[]) {
  const contents = new Map(files.map((file) => [file, readFileSync(file)]));
  for (const [adr, signature] of [...changes].reverse()) {
    const patch = readFileSync('tests/architecture/changes/' + adr + '.patch', 'utf8');
    assert.equal(createHash('sha256').update(patch).digest('hex'), signature, adr);
    const sections = patch.split(/^diff --git /m);
    assert.equal(sections.shift(), '');
    assert(sections.length);
    for (const section of sections) {
      const head =
        /^a\/(kernel\/(?:core|services)\/src\/[\w-]+\.ts) b\/\1\nindex [a-f0-9]{40}\.\.[a-f0-9]{40} 100644\n--- a\/\1\n\+\+\+ b\/\1\n/.exec(
          section,
        );
      assert(head?.[1], adr);
      const file = head[1];
      const current = contents.get(file);
      assert(current, file);
      contents.set(file, Buffer.from(originalLines(current.toString('utf8'), section.slice(head[0].length))));
    }
  }
  return contents;
}
