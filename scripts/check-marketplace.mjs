import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const json = (path) => JSON.parse(read(path));
const schemaPath = 'extensions/market-contracts/src/schemas/1.0.0/market.json';
const sourcePath = 'extensions/market-contracts/src/index.ts';
const schema = json(schemaPath);
assert.equal(schema.$id, 'https://omnioperator.invalid/market/1.0.0/market.json');
assert.equal(schema.title, 'MARKET');
const definitions = [
  'Artifact',
  'Signature',
  'ReleaseMetadata',
  'Release',
  'PublishRequest',
  'StoredRelease',
  'CatalogQuery',
  'InstallPlan',
];
for (const name of definitions) {
  const definition = schema.$defs[name];
  assert(definition, `missing ${name}`);
  assert.equal(definition.type, 'object', `${name} must be an object`);
  assert.equal(definition.additionalProperties, false, `${name} must reject unknown fields`);
}
const p01 = json('protocols/src/schemas/1.0.0/p01.json').$defs;
for (const name of ['Id', 'Version', 'Nat', 'Pos', 'Digest'])
  assert.deepEqual(schema.$defs[name], p01[name], `${name} drifted from P01`);
assert.deepEqual(schema.$defs.Time, { $ref: '#/$defs/Nat' });
assert(
  !read(schemaPath).match(/(?:command|entrypoint|executable)/i),
  'market metadata contains an executable entrypoint',
);
const digest = (value) => createHash('sha256').update(value).digest('hex');
const current = { schema: digest(read(schemaPath)), api: digest(read(sourcePath)) };
const baseline = json('extensions/market-contracts/baselines/1.0.0.json');
assert.deepEqual(
  current,
  baseline,
  'market protocol compatibility drift. Update only with a reviewed version bump.',
);
console.log('MARKET 1.0.0: schema, common protocol bindings and compatibility baseline verified');
