import { Ajv2020 } from 'ajv/dist/2020.js';
import { visit } from 'jsonc-parser';
import {
  validate,
  type Agreement,
  type RelationType,
  type Template,
  type Readiness,
  type Validation,
  type Dependency,
} from '@omnioperator/ar-contracts';
import { digest } from '@omnioperator/protocols';
export function assert(ok: unknown, reason = 'INVALID'): asserts ok {
  if (!ok) throw Error(reason);
}
export const levels: RelationType[][] = [
  [],
  ['contract'],
  ['contract', 'dependency'],
  ['contract', 'dependency', 'synchronization'],
  ['contract', 'dependency', 'synchronization', 'integration', 'review'],
  ['contract', 'dependency', 'synchronization', 'integration', 'review', 'collaboration'],
];
export const templates: Template[] = [
  'kernel-plugin',
  'frontend-backend',
  'api-consumer',
  'developer-reviewer',
  'developer-tester',
  'shared-database',
  'event-services',
  'multi-module',
  'domain-governance',
  'cross-platform',
].map((id, i) => {
  const index = [1, 3, 2, 4, 4, 3, 3, 5, 4, 5][i] ?? 0;
  return validate('ar15', {
    id,
    level: 'L' + index,
    types: levels[index],
    checks: ['compatibility', ...(index >= 4 ? ['independent-review'] : [])],
  });
});
export const stages: Readiness[] = [
  'proposed',
  'specified',
  'mock-ready',
  'implemented',
  'verified',
  'accepted',
];
export function ready(d: Dependency, final = false) {
  return (
    (!final && d.mode === 'soft') ||
    stages.indexOf(d.readiness) >= stages.indexOf(final ? 'accepted' : d.required)
  );
}
export function stamp(value: unknown) {
  const h = digest('arcs.v1', value);
  assert(h.ok);
  return h.value;
}
export function newer(a: string, b: string) {
  const x = a.split('.').map(Number),
    y = b.split('.').map(Number);
  for (const i of [0, 1, 2]) if (x[i] !== y[i]) return Number(x[i]) > Number(y[i]);
  return false;
}
type Verdict = Validation['result'];
interface Field {
  type: string;
  enum?: unknown[];
}
interface Shape {
  type: 'object';
  properties: Record<string, Field>;
  required?: string[];
  additionalProperties?: boolean;
}
function inspect(raw: string): Shape | undefined {
  const stack: Set<string>[] = [];
  visit(
    raw,
    {
      onObjectBegin: () => {
        assert(stack.length < 12);
        stack.push(new Set());
      },
      onObjectProperty: (k) => {
        const names = stack.at(-1);
        assert(
          names &&
            !names.has(k) &&
            ![
              '__proto__',
              'constructor',
              'prototype',
              '$ref',
              '$dynamicRef',
              'pattern',
              'patternProperties',
            ].includes(k),
          'UNSAFE_SCHEMA',
        );
        names.add(k);
      },
      onObjectEnd: () => {
        stack.pop();
      },
      onError: () => {
        throw Error('SCHEMA');
      },
    },
    { disallowComments: true },
  );
  const s: Shape = JSON.parse(raw);
  const ajv = new Ajv2020({ strict: false, validateFormats: false, addUsedSchema: false });
  assert(ajv.validateSchema(s), 'SCHEMA');
  if (
    !s ||
    s.type !== 'object' ||
    !s.properties ||
    Object.keys(s).some((k) => !['type', 'properties', 'additionalProperties', 'required'].includes(k)) ||
    typeof s.additionalProperties === 'object'
  )
    return;
  for (const f of Object.values(s.properties)) {
    if (
      !f ||
      !['integer', 'number', 'boolean', 'string', 'null'].includes(f.type) ||
      Object.keys(f).some((k) => !['type', 'enum'].includes(k))
    )
      return;
  }
  assert(
    (s.required ?? []).every((k) => Object.hasOwn(s.properties, k)),
    'SCHEMA',
  );
  return s;
}
/** Values produced by the source must fit the receiver. Input and output have opposite variance. */
function subset(source: Shape | undefined, receiver: Shape | undefined): Verdict {
  if (!source || !receiver) return 'unknown';
  if ((receiver.required ?? []).some((k) => !source.required?.includes(k))) return 'breaking';
  if (source.additionalProperties !== false && receiver.additionalProperties === false) return 'breaking';
  for (const [k, x] of Object.entries(source.properties)) {
    if (!Object.hasOwn(receiver.properties, k)) {
      if (receiver.additionalProperties === false) return 'breaking';
      continue;
    }
    const y = receiver.properties[k];
    assert(y);
    if (x.type !== y.type || (y.enum && (!x.enum || x.enum.some((v) => !y.enum?.includes(v)))))
      return 'breaking';
  }
  if (
    source.additionalProperties !== false &&
    Object.keys(receiver.properties).some((k) => !Object.hasOwn(source.properties, k))
  )
    return 'breaking';
  return 'compatible';
}
export function compatibility(candidate: Agreement, base?: Agreement): Validation {
  const a = validate('ar05', candidate),
    input = inspect(a.input),
    output = inspect(a.output);
  assert(
    a.participants.length >= 2 && a.sources.length && a.consumer.length && a.provider.length,
    'OBLIGATIONS',
  );
  const reasons = new Set<string>();
  let result: Verdict = 'compatible';
  if (!input || !output) {
    result = 'unknown';
    reasons.add('schema-subset');
  }
  if (base) {
    assert(base.id === a.id && newer(a.version, base.version), 'STALE');
    for (const k of [
      'declaration',
      'sources',
      'participants',
      'provider',
      'consumer',
      'shared',
      'checks',
    ] as const)
      if (stamp(a[k]) !== stamp(base[k])) {
        result = 'unknown';
        reasons.add(k);
      }
    const before = base.version.split('.'),
      after = a.version.split('.');
    for (const [kind, test] of [
      ['input', subset(inspect(base.input), input)],
      ['output', subset(output, inspect(base.output))],
    ] as const) {
      if (test !== 'compatible') {
        reasons.add(kind);
        if (result !== 'breaking') result = test;
      }
    }
    for (const k of ['events', 'lifecycle'] as const)
      if (base[k].some((e) => !a[k].includes(e))) {
        result = 'breaking';
        reasons.add(k);
      }
    if (result === 'breaking') assert(before[0] !== after[0], 'MAJOR_REQUIRED');
    if (before[0] === after[0] && before[1] === after[1])
      assert(stamp({ ...base, migration: a.migration, version: a.version }) === stamp(a), 'PATCH_BEHAVIOR');
  }
  return validate('ar13', {
    contract: a.id,
    version: a.version,
    validator: 'compatibility',
    result,
    reasons: [...reasons],
  });
}
export function graph(start: string[], edges: (id: string) => string[], depth = 16, limit = 256) {
  assert(depth >= 1 && depth <= 64 && limit >= 1 && limit <= 4096, 'LIMIT');
  const paths = new Map<string, string[]>([...start].sort().map((id) => [id, [id]]));
  let complete = true;
  for (const [id, path] of paths) {
    for (const to of [...edges(id)].sort()) {
      if (paths.has(to)) continue;
      if (paths.size >= limit || path.length > depth) {
        complete = false;
        continue;
      }
      paths.set(to, [...path, to]);
    }
  }
  return { complete, paths: [...paths.values()], subjects: [...paths.keys()] };
}
