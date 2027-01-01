import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import { releaseSigningPreflight } from '../interfaces/app/src/release-signing.ts';

const { values } = parseArgs({
  options: {
    platform: { type: 'string' },
    strict: { type: 'boolean' },
  },
});
const platform = values.platform ?? process.platform + '-' + process.arch;
assert(['darwin-arm64', 'win32-x64', 'linux-x64', 'linux-arm64'].includes(platform), 'Unsupported platform');
const result = releaseSigningPreflight(platform);
console.log(JSON.stringify(result, null, 2));
if (values.strict) assert(result.releaseReady, result.blockers.join(', '));
