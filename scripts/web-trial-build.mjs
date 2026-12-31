import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// A packaged app and a source build can serve the exact same workbench.
// Only the recorded pre-overview Web builds need the historical test controls.
export function trialBuild(assets, kit) {
  const manifest = JSON.parse(readFileSync(join(assets, 'manifest.json'), 'utf8'));
  assert.match(manifest.build, /^[a-f0-9]{64}$/, 'Invalid Web build digest');
  if (!kit) return { manifest, archived: false };
  const { builds } = JSON.parse(
    readFileSync(new URL('../docs/acceptance/web-candidate.json', import.meta.url)),
  );
  const archived = Object.entries(builds).some(
    ([label, platforms]) =>
      Number(label.slice(1)) <= 35 && Object.values(platforms).some((pin) => pin.web === manifest.build),
  );
  return { manifest, archived };
}
