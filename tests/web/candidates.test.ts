import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';

import { type CandidateIndex, checkRecord } from './check-candidate.ts';

const directory = new URL('../../docs/acceptance/', import.meta.url);
const index = JSON.parse(readFileSync(new URL('web-candidate.json', directory), 'utf8')) as CandidateIndex;

test('N210 N221 local candidate evidence matches all four package pins', () => {
  const labels = Object.keys(index.builds).filter((k) => /^R\d+$/.test(k) && Number(k.slice(1)) >= 15);
  assert(['R15', 'R16', 'R17', 'R18'].every((label) => labels.includes(label)));
  for (const label of labels) {
    const key = label.toLowerCase() as `r${string}`;
    const pointer = index[key];
    assert(pointer);
    const bytes = readFileSync(new URL(`web-${key}.json`, directory));
    checkRecord(label, pointer, bytes, index);
  }
});

test('N221 rejects changed bytes, swapped records and a rehashed foreign manifest', () => {
  const old = index['r15'];
  const current = index['r16'];
  const build = index.builds['R16']?.['linux-arm64'];
  const other = index.builds['R15']?.['linux-arm64'];
  assert(old && current && build && other);
  const bytes = readFileSync(new URL('web-r16.json', directory));
  assert.throws(() => checkRecord('R16', current, Buffer.concat([bytes, Buffer.from('\n')]), index));
  assert.throws(() => checkRecord('R16', { ...current, record: old.record }, bytes, index));
  const changed = Buffer.from(bytes.toString('utf8').replace(build.manifestSha256, other.manifestSha256));
  const sha256 = createHash('sha256').update(changed).digest('hex');
  assert.notEqual(sha256, current.sha256);
  assert.throws(() => checkRecord('R16', { ...current, sha256 }, changed, index));
});

type Restore = {
  platform: string;
  build: string;
  finalFiles: { Session: number; Tabs: number };
  persisted: string[];
  mutations: number;
  modelRequests: number;
  cycles: { restored: boolean; revokedBeforeRestore: boolean; newGrantsBeforeConsent: number }[];
};

test('N205 keeps the R17 browser persistence failure separate from the repair', () => {
  const pointer = index['r17'];
  assert(pointer?.status.includes('blocked'));
  const { restore } = JSON.parse(readFileSync(new URL('web-r17.json', directory), 'utf8')) as {
    restore: { original: Record<string, Restore>; followUp: Record<string, Restore> };
  };
  for (const target of ['darwin-arm64', 'win32-x64']) {
    const old = restore.original[target];
    const repaired = restore.followUp[target];
    assert(old && repaired);
    assert.equal(old.build, index.builds['R17']?.[target]?.web);
    assert.notEqual(old.build, repaired.build);
    assert.deepEqual(old.persisted, ['Session/draft/utf16le', 'Tabs/draft/utf16le']);
    assert.deepEqual(repaired.persisted, []);
    for (const run of [old, repaired]) {
      assert.equal(run.mutations, 0);
      assert.equal(run.modelRequests, 0);
      assert.deepEqual(
        run.cycles.map((c) => c.revokedBeforeRestore),
        [false, true],
      );
      assert(run.cycles.every((c) => c.restored && c.newGrantsBeforeConsent === 0));
    }
  }
});

test('N205 N219 R18 uses the fixed bundle and the same candidate on each dedicated guest', () => {
  const { restore, guestExecution, supplement } = JSON.parse(
    readFileSync(new URL('web-r18.json', directory), 'utf8'),
  ) as {
    restore: Record<string, Restore>;
    guestExecution: Record<string, { guest: string; version: string; manifestSha256: string }>;
    supplement: Record<
      string,
      {
        handoffStop: { phase: string; handoffs: number; stopped: boolean; replacements: number };
        observations: {
          reopen: number;
          state: string;
          originalRun: boolean;
          verified: boolean;
          candidates: number;
          clean: boolean;
        }[];
        connections: number;
        originalIntents: number;
      }
    >;
  };
  for (const [host, guest] of [
    ['darwin-arm64', 'linux-arm64'],
    ['win32-x64', 'linux-x64'],
  ] as const) {
    const run = restore[host];
    const execution = guestExecution[host];
    assert(run && execution);
    assert.equal(execution.version, 'R18');
    assert.equal(execution.guest, guest);
    assert.equal(execution.manifestSha256, index.builds['R18']?.[guest]?.manifestSha256);
    assert.equal(run.platform, host);
    assert.equal(run.build, index.builds['R18']?.[host]?.web);
    assert.notEqual(run.build, index.builds['R17']?.[host]?.web);
    assert.deepEqual(run.persisted, []);
    assert(run.finalFiles.Session > 0 && run.finalFiles.Tabs > 0);
    assert.equal(run.modelRequests, 0);
    assert.equal(run.mutations, 0);
    assert.deepEqual(
      run.cycles.map((c) => c.revokedBeforeRestore),
      [false, true],
    );
    assert(run.cycles.every((c) => c.restored && c.newGrantsBeforeConsent === 0));
  }
  for (const phase of ['before', 'after']) {
    const cut = supplement[`commit-${phase}`];
    assert(cut);
    assert.equal(cut.handoffStop.phase, phase);
    assert.equal(cut.handoffStop.handoffs, Number(phase === 'after'));
    assert(cut.handoffStop.stopped && cut.handoffStop.replacements === 0);
    assert.equal(cut.connections, 2);
    assert.equal(cut.originalIntents, 3);
    assert.deepEqual(
      cut.observations.map((o) => o.reopen),
      [0, 1, 2],
    );
    assert(
      cut.observations.every(
        (o) => o.originalRun && o.state === 'review' && !o.verified && o.candidates === 0 && o.clean,
      ),
    );
  }
});
