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
  amountHosts?: string[];
  amountReviews?: string[];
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
  amountObservation?: {
    mode: string;
    phase: string;
    error: string;
    exit: number;
    guestManifest: string;
    deliveryReached: boolean;
    retained: boolean;
    replayed: boolean;
    liveReport: boolean;
    cleanupVerified: boolean;
    stopConfirmed: boolean;
    matchedStops: number;
    matchedReceipts: number;
    bridgeLost: number;
    tickets: [string, string][];
    head: string;
    newCommits: number;
    identityMatched: boolean;
    indexMatched: boolean;
    clean: boolean;
    remote: boolean;
  };
  amountReview?: {
    mode: string;
    phase: string;
    replayed: boolean;
    retained: boolean;
    deliveryReached: boolean;
    stopConfirmed: boolean;
    guest: {
      manifest: string;
      matched: boolean;
      receipt: boolean;
      run: string;
      executionRef: boolean;
      types: Record<string, number>;
    };
    host: { run: string; originalBinding: boolean; types: Record<string, number> };
  };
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

const amountModes = ['commit', 'index', 'later', 'replace', 'undo', 'unrelated', 'window'];
type AmountGroup = {
  manifest: string;
  transport: string;
  guestManifest?: string;
  image: string;
  emptyBeforeAndAfter: boolean;
  runs: {
    platform: string;
    mode: string;
    candidate: string;
    finalReopens: number;
    externalModel: boolean;
    remote: boolean;
    tickets: [string, string][];
    conflictCheckedInBrowser: boolean;
    used: { unknown: number; reserved: number };
    checkpoints: { state: string; head: string; index: string; tree: string }[];
  }[];
};

// F-C is an optional, independently pinned set of trials. A bootable Linux
// archive alone says nothing about which host actually ran the browser.
function checkAmounts(
  label: string,
  pointer: Pointer,
  groups: Record<string, AmountGroup> | undefined,
  builds: Record<string, Build>,
  guests: Record<string, Guest>,
) {
  if (pointer.amountHosts === undefined && groups === undefined) return [];
  assert(groups && Array.isArray(pointer.amountHosts) && pointer.amountHosts.length > 0);
  assert.deepEqual(Object.keys(groups).sort(), pointer.amountHosts);
  const candidates = new Set<string>();
  const summary = pointer.amountHosts.map((host) => {
    const group = groups[host];
    const pin = builds[host];
    assert(group && pin && !pointer.unverifiedRuntimes?.includes(host));
    assert.equal(group.manifest, pin.manifestSha256);
    assert.match(group.image, /^sha256:[a-f0-9]{64}$/);
    assert.equal(group.emptyBeforeAndAfter, true);
    if (host.startsWith('linux-')) {
      assert.equal(group.transport, 'direct');
      assert.equal(group.guestManifest, undefined);
    } else {
      const guest = guests[host];
      assert(guest && guest.version === label && guest.transport);
      assert.equal(group.transport, guest.transport);
      assert.equal(group.guestManifest, guest.manifestSha256);
    }
    const modes = group.runs.map((run) => run.mode);
    assert.deepEqual(modes.toSorted(), amountModes);
    for (const run of group.runs) {
      assert.equal(run.platform, host);
      assert.match(run.candidate, /^[a-f0-9]{64}$/);
      candidates.add(run.candidate);
      assert.deepEqual(
        [run.finalReopens, run.externalModel, run.remote, run.used.unknown, run.used.reserved],
        [2, false, false, 0, 0],
      );
      const before = run.checkpoints[0];
      const after = run.checkpoints.at(-1);
      assert(before && after && before.state === 'original');
      for (const point of run.checkpoints) {
        assert.match(point.head, /^[a-f0-9]{40}$/);
        assert.match(point.index, /^[a-f0-9]{64}$/);
        assert.match(point.tree, /^[a-f0-9]{64}$/);
      }
      assert.deepEqual(run.checkpoints.at(-2), after);
      const committed = run.mode === 'commit';
      const restored = run.mode === 'undo' || run.mode === 'window';
      const written = committed || restored || run.mode === 'later';
      const tickets = [['apply', written ? 'applied' : 'rejected']];
      if (run.mode === 'window') tickets.push(...Array(9).fill(['undo', 'rejected']));
      if (written)
        tickets.push(committed ? ['commit', 'committed'] : ['undo', restored ? 'restored' : 'rejected']);
      assert.deepEqual(run.tickets, tickets);
      assert.equal(run.conflictCheckedInBrowser, !written || run.mode === 'later');
      assert.equal(
        run.checkpoints.some((point) => point.state === 'applied'),
        written,
      );
      assert.equal(after.state, committed ? 'committed' : restored ? 'restored' : run.mode);
      assert.equal(before.head !== after.head, committed);
      assert.equal(before.index !== after.index, committed || run.mode === 'index');
      assert.equal(before.tree !== after.tree, committed || ['unrelated', 'later'].includes(run.mode));
    }
    return { host, transport: group.transport, modes };
  });
  assert.equal(candidates.size, 1, 'Different F-C candidates');
  return summary;
}

