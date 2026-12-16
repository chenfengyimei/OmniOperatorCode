import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { type CandidateIndex, verifyCandidate } from './check-candidate.ts';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const targets = ['darwin-arm64', 'linux-arm64', 'linux-x64', 'win32-x64'];

function fixture(run: (root: string, index: CandidateIndex, sums: string) => void) {
  const root = mkdtempSync(join(tmpdir(), 'web-review-'));
  try {
    const source = 'a'.repeat(40);
    const status = 'local review only';
    const web = sha('workbench');
    const builds = Object.fromEntries(
      targets.map((platform) => [
        platform,
        {
          source,
          web,
          manifestSha256: sha(`kit-${platform}`),
          archiveSha256: sha(platform),
        },
      ]),
    );
    const platforms = Object.fromEntries(
      targets.map((platform) => [
        platform,
        {
          kit: { platform, manifest: sha(`kit-${platform}`), status: 'passed', cleanup: 'passed' },
          web: { platform, build: web },
          ...(platform === 'linux-x64' ? {} : { upgrade: { archives: [sha(platform)] } }),
        },
      ]),
    );
    const record = JSON.stringify({ source, status, platforms });
    const index = {
      builds: { R18: builds },
      r18: { source, status, record: 'web-r18.json', sha256: sha(record) },
    };
    const sums = targets
      .map((p) => {
        const filename = `omnicode-${p}${p === 'win32-x64' ? '.zip' : '.tar.gz'}`;
        writeFileSync(join(root, filename), p);
        return `${sha(p)}  ${filename}\n`;
      })
      .join('');
    writeFileSync(join(root, 'SHA256SUMS'), sums);
    writeFileSync(join(root, 'web-candidate.json'), JSON.stringify(index));
    writeFileSync(join(root, 'web-r18.json'), record);
    run(root, index, sums);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('N221 checks the four archives against independent pins without launching them', () => {
  fixture((root, index, sums) => {
    assert.equal(verifyCandidate('R18', root, index).status, 'local review only');
    assert.throws(() => verifyCandidate('R18/../R17', root, index));
    writeFileSync(join(root, 'SHA256SUMS'), sums.trim().split('\n').reverse().join('\r\n'));
    assert.equal(verifyCandidate('R18', root, index).archives.length, 4);
    writeFileSync(join(root, 'SHA256SUMS'), sums.slice(sums.indexOf('\n') + 1));
    assert.throws(() => verifyCandidate('R18', root, index), /SHA256SUMS/);
    writeFileSync(join(root, 'SHA256SUMS'), sums + sums);
    assert.throws(() => verifyCandidate('R18', root, index), /SHA256SUMS/);
    writeFileSync(join(root, 'SHA256SUMS'), sums);
    writeFileSync(join(root, 'omnicode-win32-x64.zip'), 'other');
    assert.throws(() => verifyCandidate('R18', root, index), /win32-x64/);
    const swapped = JSON.stringify(index).replace(sha('win32-x64'), sha('other'));
    writeFileSync(join(root, 'web-candidate.json'), swapped);
    writeFileSync(join(root, 'SHA256SUMS'), sums.replace(sha('win32-x64'), sha('other')));
    assert.throws(() => verifyCandidate('R18', root, index), /index/);
  });
});

test('N221 refuses blocked candidates and altered or missing reports', () => {
  fixture((root, index) => {
    const pointer = index['r18'];
    assert(pointer);
    const blocked = {
      ...index,
      r18: { ...pointer, status: 'local only - blocked by browser session persistence' },
    };
    assert.throws(() => verifyCandidate('R18', root, blocked), /local review only/);
    writeFileSync(join(root, 'web-r18.json'), '{}');
    assert.throws(() => verifyCandidate('R18', root, index), /digest/);
    rmSync(join(root, 'web-r18.json'));
    assert.throws(() => verifyCandidate('R18', root, index));
  });
});

test('N210 unexecuted runtimes require explicit materials-only verification and exact archive pins', () => {
  fixture((root, index) => {
    const pointer = index['r18'];
    const target = 'linux-x64';
    const pin = index.builds['R18']?.[target];
    assert(pointer && pin);
    const raw = readFileSync(join(root, pointer.record), 'utf8');
    const original = JSON.parse(raw);
    const status = 'local materials only';
    const manifest = {
      platform: target,
      archiveSha256: pin.archiveSha256,
      manifestSha256: pin.manifestSha256,
      webBuild: pin.web,
      runtime: 'not run',
    };
    const set = (item: unknown, missing = [target], flag = status) => {
      const updated = JSON.stringify({
        ...original,
        status: flag,
        platforms: { ...original.platforms, [target]: item },
      });
      index['r18'] = { ...pointer, status: flag, unverifiedRuntimes: missing, sha256: sha(updated) };
      writeFileSync(join(root, 'web-candidate.json'), JSON.stringify(index));
      writeFileSync(join(root, pointer.record), updated);
    };
    const materials = () => verifyCandidate('R18', root, index, true);
    set(manifest);
    assert.throws(() => verifyCandidate('R18', root, index));
    assert.deepEqual(materials().unverifiedRuntimes, [target]);
    assert.equal(materials().materialsOnly, true);
    set(original.platforms[target]);
    assert.throws(materials);
    set({ ...manifest, kit: original.platforms[target].kit });
    assert.throws(materials);
    set({ ...manifest, manifestSha256: sha('old') });
    assert.throws(materials);
    set({ ...manifest, archiveSha256: sha('wrong') });
    assert.throws(materials);
    set(manifest, []);
    assert.throws(materials);
    set(manifest, [target, target]);
    assert.throws(materials);
    set(manifest, [target], 'local review only');
    assert.throws(materials);
    set(manifest, [target], 'local only - blocked by browser session persistence');
    assert.throws(materials);
    set(manifest);
    writeFileSync(join(root, 'omnicode-linux-x64.tar.gz'), 'modified');
    assert.throws(materials, /Archive digest/);
  });
});
