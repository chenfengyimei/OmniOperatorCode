import { canonicalize } from '@omnioperator/protocols';
import { productSchemas as schemas, type RecordsByProtocol } from './generated.js';
import { validate, check } from './index.js';

// Only PD turn fields exceed the P01 single-string frame. Split that one
// scalar for canonical verification, pass the complete metadata through the
// existing decoder, and restore the original string on its fresh copy.
function project(raw: unknown, key: string, schema: { minLength: number; maxLength: number }) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const fields = Object.getOwnPropertyDescriptors(raw);
  const field = fields[key];
  const value: unknown = field?.value;
  if (!field?.enumerable || typeof value !== 'string' || value.length < 4096) return;
  if (value.length > 2 * schema.maxLength || !value.isWellFormed()) throw Error('INVALID');
  const points = Array.from(value);
  if (points.length < schema.minLength || points.length > schema.maxLength) throw Error('INVALID');
  for (let i = 0; i < points.length; i += 4096)
    if (!canonicalize(points.slice(i, i + 4096).join('')).ok) throw Error('INVALID');
  field.value = 'x';
  return { metadata: Object.create(Object.getPrototypeOf(raw), fields) as unknown, value };
}

export function validateTurn<K extends 'pd09' | 'pd10' | 'pd11'>(
  kind: K,
  raw: unknown,
): RecordsByProtocol[K] {
  const key = kind === 'pd10' ? 'answer' : 'text';
  const schema =
    kind === 'pd10'
      ? schemas.pd10.$defs.ProductRun.properties.answer
      : kind === 'pd11'
        ? schemas.pd11.$defs.ProductEvent.properties.text
        : schemas.pd09.$defs.ProductInput.properties.text;
  const turn = project(raw, key, schema);
  if (!turn) return validate(kind, raw);
  return Object.assign(validate(kind, turn.metadata), { [key]: turn.value });
}

export function submitRequest(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const fields = Object.getOwnPropertyDescriptors(raw);
  if (fields['method']?.value !== 'runs.submit') return;
  const params = fields['params'];
  const turn = project(params?.value, 'text', schemas.pd05.$defs.RunsSubmitParams.properties.text);
  if (!params || !turn) return;
  params.value = turn.metadata;
  const result = validate('pd05', Object.create(Object.getPrototypeOf(raw), fields));
  check('RunsSubmitParams', result.params);
  return { ...result, params: { ...result.params, text: turn.value } };
}
