/**
 * The source desktop launcher may run with any Node 24 minor supported by the
 * repository. Packaged builds still pin a concrete runtime, but the launcher
 * must not reject a valid development/runtime patch after the engine minimum.
 */
export function supportedNode(version: string) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major === 24 && minor >= 16;
}
