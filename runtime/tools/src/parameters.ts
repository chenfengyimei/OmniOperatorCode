import { assertSafe, ensure, type ToolPort } from '@omnioperator/rt-contracts';

/** Only a trusted projection-v2 binding enables nested declarations. */
export const structuredPorts = new WeakSet<ToolPort>();
function object(value: unknown): asserts value is Record<string, unknown> {
  ensure(value && typeof value === 'object' && !Array.isArray(value));
}
function allowed(node: Record<string, unknown>, keys: string[]) {
  ensure(Object.keys(node).every((k) => keys.includes(k)));
}
export function parameters(declaration: Record<string, unknown>, structured: boolean, name: string) {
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
      if (structured && name === 'bash' && !depth) {
        // RT permits the original scalar command or the complete CP extension.
        // Reject partial extensions and any caller-selected execution knobs.
        const keys = Object.keys(props);
        ensure(Object.hasOwn(props, 'command'), 'DENIED');
        if (keys.length !== 1) {
          ensure(keys.length === 4, 'DENIED');
          const { cwd, timeoutMs, stdin } = props;
          object(cwd);
          object(timeoutMs);
          object(stdin);
          allowed(cwd, ['type', 'minLength', 'maxLength']);
          allowed(timeoutMs, ['type', 'minimum', 'maximum']);
          allowed(stdin, ['type', 'maxLength']);
          ensure(
            cwd['type'] === 'string' &&
              cwd['minLength'] === 1 &&
              cwd['maxLength'] === 4096 &&
              timeoutMs['type'] === 'integer' &&
              timeoutMs['minimum'] === 1 &&
              timeoutMs['maximum'] === 3300000 &&
              stdin['type'] === 'string' &&
              stdin['maxLength'] === 12000,
            'DENIED',
          );
        }
      }
      for (const [key, value] of Object.entries(props)) {
        // Only the closed top-level CP diagnostic schema is eligible.
        // Catalog admission does not grant shell access. CP still checks
        // both capabilities, the pinned candidate and the current lease.
        if (structured && name === 'bash' && !depth && key === 'command') {
          object(value);
          allowed(value, ['type', 'minLength', 'maxLength']);
          ensure(
            value['type'] === 'string' &&
              value['minLength'] === 1 &&
              value['maxLength'] === 12000 &&
              Array.isArray(node['required']) &&
              node['required'].length === 1 &&
              node['required'][0] === key,
            'DENIED',
          );
          visit(value, depth + 1);
          continue;
        }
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
