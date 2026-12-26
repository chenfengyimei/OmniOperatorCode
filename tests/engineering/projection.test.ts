import { test, expect } from 'vitest';
import { attach, connect, project } from '@omnioperator/rt-tools/projection-v2';
import type { ToolPort, ToolIntent } from '@omnioperator/rt-contracts';
const port: ToolPort = {
  async submit() {
    throw Error();
  },
  async inspect() {
    throw Error();
  },
};
test('immediate transient projection, recheck expiry, bound digest and output limit', () => {
  let value: string | undefined = 'selected';
  const catalog = {};
  attach(port, (x) => {
    expect(x.key).toBe('req');
    return value;
  });
  connect(catalog, [{ spec: { name: 'inspect' }, port }]);
  const t: ToolIntent = {
    key: 'req',
    operationId: 'op',
    state: 'settled',
    call: { name: 'inspect', id: 'c', arguments: '{}' },
    result: { digest: 'a'.repeat(64), status: 'ok', effect: 'none', callId: 'c' },
  };
  const history = [
    { runId: 'r', message: { role: 'tool' as const, callId: 'c', content: JSON.stringify(t.result) } },
  ];
  expect(project(catalog, history, 'r', [t])[0]?.message.content).toContain('selected');
  expect(history[0]?.message.content).not.toContain('selected');
  expect(project({}, history, 'r', [t])).toEqual(history);
  expect(project(catalog, history, 'other', [t])).toEqual(history);
  value = undefined;
  expect(project(catalog, history, 'r', [t])).toEqual(history);
  value = 'a'.repeat(60001);
  expect(() => project(catalog, history, 'r', [t])).toThrow('LIMIT');
});
