import { Ajv2020 } from 'ajv/dist/2020.js';
import { canonicalize } from '@omnioperator/protocols';
import {
  commonSchemas,
  extensionsSchemas as schemas,
  extensionsVersion as version,
  type RecordsByProtocol,
} from './generated.js';
import transitions from './transitions.json' with { type: 'json' };
export type * from './generated.js';
export type * from './ports.js';
export { transitions, version };
const ajv = new Ajv2020({ strict: true, ownProperties: true, inlineRefs: false });
for (const s of [...commonSchemas, ...Object.values(schemas)]) ajv.addSchema(s);
const refs = new Map(
  Object.values(schemas).flatMap((s) =>
    Object.keys(s.$defs).map((k) => [k, s.$id + '#/$defs/' + k] as const),
  ),
);
export function check(name: string, input: unknown) {
  const ref = refs.get(name);
  if (!ref || !canonicalize(input).ok || !ajv.getSchema(ref)?.(input)) throw Error('INVALID');
}
export function validate<K extends keyof RecordsByProtocol>(
  kind: K,
  input: unknown,
  v: string = version,
): RecordsByProtocol[K] {
  if (v !== version || !Object.hasOwn(schemas, kind)) throw Error('VERSION');
  check(schemas[kind].$ref.slice(8), input);
  return structuredClone(input) as RecordsByProtocol[K];
}
export function transition<
  M extends keyof typeof transitions,
  S extends keyof (typeof transitions)[M] & string,
>(machine: M, from: S, to: keyof (typeof transitions)[M] & string) {
  const table = transitions[machine];
  if (
    !Object.hasOwn(transitions, machine) ||
    !table ||
    !Object.hasOwn(table, from) ||
    !(table[from] as string[]).includes(to)
  )
    throw Error('CONFLICT');
  return to;
}
