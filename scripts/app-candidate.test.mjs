import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, writeFile, rm, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  checkFile,
  fileDigest,
  installerName,
  readCandidate,
  targets,
} from '../interfaces/app/src/candidate.ts';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const pem = publicKey.export({ format: 'pem', type: 'spki' });
const signed = (manifest) =>
  JSON.stringify({
    manifest,
    signature: sign(null, Buffer.from(JSON.stringify(manifest)), privateKey).toString('base64'),
  });
function fixture(platform) {
  return {
    format: 1,
    product: 'OmniOperatorCode',
    platform,
    version: '1.2.3',
    electron: '45.8.2',
    node: '24.16.0',
    web: 'e'.repeat(64),
    kit: 'a'.repeat(64),
    signing: 'release-key',
    file: installerName(platform, '1.2.3'),
    bytes: 5,
    sha256: 'b'.repeat(64),
  };
}
for (const platform of targets)
  test('candidate binds target and version for ' + platform, () => {
    const m = fixture(platform);
    assert.deepEqual(readCandidate(signed(m), pem, platform), m);
    const local = signed({ ...m, signing: 'local-test' });
    assert.throws(() => readCandidate(local, pem, platform));
    assert.equal(readCandidate(local, pem, platform, true).signing, 'local-test');
    for (const bad of [
      { product: 'other' },
      { platform: 'other' },
      { version: '1.2' },
      { version: '2.0.0' },
      { node: '26.0.0' },
      { file: '../app.exe' },
      { bytes: -1 },
      { kit: 'none' },
      { address: 'https://invalid.invalid' },
    ])
      assert.throws(() => readCandidate(signed({ ...m, ...bad }), pem, platform, true));
    assert.throws(() => readCandidate(signed(m).replace(m.web, 'f'.repeat(64)), pem, platform), /SIGNATURE/);
    const wrong = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
    assert.throws(() => readCandidate(signed(m), wrong, platform), /SIGNATURE/);
  });
test('installer contents, size and private file are rechecked', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omni-installer-'));
  try {
    const m = fixture('linux-x64'),
      path = join(dir, m.file);
    await writeFile(path, '1test');
    m.sha256 = await fileDigest(path);
    await checkFile(path, m);
    await writeFile(path, '2test');
    await assert.rejects(checkFile(path, m), /INTEGRITY/);
    await writeFile(path, '1test');
    await link(path, join(dir, 'copy'));
    await assert.rejects(checkFile(path, m), /INTEGRITY/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
