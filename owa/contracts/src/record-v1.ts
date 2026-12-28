import { Ajv2020 } from 'ajv/dist/2020.js';
import { canonicalize } from '@omnioperator/protocols';
import { validRecord } from '@omnioperator/protocols/record-v1';
import { check as checkFrame, version } from './index.js';
import { commonSchemas, owaSchemas, type RecordsByProtocol } from './generated.js';

// The frozen OW entry validates a single wire frame. Only a size failure can
// use the project record profile, still against the very same OW definitions.
function projectChecks() {
  const ajv = new Ajv2020({ strict: true, ownProperties: true, inlineRefs: false });
  const refs = new Map<string, string>();
  for (const schema of commonSchemas) ajv.addSchema(schema);
  for (const schema of Object.values(owaSchemas)) {
    ajv.addSchema(schema);
    for (const key of Object.keys(schema.$defs)) refs.set(key, schema.$id + '#/$defs/' + key);
  }
  return (name: string, input: unknown) => {
    const ref = refs.get(name);
    return ref && ajv.getSchema(ref)?.(input);
  };
}
let large: ReturnType<typeof projectChecks> | undefined;
export function check(name: string, input: unknown) {
  try {
    checkFrame(name, input);
  } catch (cause) {
    const frame = canonicalize(input);
    if (frame.ok || frame.error.code !== 'LIMIT' || !validRecord(input)) throw cause;
    large ??= projectChecks();
    if (!large(name, input)) throw cause;
  }
}

export function validate<K extends keyof RecordsByProtocol>(
  kind: K,
  input: unknown,
  v: string = version,
): RecordsByProtocol[K] {
  if (v !== version || !Object.hasOwn(owaSchemas, kind)) throw Error('VERSION');
  check(owaSchemas[kind].$ref.slice('#/$defs/'.length), input);
  return structuredClone(input) as RecordsByProtocol[K];
}
