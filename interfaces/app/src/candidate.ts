// Private installer contract shared by packaging, offline checks and the native updater.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';

const version = /^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/;
const digest = /^[a-f0-9]{64}$/;
export const targets = ['darwin-arm64', 'win32-x64', 'linux-x64', 'linux-arm64'];
export const manifestLimit = 16384;

export type Candidate = {
  format: 1;
  product: 'OmniOperatorCode';
  version: string;
  platform: string;
  electron: string;
  node: string;
  web: string;
  kit: string;
  signing: 'local-test' | 'release-key';
  file: string;
  bytes: number;
  sha256: string;
};

export function installerName(platform: string, value: string) {
  if (!targets.includes(platform) || !version.test(value)) throw Error('VERSION');
  const suffix = platform === 'win32-x64' ? 'exe' : platform === 'darwin-arm64' ? 'dmg' : 'AppImage';
  return 'OmniOperatorCode-' + value + '-' + platform + '.' + suffix;
}

export function keyPin(pem: string) {
  return createHash('sha256').update(pem).digest('hex');
}

export function readCandidate(text: string, pem: string, platform: string, allowTest = false): Candidate {
  if (Buffer.byteLength(text) > manifestLimit) throw Error('INVALID');
  const envelope = JSON.parse(text);
  const key = createPublicKey(pem);
  const m: Candidate = envelope?.manifest;
  if (
    !m ||
    typeof envelope.signature !== 'string' ||
    !/^[A-Za-z0-9+/]{86}==$/.test(envelope.signature) ||
    Object.keys(envelope).length !== 2 ||
    key.asymmetricKeyType !== 'ed25519' ||
    !verify(null, Buffer.from(JSON.stringify(m)), key, Buffer.from(envelope.signature, 'base64'))
  )
    throw Error('SIGNATURE');
  if (
    Object.keys(m).length !== 12 ||
    m.product !== 'OmniOperatorCode' ||
    m.format !== 1 ||
    m.platform !== platform ||
    m.node !== '24.16.0' ||
    ![m.version, m.electron].every((v) => typeof v === 'string' && version.test(v)) ||
    (m.signing !== 'release-key' && !(allowTest && m.signing === 'local-test')) ||
    m.file !== installerName(platform, m.version) ||
    !Number.isSafeInteger(m.bytes) ||
    m.bytes < 1 ||
    m.bytes > 4 * 1024 ** 3 ||
    ![m.kit, m.web, m.sha256].every((x) => typeof x === 'string' && digest.test(x))
  )
    throw Error('INVALID');
  return m;
}

export async function fileDigest(path: string) {
  const sha = createHash('sha256');
  for await (const chunk of createReadStream(path)) sha.update(chunk);
  return sha.digest('hex');
}

export async function checkFile(file: string, m: Candidate) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size !== m.bytes || (await fileDigest(file)) !== m.sha256)
    throw Error('INTEGRITY');
}

// This base comes from the signed application, never from the page or manifest.
export function updateFeed(raw: string) {
  const url = new URL(raw);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    url.href !== raw ||
    !raw.endsWith('/') ||
    raw.includes('?') ||
    raw.includes('#')
  )
    throw Error('SOURCE');
  return url.href;
}

export function newer(value: string, installed: string) {
  if (!version.test(value) || !version.test(installed)) throw Error('VERSION');
  const other = installed.split('.');
  for (const [i, part] of value.split('.').entries()) {
    const diff = Number(part) - Number(other[i]);
    if (diff !== 0) return diff > 0;
  }
  return false;
}
