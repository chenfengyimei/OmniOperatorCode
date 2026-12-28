// Serve a distinct, loadable browser build in the disposable desktop smoke profile.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchWeb } from '@omnioperator/web-gateway';
import { assertDesktopProfile } from './app-fixture.mjs';

const root = process.env.OMNICODE_HOME;
assert(process.connected && root && process.env.CI);
assertDesktopProfile(root);
const assets = mkdtempSync(join(root, 'browser-'));
cpSync('interfaces/cli/dist/web', assets, { recursive: true });
const manifest = join(assets, 'manifest.json');
const index = join(assets, 'index.html');
const { build, files } = JSON.parse(readFileSync(manifest, 'utf8'));
const hash = (value) => createHash('sha256').update(value).digest('hex');
const source = readFileSync(index, 'utf8').replace('<title>', '<title>Browser fixture · ');
const alternate = hash(source);
const html = source.replace(build, alternate);
files['index.html'] = hash(html);
writeFileSync(index, html);
writeFileSync(manifest, JSON.stringify({ build: alternate, files }));

const controller = new AbortController();
process.once('disconnect', () => controller.abort());
await launchWeb({
  action: 'start',
  directory: process.argv[2],
  trust: false,
  assets,
  output: () => {},
  native: {
    signal: controller.signal,
    confirm: async () => false,
    present: (grant) => process.send({ type: 'ready', ...grant }),
    invalidate: () => {},
    stopping: () => {},
  },
});
