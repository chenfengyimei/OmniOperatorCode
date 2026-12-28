import {
  type SignedRequest,
  home,
  locate,
  negotiate,
  pathFor,
  sessionBindings,
} from '@omnioperator/workbench-client';
import { expect, test } from 'vitest';

const project = { id: '00000000-0000-4000-8000-000000000001', trust: 1, name: 'A' };
test('navigation is tied to the project trust revision and an offered version', () => {
  const hash = pathFor(project, 3, home);
  expect(locate(hash, [project], 'chat')).toMatchObject({ project, generation: 3 });
  expect(locate(hash, [{ ...project, trust: 2 }], 'chat')).toBeUndefined();
  expect(negotiate(['9.0.0', '1.18.0', '1.39.0'])).toBe('1.39.0');
  expect(() => negotiate(['9.0.0'])).toThrow('VERSION');
});

test('transient reads can retry, unknown writes never replay or change binding', async () => {
  const calls: string[] = [];
  const send: SignedRequest = async <T>(
    body: Parameters<SignedRequest>[0],
    scope?: typeof project,
    generation?: number,
  ) => {
    expect(scope).toBe(project);
    if (body.action === 'open') return { generation: 42 } as T;
    expect(generation).toBe(42);
    calls.push(body.action);
    throw new TypeError('unreachable');
  };
  const session = sessionBindings(
    ['1.39.0'],
    true,
    send,
    () => false,
    async () => {},
    async () => new ArrayBuffer(0),
  );
  const { request } = await session.bind(project);
  await expect(request({ action: 'draft', session: 's' })).rejects.toThrow('unreachable');
  await expect(
    request({ action: 'save', key: 'k', session: 's', text: 'draft', revision: 1 }),
  ).rejects.toThrow('unreachable');
  expect(calls).toEqual(['draft', 'draft', 'draft', 'save']);
});
