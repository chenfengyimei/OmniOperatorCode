import { ensure, assertSafe, type ToolPort } from '@omnioperator/rt-contracts';

/** Only a trusted projection-v2 binding enables nested declarations. */
export const structuredPorts = new WeakSet<ToolPort>();
function object(value: unknown): asserts value is Record<string, unknown> {
  ensure(value && typeof value === 'object' && !Array.isArray(value));
}
function allowed(node: Record<string, unknown>, keys: string[]) {
  ensure(Object.keys(node).every((k) => keys.includes(k)));
}
export function parameters(declaration: Record<string, unknown>, structured: boolean) {
  let nodes = 0;
  function visit(node: unknown, depth: number) {
    object(node);
    if (structured) ensure(++nodes <= 128 && depth <= 5, 'LIMIT');
    const type = node['type'];
    if (!depth) ensure(type === 'object');
    if (type === 'object') {
      ensure((structured || depth === 0) && node['additionalProperties'] === false);
      allowed(node, ['type', 'properties', 'additionalProperties', 'required']);
      const props = node['properties'];
      object(props);
      for (const [key, value] of Object.entries(props)) {
        ensure(
          /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/.test(key) &&
            !/(grant|approval|token|secret|credential|backend|path|program|command|target|workspace|auth)/i.test(
              key,
            ),
          'DENIED',
        );
        if (structured)
          ensure(
            !/(endpoint|header|lease|principal|identity|provider|permission|shell|executable|api_?key)/i.test(
              key,
            ),
            'DENIED',
          );
        visit(value, depth + 1);
      }
    } else if (structured && type === 'array') {
      allowed(node, ['type', 'items', 'minItems', 'maxItems']);
      const max = node['maxItems'];
      ensure(typeof max === 'number' && Number.isSafeInteger(max) && max > 0 && max <= 64, 'LIMIT');
      visit(node['items'], depth + 1);
    } else {
      ensure(type === 'integer' || type === 'boolean' || type === 'string');
      allowed(node, ['type', 'enum', 'minimum', 'maximum', 'maxLength', 'minLength']);
      if (structured) {
        if (type === 'string' && depth > 1) {
          const n = node['maxLength'];
          ensure(typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 8192, 'LIMIT');
        }
        const options = node['enum'];
        if (options !== undefined)
          ensure(
            Array.isArray(options) &&
              options.length <= 64 &&
              options.every((x) => (type === 'integer' ? Number.isSafeInteger(x) : typeof x === type)),
          );
      }
    }
  }
  visit(declaration, 0);
}
export function validateValues(args: unknown) {
  let count = 0;
  function visit(item: unknown, depth: number) {
    ensure(++count <= 512 && depth <= 5, 'LIMIT');
    if (typeof item === 'string') {
      ensure(item.isWellFormed());
      assertSafe(item);
    } else if (typeof item === 'number') ensure(Number.isSafeInteger(item));
    else if (typeof item !== 'boolean') {
      ensure(item && typeof item === 'object');
      for (const value of Object.values(item)) visit(value, depth + 1);
    }
  }
  visit(args, 0);
}
