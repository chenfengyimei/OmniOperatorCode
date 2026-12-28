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

import { observeHistory, type Channel, type OfflineProject } from '@omnioperator/workbench-client';
import { validateOfflineProject } from '@omnioperator/protocols/app-host-v1';

test('offline snapshots only include completed turns and tab types, and reject extra payloads', async () => {
  const views: OfflineProject[] = [];
  let clears = 0;
  const result = {
    current: { id: 's', project: project.id, title: 'Demo' },
    items: [
      {
        id: 'a',
        session: 's',
        state: 'completed',
        input: 'question',
        answer: 'answer',
        created: 22,
        secret: 'hidden',
      },
      { id: 'b', session: 's', state: 'running', input: 'unconfirmed' },
    ],
  };
  const channel = observeHistory(
    {
      direct: true,
      async bind() {
        return {
          project,
          generation: 1,
          async request(cmd: { action: string }) {
            if (cmd.action === 'layout')
              return {
                project: project.id,
                trust: 1,
                generation: 1,
                layout: { groups: [{ tabs: [{ page: 'chat', file: '/private', query: 'secret' }] }] },
              };
            return result;
          },
        };
      },
    } as unknown as Channel,
    {
      async remember(data) {
        views.push(validateOfflineProject(data));
      },
      async clear() {
        clears++;
      },
    },
  );
  const { request } = await channel.bind(project);
  await request({ action: 'layout' });
  await request({ action: 'thread', session: 's', after: 0, watermark: 0 });
  await request({ action: 'save', session: 's', text: 'draft', revision: 2, key: 'unknown' });
  expect(views).toHaveLength(2);
  expect(views[1]?.threads[0]?.turns).toEqual([
    { id: 'a', created: 22, input: 'question', answer: 'answer' },
  ]);
  expect(views[1]?.groups).toEqual([['chat']]);
  expect(JSON.stringify(views)).not.toMatch(/private|secret|hidden|draft|unconfirmed/);
  expect(() => validateOfflineProject({ ...views[1], key: 'secret' })).toThrow('INVALID');
  await request({ action: 'change', session: 's', state: 'clear', revision: 1, key: 'c' });
  expect(clears).toBe(1);
});
