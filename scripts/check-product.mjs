import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { operatorSchema } from '@omnioperator/pd-contracts/operator-v1';
import { modelRequestSchema } from '@omnioperator/pd-contracts/model-v1';
import { apiMethods } from '@omnioperator/product-core';
import { series, checkIndex, doc } from './architecture-docs.mjs';
const contents = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const parse = (file) => JSON.parse(contents(file));
const rpc = parse('product/contracts/src/schemas/1.0.0/pd05.json');
const p01 = parse('protocols/src/schemas/1.0.0/p01.json');
const types = {};
for (const name of ['Id', 'Nat', 'Pos', 'Time', 'Version', 'Digest']) types[name] = p01.$defs[name];
const message = rpc.$defs.RpcRequest;
const methods = apiMethods.map((method) => {
  const name =
    method
      .split('.')
      .map((word) => word[0].toUpperCase() + word.slice(1))
      .join('') + 'Params';
  const params = rpc.$defs[name];
  assert(params && message.properties.method.enum.includes(method));
  return { ...message, properties: { ...message.properties, params, method: { const: method } } };
});
const api = {
  openapi: '3.1.0',
  info: { title: 'OmniOperatorCode Local Read API', version: '1.0.0' },
  security: [{ local: [] }],
  components: { securitySchemes: { local: { type: 'http', scheme: 'bearer' } }, schemas: types },
  paths: {
    '/v1/rpc': {
      post: {
        operationId: 'readProject',
        requestBody: { required: true, content: { 'application/json': { schema: { oneOf: methods } } } },
        responses: {
          200: { description: 'JSON-RPC result with matching id' },
          400: { description: 'Malformed or stale request' },
          403: { description: 'Token or scope rejected' },
        },
      },
    },
    '/v1/events': {
      get: {
        operationId: 'readEvents',
        parameters: [{ name: 'Last-Event-ID', in: 'header', schema: { type: 'integer', minimum: 0 } }],
        responses: {
          200: {
            description: 'Project cursor stream',
            content: { 'text/event-stream': { schema: { type: 'string' } } },
          },
          403: { description: 'Token or scope rejected' },
        },
      },
    },
  },
};
const schema = JSON.parse(
  JSON.stringify(api)
    .replaceAll(p01.$id + '#/$defs/', '#/components/schemas/')
    .replaceAll('#/$defs/', '#/components/schemas/'),
);
const fingerprints = {};
for (const file of [
  'interfaces/sdk/dist/index.d.ts',
  'product/contracts/dist/ports.d.ts',
  'product/contracts/dist/generated.d.ts',
  'services/daemon/dist/index.d.ts',
  'interfaces/api/dist/index.d.ts',
]) {
  const text = contents(file);
  assert(!text.includes(process.cwd()) && !text.includes('node_modules/'), file + ' must be portable');
  fingerprints[file] = createHash('sha256').update(text).digest('hex');
}
// The local authenticated extension has its own boundary. Neither PD05 nor
// the read-only HTTP API includes these write operations.
const operatorLock = 'product/contracts/baselines/operator-1.0.0.json';
const operator = { schema: createHash('sha256').update(JSON.stringify(operatorSchema)).digest('hex') };
for (const file of ['product/contracts/dist/operator.d.ts', 'interfaces/sdk/dist/operator-v1.d.ts']) {
  const source = contents(file);
  assert(!source.includes(process.cwd()) && !source.includes('node_modules/'));
  operator[file] = createHash('sha256').update(source).digest('hex');
}
if (process.argv.includes('--initialize-operator'))
  writeFileSync(operatorLock, JSON.stringify(operator, null, 2) + '\n', { flag: 'wx' });
assert.deepEqual(parse(operatorLock), operator, 'Local operator.v1 API drift');
const modelLock = 'product/contracts/baselines/model-1.0.0.json';
const model = { schema: createHash('sha256').update(JSON.stringify(modelRequestSchema)).digest('hex') };
for (const file of ['product/contracts/dist/model-v1.d.ts', 'interfaces/sdk/dist/model-v1.d.ts']) {
  const source = contents(file);
  assert(!source.includes(process.cwd()) && !source.includes('node_modules'));
  model[file] = createHash('sha256').update(source).digest('hex');
}
if (process.argv.includes('--initialize-model'))
  writeFileSync(modelLock, JSON.stringify(model, null, 2) + '\n', { flag: 'wx' });
assert.deepEqual(parse(modelLock), model, 'Local model.configure.v1 API drift');
const collaborationLock = 'product/contracts/baselines/collaboration-1.0.0.json';
const { collaborationSchema, caseKinds } = await import('@omnioperator/pd-contracts/collaboration-v1');
const collaboration = {
  schema: createHash('sha256')
    .update(JSON.stringify([collaborationSchema, caseKinds]))
    .digest('hex'),
};
for (const file of [
  'product/contracts/dist/collaboration.d.ts',
  'interfaces/sdk/dist/collaboration-v1.d.ts',
]) {
  const source = contents(file);
  assert(!source.includes(process.cwd()) && !source.includes('node_modules'));
  collaboration[file] = createHash('sha256').update(source).digest('hex');
}
if (process.argv.includes('--initialize-collaboration'))
  writeFileSync(collaborationLock, JSON.stringify(collaboration, null, 2) + '\n', { flag: 'wx' });
assert.deepEqual(parse(collaborationLock), collaboration, 'Collaboration API drift');
const v4 = 'protocols/dist/isolation-v4.d.ts';
const refHash = { [v4]: createHash('sha256').update(contents(v4)).digest('hex') };
const referenceLock = 'product/contracts/baselines/execution-4.0.0.json';
if (process.argv.includes('--initialize-v4'))
  writeFileSync(referenceLock, JSON.stringify(refHash, null, 2) + '\n', { flag: 'wx' });
assert.deepEqual(parse(referenceLock), refHash, 'P15 V4 host reference drift');
for (const [file, value] of [
  ['interfaces/api/openapi.json', schema],
  ['product/contracts/baselines/clients-1.0.0.json', fingerprints],
]) {
  if (process.argv.includes('--initialize'))
    writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  assert.deepEqual(parse(file), value, 'Product API drift ' + file);
}
if (!process.argv.includes('--initialize')) {
  const nodes = series('roadmap/PHASE6', 'N', 50, 5, 113);
  for (const [id, [pre, , state, link]] of nodes) {
    assert.equal(pre, 'N' + (Number(id.slice(1)) - 1));
    if (state !== '待实施') {
      assert(link.includes('PRODUCT.md#' + id.toLowerCase()));
      assert(doc('acceptance/PRODUCT').includes('### ' + id + ' '));
    }
  }
  checkIndex([
    'roadmap/PHASE6',
    'architecture/PRODUCT',
    'legacy/PRODUCT_MATRIX',
    'protocols/product/README',
    'specifications/PRODUCT',
    'acceptance/PRODUCT',
  ]);
}
console.log('5 product API declarations and ' + methods.length + ' local read methods verified');
