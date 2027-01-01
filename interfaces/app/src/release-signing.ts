export type ReleasePlatform = 'darwin-arm64' | 'win32-x64' | 'linux-x64' | 'linux-arm64';

export type ReleaseSigningPreflight = {
  platform: ReleasePlatform;
  candidateKey: boolean;
  native: {
    kind: 'apple-developer-id-and-notarization' | 'windows-authenticode' | 'linux-distribution';
    configured: boolean;
    details: string;
  };
  releaseReady: boolean;
  blockers: readonly string[];
};

type Environment = Record<string, string | undefined>;

/**
 * Read-only release diagnostics. It never reads a key, invokes a signer or
 * contacts a publisher. A local-test package remains valid when release
 * credentials are absent, while `--sign` can fail closed using this result.
 */
export function releaseSigningPreflight(
  platform: ReleasePlatform,
  environment: Environment = process.env,
): ReleaseSigningPreflight {
  const candidateKey =
    typeof environment['OMNI_CANDIDATE_KEY'] === 'string' && environment['OMNI_CANDIDATE_KEY'].length > 0;
  const blockers: string[] = [];
  let native: ReleaseSigningPreflight['native'];
  if (platform === 'darwin-arm64') {
    // Electron-builder can sign a bundle with CSC_NAME, but this repository's
    // packaging path deliberately does not invoke Apple notarization yet.
    const identity = typeof environment['CSC_NAME'] === 'string' && environment['CSC_NAME'].length > 0;
    native = {
      kind: 'apple-developer-id-and-notarization',
      configured: false,
      details: identity
        ? 'Developer ID is visible, but Apple notarization is not wired into this release path.'
        : 'Developer ID identity and Apple notarization are not configured.',
    };
    blockers.push(identity ? 'APPLE_NOTARIZATION_UNAVAILABLE' : 'APPLE_DEVELOPER_ID_OR_NOTARIZATION_MISSING');
  } else if (platform === 'win32-x64') {
    const certificate =
      typeof environment['WIN_CSC_LINK'] === 'string' && environment['WIN_CSC_LINK'].length > 0
        ? environment['WIN_CSC_LINK']
        : environment['CSC_LINK'];
    const configured = typeof certificate === 'string' && certificate.length > 0;
    native = {
      kind: 'windows-authenticode',
      configured,
      details: configured
        ? 'Electron-builder can use the configured Authenticode certificate.'
        : 'WIN_CSC_LINK or CSC_LINK is not configured.',
    };
    if (!configured) blockers.push('WINDOWS_AUTHENTICODE_MISSING');
  } else {
    native = {
      kind: 'linux-distribution',
      configured: false,
      details: 'Linux AppImage distribution signing is not wired into this release path.',
    };
    blockers.push('LINUX_DISTRIBUTION_SIGNING_UNAVAILABLE');
  }
  if (!candidateKey) blockers.unshift('OMNI_CANDIDATE_KEY_MISSING');
  return Object.freeze({
    platform,
    candidateKey,
    native: Object.freeze(native),
    releaseReady: candidateKey && native.configured,
    blockers: Object.freeze(blockers),
  });
}