export function checkRecord(label: string, pointer: Pointer, bytes: Buffer, index: CandidateIndex) {
  assert.equal(pointer.record, `web-${label.toLowerCase()}.json`);
  assert.equal(digest(bytes), pointer.sha256, 'Candidate report digest mismatch');
  const evidence = JSON.parse(bytes.toString('utf8')) as {
    source: string;
    status: string;
    platforms: Record<string, Result>;
    guestExecution?: Record<string, Guest>;
    amounts?: Record<string, AmountGroup>;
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
  const amounts = checkAmounts(label, pointer, evidence.amounts, builds, guests);
  const interruptedAmounts = [];
  for (const host of targets) {
    const review = evidence.platforms[host]?.amountReview;
    const observation = evidence.platforms[host]?.amountObservation;
    if (!review && !observation) continue;
    const guest = guests[host];
    assert(guest && guest.version === label && guest.transport);
    assert(!evidence.amounts?.[host], 'Interrupted F-C trial counted as passed');
    // The observer can fail after both tickets settled. Never infer a missing
    // stop from a timeout or a complete live trial from a cold receipt.
    if (observation) {
      assert(!review && host === 'win32-x64' && guest.transport === 'wsl2');
      const { mode, phase } = observation;
      assert(mode === 'commit' && phase === 'post-delivery');
      assert(observation.error === 'ETIMEDOUT' && observation.exit === 1);
      assert.equal(observation.guestManifest, guest.manifestSha256);
      assert(observation.deliveryReached === true && observation.retained === true);
      assert.equal(observation.replayed, false);
      assert.equal(observation.liveReport, false);
      assert.equal(observation.cleanupVerified, false);
      assert.equal(observation.stopConfirmed, true);
      assert.equal(observation.matchedStops, 4);
      assert.equal(observation.matchedReceipts, 4);
      assert.equal(observation.bridgeLost, 0);
      assert.deepEqual(observation.tickets, [
        ['apply', 'applied'],
        ['commit', 'committed'],
      ]);
      assert.match(observation.head, /^[a-f0-9]{40}$/);
      assert.equal(observation.newCommits, 1);
      assert(observation.indexMatched === true && observation.identityMatched === true);
      assert(observation.clean === true && observation.remote === false);
      interruptedAmounts.push({ host, transport: guest.transport, mode, phase, effect: 'committed' });
      continue;
    }
    assert(review && review.guest.matched === true);
    assert(amountModes.includes(review.mode));
    assert.equal(review.phase, 'build');
    assert.equal(review.replayed, false);
    assert.equal(review.retained, true);
    assert.equal(review.deliveryReached, false);
    assert.equal(review.guest.manifest, guest.manifestSha256);
    assert.equal(review.guest.run, 'running');
    assert.equal(review.guest.executionRef, true);
    assert.equal(review.guest.types['execution-ref'], 1);
    assert.equal(review.guest.types['execution-evidence'] ?? 0, 0);
    assert.equal(review.host.run, 'review');
    assert.equal(review.host.originalBinding, true);
    assert.equal(review.stopConfirmed, false);
    assert.equal(review.guest.receipt, false);
    assert.equal(review.host.types['bridge-intent'], 1);
    assert.equal(review.host.types['bridge-lost'], 1);
    for (const kind of ['bridge-stop', 'candidate', 'execution-evidence', 'ticket'])
      assert.equal(review.host.types[kind] ?? 0, 0);
    interruptedAmounts.push({ host, transport: guest.transport, mode: review.mode });
  }
  assert.deepEqual(
    interruptedAmounts.map((r) => r.host),
    pointer.amountReviews ?? [],
  );
  return {
    bridges,
    interruptedKeyboardTrials,
    unverifiedRuntimes,
    ...(amounts.length > 0 && { amounts }),
    ...(interruptedAmounts.length > 0 && { interruptedAmounts }),
  };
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
