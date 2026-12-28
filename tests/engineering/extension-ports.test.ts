import { expect, test } from 'vitest';
import { createConnection, createSkills, skillDigest, signature } from '@omnioperator/ex-core';
const config = {
  id: 'svc',
  target: 'lab',
  generation: 2,
  protocol: '2025-11-25' as const,
  tools: ['query'],
  timeoutMs: 50,
};
test('skill instructions are scoped, immutable and never grant missing permissions', () => {
  let body = 'Read this',
    live = true;
  const h = createSkills(
    () => live,
    () => body,
  );
  const s = {
    name: 'skill',
    description: 'help',
    content: skillDigest(body),
    version: '1.0.0',
    resources: [],
    capabilities: ['read'],
  };
  expect(() => h.add(s, '../outside')).toThrow();
  h.add(s, 'check/SKILL.md');
  expect(() => h.retrieve('skill', [])).toThrow();
  expect(h.retrieve('skill', ['read']).trust).toBe('untrusted');
  body = 'changed';
  expect(() => h.retrieve('skill', ['read'])).toThrow('STALE');
  live = false;
  expect(h.describe()).toHaveLength(0);
});
for (const kind of ['stdio', 'http'] as const)
  test(kind + ' contract, notification, allowlist, strict generation and no ambiguous retry', async () => {
    const desc = { name: 'query', inputSchema: { type: 'object' } };
    let requests = 0,
      closed = false,
      valid = true;
    const timer = new AbortController();
    const client = createConnection(
      { ...config, transport: kind },
      {
        kind,
        target: 'lab',
        generation: 2,
        async exchange(m) {
          const id = m['id'];
          let result: unknown;
          if (!id) return;
          if (m['method'] === 'initialize')
            result = { protocolVersion: config.protocol, capabilities: { tools: {} } };
          else if (m['method'] === 'tools/list') result = { tools: [desc, { ...desc, name: 'extra' }] };
          else {
            requests++;
            if (requests > 1) return new Promise((r) => timer.signal.addEventListener('abort', () => r({})));
            result = { content: [{ type: 'text', text: 'ok' }] };
          }
          return { jsonrpc: '2.0', id, result };
        },
        async close() {
          closed = true;
        },
      },
      { valid: () => valid, accept: (_, digest) => signature(desc) === digest, timeout: () => timer.signal },
    );
    expect(await client.start()).toEqual([{ name: 'query', digest: signature(desc) }]);
    await expect(client.invoke('no', 'extra', {})).rejects.toThrow();
    expect(await client.invoke('p', 'query', {})).toBe('ok');
    expect(await client.invoke('p', 'query', {})).toBe('ok');
    await expect(client.invoke('p', 'query', { a: 1 })).rejects.toThrow('CONFLICT');
    const pending = client.invoke('r', 'query', {});
    await Promise.resolve();
    timer.abort();
    await expect(pending).rejects.toThrow('UNKNOWN');
    await expect(client.invoke('r', 'query', {})).rejects.toThrow('UNKNOWN');
    expect(requests).toBe(2);
    valid = false;
    await expect(client.invoke('p', 'query', {})).rejects.toThrow();
    await client.close();
    expect(closed).toBe(true);
  });

test('revoking a skill while reading its source cannot return the former body', () => {
  const body = 'Collect the facts';
  let revoke = false;
  const library = createSkills(
    () => true,
    () => {
      if (revoke) library.revoke('facts');
      return body;
    },
  );
  library.add(
    {
      name: 'facts',
      version: '1.0.0',
      description: 'facts',
      content: skillDigest(body),
      resources: [],
      capabilities: [],
    },
    'facts/SKILL.md',
  );
  revoke = true;
  expect(() => library.retrieve('facts', [])).toThrow('DENIED');
  expect(library.describe()).toEqual([]);
});

test('a skill cannot be admitted by a truthy non-boolean approval', () => {
  const body = 'Collect the facts';
  const library = createSkills(
    () => 'false' as unknown as boolean,
    () => body,
  );
  expect(() =>
    library.add(
      {
        name: 'facts',
        version: '1.0.0',
        description: 'facts',
        content: skillDigest(body),
        resources: [],
        capabilities: [],
      },
      'facts/SKILL.md',
    ),
  ).toThrow('DENIED');
});
