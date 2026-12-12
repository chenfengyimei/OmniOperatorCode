import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { read, readBundle, version, source } from './protocol-input.mjs';

// Fail closed for any unreviewed structure change. Sort sets but retain names, defaults,
// bounds and all validation keywords. Ignore only descriptive schema annotations.
function normalize(value, key = '') {
  if (Array.isArray(value)) {
    const values = value.map((x) => normalize(x));
    return ['enum', 'required'].includes(key) ? values.sort() : values;
  }
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .filter(
        (k) =>
          ['properties', '$defs'].includes(key) ||
          !['$comment', 'description', 'examples', 'title'].includes(k),
      )
      .map((k) => [k, normalize(value[k], k)]),
  );
}
const hash = (value) =>
  createHash('sha256')
    .update(JSON.stringify(normalize(value)))
    .digest('hex');
function projection({ schemas, machines }) {
  const entries = {};
  for (const [id, schema] of Object.entries(schemas)) {
    const { $defs, ...root } = schema;
    entries[id] = hash(root);
    for (const [name, def] of Object.entries($defs)) entries[`${id}.${name}`] = hash(def);
    if (machines[id]) entries[`${id}.edges`] = hash(machines[id]);
  }
  for (const name of ['ports', 'index']) entries[name] = hash(read(`${source}/${name}.ts`));
  return entries;
}
function differences(left, right) {
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].filter((k) => left[k] !== right[k]);
}

// Initial profile has no released peer. Exercise both migration directions on an isolated pair.
function exercise() {
  const old = {
    type: 'object',
    additionalProperties: false,
    properties: { count: { type: 'integer', minimum: 0 } },
    required: ['count'],
  };
  const samples = [{ count: -1 }, { count: 0 }, { count: 1 }, { count: 1, label: 'a' }];
  function compare(next) {
    const ajv = new Ajv2020({ strict: true });
    const before = ajv.compile(old),
      after = ajv.compile(next);
    return {
      oldToNew: samples.filter((x) => before(x) && !after(x)),
      newToOld: samples.filter((x) => after(x) && !before(x)),
    };
  }
  const docOnly = { ...old, description: 'documentation only' };
  assert.equal(hash(old), hash(docOnly));
  assert.deepEqual(compare(docOnly), { oldToNew: [], newToOld: [] });
  const tightened = { ...old, properties: { count: { type: 'integer', minimum: 1 } } };
  const widened = { ...old, properties: { ...old.properties, label: { type: 'string' } } };
  assert.notEqual(hash(old), hash(tightened));
  assert.notEqual(hash(old), hash(widened));
  assert.deepEqual(compare(tightened), { oldToNew: [{ count: 0 }], newToOld: [] });
  assert.deepEqual(compare(widened), { oldToNew: [], newToOld: [{ count: 1, label: 'a' }] });
  assert.notEqual(hash({ active: ['closed'] }), hash({ active: ['closed', 'opening'] }));
}
const { values } = parseArgs({ options: { initialize: { type: 'boolean' } } });
exercise();
const bundle = readBundle();
const snapshot = projection(bundle);
const file = `protocols/baselines/${version}.lock.json`;
if (values.initialize) {
  assert(!existsSync(file), 'Cannot overwrite a reviewed protocol lock');
  writeFileSync(file, JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx' });
}
const changes = differences(JSON.parse(read(file)), snapshot);
assert.equal(changes.length, 0, `Unreviewed ${version} protocol changes: ${changes.join(', ')}`);
console.log(
  `Compatibility ${version}: ${Object.keys(snapshot).length} entries, bidirectional samples passed`,
);
