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

export function validateMarketInput(name: string, input: unknown) {
  const validator = validators.get(name as (typeof names)[number]);
  if (!validator?.(input)) throw Error('INVALID');
  return structuredClone(input);
}
