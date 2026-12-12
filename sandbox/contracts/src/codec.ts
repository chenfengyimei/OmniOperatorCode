import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import { canonicalize, digest, fail, ok, type Result } from '@omnioperator/protocols';
import {
  commonSchemas,
  sandboxSchemas,
  sandboxVersion,
  type Attempt,
  type Environment,
  type EnvironmentState,
  type Policy,
  type RecordsByProtocol,
} from './generated.js';
import { checks, sameAttempt as equalAttempts } from './semantics.js';
import transitions from './transitions.json' with { type: 'json' };

export function sameAttempt(a: Attempt, b: Attempt) {
  const left = validate('sb01', a),
    right = validate('sb01', b);
  return left.ok && right.ok && equalAttempts(left.value, right.value);
}

const ajv = new Ajv2020({ strict: true, ownProperties: true, coerceTypes: false, inlineRefs: false });
const validators = new Map<string, ValidateFunction>();
for (const s of [...commonSchemas, ...Object.values(sandboxSchemas)]) ajv.addSchema(s);
for (const [tag, schema] of Object.entries(sandboxSchemas)) {
  const check = ajv.getSchema(schema.$id);
  if (!check) throw new Error('Unresolved sandbox schema ' + tag);
  validators.set(tag, check);
}
type Kind = keyof RecordsByProtocol;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export function validate<K extends Kind>(tag: K, input: unknown): Result<RecordsByProtocol[K]> {
  const check = validators.get(tag);
  if (!check) return fail('VERSION');
  const bytes = canonicalize(input);
  if (!bytes.ok) return bytes;
  const copy = JSON.parse(decoder.decode(bytes.value)) as RecordsByProtocol[K];
  if (!check(copy) || !checks[tag](copy)) return fail('INVALID');
  return ok(copy);
}
export function policyDigest(input: Policy) {
  const p = validate('sb03', input);
  return p.ok ? digest('sb.policy.v1', p.value) : p;
}
export function encode<K extends Kind>(tag: K, input: RecordsByProtocol[K]): Result<Uint8Array> {
  const body = validate(tag, input);
  return body.ok ? canonicalize({ version: sandboxVersion, kind: tag, body: body.value }) : body;
}
/** SB frames require canonical UTF-8. Re-encoding rejects duplicate keys and ambiguous spellings. */
export function decode<K extends Kind>(tag: K, bytes: Uint8Array): Result<RecordsByProtocol[K]> {
  if (!(bytes instanceof Uint8Array)) return fail('INVALID');
  if (bytes.byteLength > 65536) return fail('LIMIT');
  try {
    const frame: unknown = JSON.parse(decoder.decode(bytes));
    if (
      !frame ||
      typeof frame !== 'object' ||
      !('version' in frame) ||
      !('kind' in frame) ||
      !('body' in frame) ||
      Object.keys(frame).length !== 3
    )
      return fail('INVALID');
    if (frame.version !== sandboxVersion || frame.kind !== tag) return fail('VERSION');
    const canonical = canonicalize(frame);
    if (!canonical.ok) return canonical;
    if (canonical.value.length !== bytes.length || canonical.value.some((v, i) => bytes[i] !== v))
      return fail('INVALID');
    return validate(tag, frame.body);
  } catch {
    return fail('INVALID');
  }
}

export function transition(
  current: Environment,
  to: EnvironmentState,
  expectedRevision: number,
): Result<Environment> {
  const checked = validate('sb05', current);
  if (!checked.ok) return checked;
  const env = checked.value;
  if (env.revision !== expectedRevision) return fail('STALE');
  const allowed: readonly string[] = transitions[env.state];
  if (!allowed.includes(to)) return fail('CONFLICT');
  if (env.revision === Number.MAX_SAFE_INTEGER) return fail('LIMIT');
  return ok({ ...env, state: to, revision: env.revision + 1 });
}
