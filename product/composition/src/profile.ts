import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { requireThat } from '@omnioperator/product-core';
import { exclusive } from '@omnioperator/product-store';
import {
  type PersonalProfile,
  type Preferences,
  personalProfile,
  preferences,
  type WebCommand,
} from '@omnioperator/wb-contracts';
import { checksum, restricted } from './link.js';

export function privateWrite(file: string, raw: string) {
  const tmp = file + '.' + randomUUID();
  try {
    writeFileSync(tmp, raw, { flag: 'wx', mode: 0o600, flush: true });
    renameSync(tmp, file);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      /* no private temporary file left */
    }
    throw error;
  }
}

const root = (directory: string) => dirname(dirname(directory));
export function profile(
  directory: string,
  command: Extract<WebCommand, { action: 'preferences' | 'setPreferences' }>,
) {
  const file = join(root(directory), 'preferences.json');
  function read(): Preferences {
    if (!lstatSync(file, { throwIfNoEntry: false }))
      return {
        revision: 0,
        mode: 'build',
        send: 'enter',
        theme: 'system',
        language: 'zh',
        compact: false,
        permission: 'ask',
        followUp: 'queue',
      };
    const raw: unknown = JSON.parse(restricted(file, 2048).toString('utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('INVALID');
    const value = preferences({
      followUp: 'queue',
      ...(raw as Record<string, unknown>),
      // WB 1.17 preference files predate the new-chat default. Preserve all
      // other saved choices and migrate only that missing field.
      permission: 'permission' in raw ? (raw as Record<string, unknown>)['permission'] : 'ask',
    });
    // Revision zero was written only by the old implicit default. An owner
    // who already saved an explicit Chat choice has a non-zero revision.
    return value.revision === 0 && value.mode === 'ask' ? { ...value, mode: 'build' } : value;
  }
  if (command.action === 'preferences') return read();
  const unlock = exclusive(file + '.lock');
  try {
    const { key: _, action: __, revision, ...rest } = command;
    const prior = read();
    requireThat(revision === prior.revision, 'CONFLICT');
    const next = preferences({
      followUp: prior.followUp ?? 'queue',
      ...rest,
      permission: Object.hasOwn(rest, 'permission')
        ? (rest as Record<string, unknown>)['permission']
        : prior.permission,
      revision: revision + 1,
    });
    privateWrite(file, JSON.stringify(next));
    return next;
  } finally {
    unlock();
  }
}

// Only signed direct work pages can read or update this profile. Photo
// bytes are bounded raw pixels, never an image decoder input on the host.
export function personal(
  directory: string,
  command: Extract<WebCommand, { action: 'personalProfile' | 'setPersonalProfile' }>,
) {
  const file = join(root(directory), 'personal-profile.json');
  function read(): PersonalProfile {
    if (!lstatSync(file, { throwIfNoEntry: false }))
      return { revision: 0, nickname: 'OmniCode', avatar: 'initials', photo: '' };
    return personalProfile(JSON.parse(restricted(file, 51200).toString('utf8')));
  }
  if (command.action === 'personalProfile') return read();
  const unlock = exclusive(file + '.lock');
  try {
    const { revision, nickname, avatar, photo } = command;
    requireThat(revision === read().revision, 'CONFLICT');
    const next = personalProfile({ revision: revision + 1, nickname: nickname.trim(), avatar, photo });
    privateWrite(file, JSON.stringify(next));
    return { revision: next.revision };
  } finally {
    unlock();
  }
}

// Repeated readiness projections often inspect the same large runtime many
// times per IPC call. Cache only the last verified file identity. The sandbox
// independently hashes the executable at the actual execution boundary.
let verified: string | undefined;
function verifiedRuntime(file: string, expected: string) {
  const stamp = () => {
    const st = lstatSync(file, { bigint: true });
    return JSON.stringify([
      file,
      expected,
      ...[st.dev, st.ino, st.birthtimeNs, st.ctimeNs, st.mtimeNs, st.size].map(String),
    ]);
  };
  const before = stamp();
  if (verified === before) return true;
  if (checksum(readFileSync(file)) !== expected || stamp() !== before) return false;
  verified = before;
  return true;
}

// Only the owner-side launcher creates this registration. Reading these
// non-secret metadata does not contact the guest or certify a working engine.
export function registeredEngine(directory: string) {
  const file = join(root(directory), 'build-engine.json');
  if (!lstatSync(file, { throwIfNoEntry: false })) return;
  const raw = restricted(file, 8192);
  const { path, manifest, bridge } = registration(raw);
  requireThat(realpathSync(path) === path, 'DENIED');
  const stat = lstatSync(path);
  requireThat(
    stat.isDirectory() &&
      (process.platform === 'win32' || (stat.uid === process.getuid?.() && !(stat.mode & 0o077))),
    'DENIED',
  );
  const data = restricted(join(path, 'fixture.json'), 4096);
  requireThat(checksum(data) === manifest, 'CONFLICT');
  const { kind, image, executableDigest } = JSON.parse(data.toString('utf8')) as {
    kind?: unknown;
    image?: unknown;
    executableDigest?: unknown;
  };
  requireThat(
    typeof image === 'string' &&
      /^sha256:[a-f0-9]{64}$/.test(image) &&
      typeof executableDigest === 'string' &&
      /^[a-f0-9]{64}$/.test(executableDigest),
    'INVALID',
  );
  requireThat(kind === undefined || kind === 'windows-powershell-v1', 'INVALID');
  if (kind === 'windows-powershell-v1') {
    requireThat(process.platform === 'win32' && process.arch === 'x64', 'UNAVAILABLE');
    const node = join(path, 'bin', 'node.exe');
    const nodeStat = lstatSync(node);
    requireThat(
      nodeStat.isFile() &&
        nodeStat.nlink === 1 &&
        realpathSync(node) === node &&
        verifiedRuntime(node, executableDigest),
      'CONFLICT',
    );
  } else if (process.platform !== 'linux') {
    requireThat(checksum(restricted(join(path, 'bridge.json'), 4096)) === bridge, 'CONFLICT');
  }
  const { automatic } = JSON.parse(raw.toString('utf8'));
  requireThat(
    automatic === undefined || (typeof automatic === 'string' && /^[a-f0-9]{64}$/.test(automatic)),
    'DENIED',
  );
  return {
    path,
    image,
    executableDigest,
    kind: kind === 'windows-powershell-v1' ? kind : undefined,
    stamp: checksum(raw),
    automatic: !!automatic,
    installation: (automatic ?? checksum(raw)) as string,
  };
}

// A native confirmation can move an unchanged automatic project from one
// specific registration to another. This receipt alone never grants a tool.
export function confirmedTransition(directory: string, installation: string, from: unknown, to: string) {
  if (process.platform !== 'win32' || process.arch !== 'x64' || typeof from !== 'string') return false;
  try {
    const receipt = JSON.parse(
      restricted(join(root(directory), 'build-transition.json'), 1024).toString('utf8'),
    );
    return receipt.installation === installation && receipt.from === from && receipt.to === to;
  } catch {
    return false;
  }
}

function registration(raw: Buffer) {
  const { path, manifest, bridge } = JSON.parse(raw.toString('utf8'));
  requireThat(typeof path === 'string' && isAbsolute(path), 'DENIED');
  return { path, manifest, bridge };
}
// Reserve the private installation even if it is offline. Opening it as a
// project would expose its private boot and credential files to indexing.
export function installationPath(root: string) {
  const file = join(root, 'build-engine.json');
  if (!lstatSync(file, { throwIfNoEntry: false })) return;
  return registration(restricted(file, 8192)).path;
}

function bootstrap(root: string) {
  const file = join(root, 'build-default.json');
  if (!lstatSync(file, { throwIfNoEntry: false })) return;
  const data = JSON.parse(restricted(file, 8192).toString('utf8')) as {
    path: string;
    at: number;
    state: 'installing' | 'checking' | 'review' | 'failed' | 'ready' | 'disabled';
  };
  requireThat(
    typeof data.path === 'string' &&
      isAbsolute(data.path) &&
      Number.isSafeInteger(data.at) &&
      ['installing', 'checking', 'review', 'failed', 'ready', 'disabled'].includes(data.state),
    'INVALID',
  );
  return data;
}
export function reservedInstallation(profile: string) {
  return bootstrap(profile)?.path;
}
export function defaultInstallation(directory: string) {
  const data = bootstrap(root(directory));
  if (
    data &&
    (data.state === 'checking' || data.state === 'installing') &&
    Date.now() - data.at > 30 * 60 * 1000
  )
    return 'review';
  return data?.state;
}
