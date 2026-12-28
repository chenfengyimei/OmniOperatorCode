import { Ajv2020 } from 'ajv/dist/2020.js';
import market from './schemas/1.0.0/market.json' with { type: 'json' };

const ajv = new Ajv2020({ strict: true, ownProperties: true, inlineRefs: false });
ajv.addSchema(market);

const names = [
  'Artifact',
  'Signature',
  'ReleaseMetadata',
  'Release',
  'PublishRequest',
  'StoredRelease',
  'CatalogQuery',
  'InstallPlan',
] as const;
const validators = new Map(
  names.map((name) => [name, ajv.getSchema(`${market.$id}#/$defs/${name}`)] as const),
);

export const marketSchema = market;

// Only inspect own data fields. AJV and structuredClone would otherwise
// both invoke a getter, potentially observing two different records.
function plain(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') return value.isWellFormed();
  if (typeof value === 'number') return Number.isSafeInteger(value) && !Object.is(value, -0);
  if (typeof value === 'boolean' || value === null) return true;
  if (typeof value !== 'object' || depth > 16) return false;
  const array = Array.isArray(value);
  const proto = Object.getPrototypeOf(value);
  if (array ? proto !== Array.prototype : proto !== null && proto !== Object.prototype) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.length > 257 || (array && keys.length !== value.length + 1)) return false;
  for (const key of keys) {
    if (array && key === 'length') continue;
    if (typeof key !== 'string' || (array && !/^(0|[1-9]\d*)$/.test(key))) return false;
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field?.enumerable || !Object.hasOwn(field, 'value') || !plain(field.value, depth + 1)) return false;
  }
  return true;
}

export function validateMarketInput(name: string, input: unknown) {
  const validator = validators.get(name as (typeof names)[number]);
  if (!plain(input) || !validator?.(input)) throw Error('INVALID');
  return structuredClone(input);
}
