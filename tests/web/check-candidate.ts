// Read the pins from the reviewing checkout. Never run or unpack the supplied artifacts.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const targets = ['darwin-arm64', 'linux-arm64', 'linux-x64', 'win32-x64'];
const n162 = JSON.parse(
  readFileSync(new URL('../../docs/acceptance/N162-close/packages.json', import.meta.url), 'utf8'),
) as Record<string, { archiveSha256: string }>;
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
type Pointer = {
  source: string;
  record: string;
  status: string;
  sha256: string;
  unverifiedRuntimes?: string[];
};
type Build = { source: string; manifestSha256: string; archiveSha256: string; web: string };
export type CandidateIndex = { builds: Record<string, Record<string, Build>> } & Record<
  `r${string}`,
  Pointer
>;
type Result = {
  kit: { platform: string; manifest: string; status: string; cleanup: string };
  web: { platform: string; build: string };
  upgrade?: { platform: string; archives: string[]; externalModel: boolean; checks: string[] };
  bridgeReview?: {
    guestManifest: string;
    guest: string;
    planned: string;
    width: number;
    build: string;
    stopConfirmed: boolean;
    deliveryCutReached: boolean;
    counts: Record<string, number>;
  };
};

type Guest = { version?: string; guest: string; manifestSha256: string; transport?: string };

export function checkRecord(label: string, pointer: Pointer, bytes: Buffer, index: CandidateIndex) {
  assert.equal(pointer.record, `web-${label.toLowerCase()}.json`);
  assert.equal(digest(bytes), pointer.sha256, 'Candidate report digest mismatch');
  const evidence = JSON.parse(bytes.toString('utf8')) as {
    source: string;
    status: string;
    platforms: Record<string, Result>;
    guestExecution?: Record<string, Guest>;
  };
  assert.match(pointer.source, /^[a-f0-9]{40}$/);
  assert.equal(evidence.source, pointer.source);
  assert.equal(evidence.status, pointer.status);
  const builds = index.builds[label];
  assert(builds);
  assert.deepEqual(Object.keys(builds).sort(), targets);
  assert.deepEqual(Object.keys(evidence.platforms).sort(), targets);
  assert.equal(new Set(Object.values(builds).map((b) => b.web)).size, 1);
  const unverifiedRuntimes = pointer.unverifiedRuntimes ?? [];
  if (pointer.status === 'local materials only') {
    assert(Array.isArray(unverifiedRuntimes) && unverifiedRuntimes.length > 0);
    assert.deepEqual(
      unverifiedRuntimes,
      targets.filter((t) => unverifiedRuntimes.includes(t)),
    );
  } else assert.equal(pointer.unverifiedRuntimes, undefined);
  for (const target of targets) {
    const build: Build | undefined = builds[target];
    const item: Result | undefined = evidence.platforms[target];
    assert(build && item);
    for (const hash of [build.web, build.archiveSha256, build.manifestSha256])
      assert.match(hash, /^[a-f0-9]{64}$/);
    assert.equal(build.source, evidence.source);
    if (unverifiedRuntimes.includes(target)) {
      // An unexecuted package cannot provide any self-test or cleanup result.
      assert.deepEqual(item, {
        platform: target,
        archiveSha256: build.archiveSha256,
        manifestSha256: build.manifestSha256,
        webBuild: build.web,
        runtime: 'not run',
      });
      assert(!Object.hasOwn(evidence.guestExecution ?? {}, target));
      continue;
    }
    assert.equal(item.kit.platform, target);
    assert.equal(item.kit.status, 'passed');
    assert.equal(item.kit.cleanup, 'passed');
    assert.equal(item.kit.manifest, build.manifestSha256);
    assert.equal(item.web.platform, target);
    assert.equal(item.web.build, build.web);
    if ('upgrade' in item) {
      const previous = `R${Number(label.slice(1)) - 1}`;
      const prior = index.builds[previous]?.[target];
      const base = n162[target];
      const upgrade = item.upgrade;
      assert(base && prior && upgrade, 'Missing upgrade evidence or predecessor');
      assert.equal(upgrade.platform, target);
      assert.equal(upgrade.externalModel, false);
      assert.deepEqual(
        upgrade.archives,
        [base.archiveSha256, prior.archiveSha256, build.archiveSha256],
        'Upgrade archives mismatch',
      );
      // Bind the SDK coexistence and rollback observations without fixing the total check count.
      assert(Array.isArray(upgrade.checks));
      assert(upgrade.checks.includes(`N162-SDK+${label}-web+${label}-host`));
      assert(upgrade.checks.includes(`${previous}-re-paired-page+matching-cold-copy`));
    }
  }
  // The independently self-tested Linux package need not be the package
  // installed on a bridge. Only R16 predates explicit guest versions.
  const guests = evidence.guestExecution ?? {};
  const bridges = [];
  for (const host of Object.keys(guests)) {
    assert(host === 'win32-x64' || host === 'darwin-arm64');
    const guest = guests[host];
    assert(guest);
    const version = guest.version ?? (label === 'R16' ? label : undefined);
    assert(version && /^R[1-9]\d*$/.test(version));
    const transport = host === 'win32-x64' ? 'wsl2' : 'vz';
    if (guest.transport !== undefined) assert.equal(guest.transport, transport);
    assert.equal(guest.guest, host === 'win32-x64' ? 'linux-x64' : 'linux-arm64');
    const pin = index.builds[version]?.[guest.guest];
    assert(pin && pin.manifestSha256 === guest.manifestSha256, 'Guest manifest mismatch');
    assert(version !== label || !unverifiedRuntimes.includes(guest.guest));
    bridges.push({ host, transport, version, sameVersion: label === version });
  }
  const interruptedKeyboardTrials = [];
  for (const host of targets) {
    const item = evidence.platforms[host];
    const review = item?.bridgeReview;
    if (!review) continue;
    const guest = guests[host];
    assert(guest?.transport && guest.transport === review.guest);
    assert.equal(review.guestManifest, guest.manifestSha256);
    assert.equal(review.build, 'review');
    assert.equal(review.stopConfirmed, false);
    assert.equal(review.counts['bridge-stop'], 0);
    assert.equal(review.deliveryCutReached, false);
    assert(review.planned === 'loss' || review.planned === 'keys');
    assert(review.width === 320 || review.width === 1420);
    assert(!Object.hasOwn(item, review.planned + '-' + review.width), 'Unresolved trial counted as passed');
    interruptedKeyboardTrials.push({ host, trial: review.planned, width: review.width });
  }
  return { bridges, interruptedKeyboardTrials, unverifiedRuntimes };
}

