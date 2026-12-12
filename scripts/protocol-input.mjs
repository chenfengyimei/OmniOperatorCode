import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';

export const version = '1.0.0';
export const source = 'protocols/src';
const dir = `${source}/schemas/${version}`;
const namespace = `https://omnioperator.invalid/protocols/${version}/`;
const ids = Array.from({ length: 20 }, (_, i) => `p${String(i + 1).padStart(2, '0')}`);
export const read = (name) => readFileSync(name, 'utf8').replaceAll('\r\n', '\n');

// Only the fixed, checked-in N01 tables can define transitions. No executable handlers here.
function transitions(id) {
  const spec = read(`docs/protocols/${id.toUpperCase()}.md`);
  const table = spec.match(/^\| 起点 \|[^\n]+\n(?:\|[^\n]+\n)+/m);
  if (!table) return undefined;
  const graph = {};
  for (const line of table[0].trim().split('\n').slice(2)) {
    const [, start, , end] = line.split('|').map((s) => s.trim());
    for (const from of start.split('、')) {
      graph[from] ??= [];
      const next = graph[from];
      if (!next.includes(end)) next.push(end);
    }
  }
  return graph;
}

export function readBundle() {
  assert.deepEqual(
    readdirSync(dir).sort(),
    ids.map((id) => `${id}.json`),
  );
  const schemas = {},
    routes = {},
    machines = {},
    definitions = new Map();
  const ajv = new Ajv2020({ strict: true, ownProperties: true });
  for (const id of ids) {
    const schema = JSON.parse(read(`${dir}/${id}.json`));
    assert.equal(schema.$id, `${namespace}${id}.json`);
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    schemas[id] = schema;
    ajv.addSchema(schema);
    const graph = transitions(id);
    if (graph) machines[id] = graph;
    for (const [name, definition] of Object.entries(schema.$defs)) {
      assert.match(name, /^[A-Z][A-Za-z0-9]+$/);
      assert(!definitions.has(name), `Duplicate type ${name}`);
      definitions.set(name, { id, definition });
    }
    routes[id] = {};
    for (const entry of schema.anyOf) {
      const name = entry.$ref.slice('#/$defs/'.length);
      assert.equal(entry.$ref, `#/$defs/${name}`);
      assert.equal(schema.$defs[name]?.type, 'object');
      assert(!Object.hasOwn(routes[id], name.toLowerCase()));
      routes[id][name.toLowerCase()] = name;
    }
  }
  assert.deepEqual(schemas.p01.$defs.ProtocolId.enum, ids);
  assert.deepEqual(
    Object.keys(schemas.p17.$defs.Settings.properties),
    Object.keys(schemas.p17.$defs.Origins.properties),
  );
  const validators = new Map();
  for (const [name, { id }] of definitions) {
    const validate = ajv.getSchema(`${schemas[id].$id}#/$defs/${name}`);
    assert(validate, `Unresolved ${id}.${name}`);
    validators.set(name, validate);
  }
  return { schemas, routes, machines, definitions, validators };
}
