import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import {
  type DataTypes,
  type Frame,
  type ProtocolId,
  type Records,
  protocolVersion,
  routes,
  schemas,
} from './generated.js';
import { canonicalText, parseBytes, utf8 } from './json.js';
import { boundary, requireValid, type Result } from './result.js';
import { acceptLocalProbe } from './probe-scope.js';
import { checkSemantics } from './semantics.js';

const ajv = new Ajv2020({
  strict: true,
  ownProperties: true,
  coerceTypes: false,
  useDefaults: false,
  removeAdditional: false,
  inlineRefs: false,
  addUsedSchema: false,
});
const validators = new Map<string, ValidateFunction>();
for (const schema of Object.values(schemas)) ajv.addSchema(schema);
for (const schema of Object.values(schemas)) {
  for (const name of Object.keys(schema.$defs)) {
    const validate = ajv.getSchema(`${schema.$id}#/$defs/${name}`);
    if (!validate || validators.has(name)) throw new Error(`Invalid local schema: ${name}`);
    validators.set(name, validate);
  }
}

export type WireProtocol = Exclude<ProtocolId, 'p01'>;
export type Kind<P extends WireProtocol> = P extends WireProtocol ? keyof (typeof routes)[P] & string : never;
export type Packet<P extends WireProtocol, K extends Kind<P>> = Omit<Frame, 'protocol' | 'kind' | 'body'> & {
  protocol: P;
  kind: K;
  body: P extends WireProtocol
    ? Records[(typeof routes)[P][K & keyof (typeof routes)[P]] & keyof Records]
    : never;
};
function checked<K extends keyof DataTypes>(name: K, input: unknown): DataTypes[K] {
  requireValid(validators.get(name)?.(input));
  const data = input as DataTypes[K];
  checkSemantics(name, data);
  return data;
}

/** Validate a standalone value, detach it from the caller, never issue a handle or confer authority. */
export function validate<K extends keyof DataTypes>(name: K, input: unknown): Result<DataTypes[K]> {
  return boundary(() => {
    const copy: unknown = JSON.parse(canonicalText(input));
    if (name === 'Frame') return frame(copy) as DataTypes[K];
    const data = checked(name, copy);
    if (name === 'Probe' && typeof data === 'object' && data !== null) acceptLocalProbe(input, data);
    return data;
  });
}

function frame(input: unknown, expectedProtocol?: string, expectedKind?: string): Frame {
  const data = checked('Frame', input);
  requireValid(data.version === protocolVersion && data.protocol !== 'p01', 'VERSION');
  if (expectedProtocol !== undefined)
    requireValid(data.protocol === expectedProtocol && data.kind === expectedKind, 'VERSION');
  const table: Readonly<Record<string, keyof Records>> = routes[data.protocol];
  const name = table[data.kind];
  requireValid(Object.hasOwn(table, data.kind) && name, 'VERSION');
  checked(name, data.body);
  return data;
}

export function encode(input: unknown): Result<Uint8Array> {
  return boundary(() => {
    const text = canonicalText(input);
    frame(JSON.parse(text));
    return utf8(text);
  });
}

export function decode<P extends WireProtocol, K extends Kind<P>>(
  bytes: Uint8Array,
  expectedProtocol: P,
  expectedKind: K,
): Result<Packet<P, K>> {
  return boundary(() => {
    requireValid(typeof expectedProtocol === 'string' && typeof expectedKind === 'string');
    return frame(parseBytes(bytes), expectedProtocol, expectedKind) as unknown as Packet<P, K>;
  });
}

export function recordNames(): ReadonlyArray<keyof Records> {
  return Object.values(routes).flatMap((table) => Object.values(table));
}

export function wireRecords() {
  return Object.entries(routes).flatMap(([protocol, table]) =>
    protocol === 'p01'
      ? []
      : Object.entries(table).map(([kind, name]) => ({
          protocol: protocol as WireProtocol,
          kind: kind as Kind<WireProtocol>,
          name: name as keyof Records,
        })),
  );
}