export function verifyCandidate(
  label: string,
  directory: string,
  index: CandidateIndex,
  materialsOnly = false,
) {
  assert.match(label, /^R[1-9]\d*$/);
  const key = label.toLowerCase() as `r${string}`;
  const pointer = index[key];
  const builds = index.builds[label];
  assert(pointer && builds, 'Candidate has no independent report');
  if (pointer.status === 'local materials only') {
    assert(materialsOnly, 'Unverified runtimes. Only --materials-only can compare archives.');
  } else assert.equal(pointer.status, 'local review only');
  const root = realpathSync(directory);
  function read(name: string, limit: number) {
    const file = join(root, name);
    const stat = lstatSync(file);
    assert(stat.isFile() && stat.nlink === 1 && stat.size <= limit, `Expected a regular file for ${name}`);
    return readFileSync(file);
  }
  const copy = JSON.parse(read('web-candidate.json', 4 << 20).toString('utf8')) as CandidateIndex;
  // Other candidate entries can be added to the repository after this directory was assembled.
  assert.deepEqual(copy[key], pointer, 'Candidate index report mismatch');
  assert.deepEqual(copy.builds[label], builds, 'Candidate index pins mismatch');
  const scope = checkRecord(label, pointer, read(`web-${key}.json`, 4 << 20), index);
  const archives = targets.map((target) => {
    const build: Build | undefined = builds[target];
    assert(build);
    const name = `omnicode-${target}${target === 'win32-x64' ? '.zip' : '.tar.gz'}`;
    return { name, sha256: build.archiveSha256 };
  });
  const sums = archives.map(({ sha256, name }) => `${sha256}  ${name}`).sort();
  const lines = read('SHA256SUMS', 4096).toString('utf8').split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  assert.deepEqual(lines.sort(), sums, 'SHA256SUMS mismatch');
  for (const { name, sha256 } of archives) {
    assert.equal(digest(read(name, 256 << 20)), sha256, `Archive digest mismatch for ${name}`);
  }
  return { label, ...pointer, materialsOnly, archives, ...scope };
}

if (import.meta.main) {
  const [label, directory, option] = process.argv.slice(2);
  assert(
    (process.argv.length === 4 || (process.argv.length === 5 && option === '--materials-only')) &&
      label &&
      directory,
    'Expected R<number> and a local candidate directory, optionally followed by --materials-only',
  );
  const index = JSON.parse(
    readFileSync(new URL('../../docs/acceptance/web-candidate.json', import.meta.url), 'utf8'),
  ) as CandidateIndex;
  console.log(
    JSON.stringify(verifyCandidate(label, directory, index, option === '--materials-only'), null, 2),
  );
}
