import { createConnection } from '@omnioperator/ex-core';
import { expect, test } from 'vitest';

const service = {
  id: 'source',
  transport: 'stdio' as const,
  target: 'tools',
  generation: 1,
  protocol: '2025-11-25' as const,
  tools: ['query'],
  timeoutMs: 1000,
};
const query = { name: 'query', inputSchema: { type: 'object' } };
const other = { ...query, name: 'unrelated' };
function connection(
  list: (cursor?: string) => object = () => ({ tools: [query] }),
  policy: { valid?: () => boolean; accept?: () => boolean } = {},
) {
  const pages: (string | undefined)[] = [];
  let sent = 0,
    closed = 0;
  const timer = new AbortController();
  const client = createConnection(
    service,
    {
      generation: service.generation,
      target: service.target,
      kind: service.transport,
      async exchange(request) {
        const id = request['id'];
        if (id === undefined) return;
        const reply = (result: unknown) => ({ id, jsonrpc: '2.0', result });
        switch (request['method']) {
          case 'initialize':
            return reply({ protocolVersion: service.protocol, capabilities: { tools: {} } });
          case 'tools/list': {
            const { cursor } = request['params'] as { cursor?: string };
            pages.push(cursor);
            return reply(list(cursor));
          }
          case 'tools/call': {
            sent++;
            return reply({ content: [{ type: 'text', text: String(sent) }] });
          }
          default:
            throw Error('Unexpected call');
        }
      },
      async close() {
        closed++;
      },
    },
    {
      valid: policy.valid ?? (() => true),
      accept: policy.accept ?? (() => true),
      timeout: () => timer.signal,
    },
  );
  return { client, pages, sent: () => sent, closed: () => closed };
}

test('authorized tools may be on a later page and unrelated tools stay hidden', async () => {
  const f = connection((cursor) => (cursor ? { tools: [query] } : { tools: [other], nextCursor: 'next' }));
  try {
    expect(await f.client.start()).toMatchObject([{ name: 'query' }]);
    expect(f.pages).toEqual([undefined, 'next']);
    expect(await f.client.invoke('key', 'query', {})).toBe('1');
    await expect(f.client.invoke('other', 'unrelated', {})).rejects.toThrow('DENIED');
  } finally {
    await f.client.close();
  }
});

test.each(['duplicate', 'cycle'])(
  'an invalid second tool page (%s) never publishes a partial catalog',
  async (change) => {
    const f = connection((cursor) =>
      cursor && change === 'duplicate'
        ? { tools: [query] }
        : { tools: change === 'duplicate' ? [query] : [other], nextCursor: 'repeat' },
    );
    await expect(f.client.start()).rejects.toThrow(change === 'duplicate' ? 'CONFLICT' : 'LIMIT');
    expect(f.pages).toEqual([undefined, 'repeat']);
    expect(f.closed()).toBe(1);
    await expect(f.client.invoke('key', 'query', {})).rejects.toThrow('DENIED');
    expect(f.sent()).toBe(0);
  },
);

test.each(['valid', 'accept'] as const)('non-boolean %s cannot authorize a dispatch', async (field) => {
  const f = connection(undefined, { [field]: () => 'false' });
  try {
    if (field === 'valid') await expect(f.client.start()).rejects.toThrow('DENIED');
    else {
      await f.client.start();
      await expect(f.client.invoke('call', 'query', {})).rejects.toThrow('DENIED');
    }
    expect(f.sent()).toBe(0);
  } finally {
    await f.client.close();
  }
});

test('a tool withdrawal after dispatch rejects the reply and never reissues the same intent', async () => {
  let active = true;
  const f = connection(undefined, { accept: () => active });
  try {
    await f.client.start();
    const pending = f.client.invoke('write', 'query', {});
    await Promise.resolve();
    expect(f.sent()).toBe(1);
    active = false;
    await expect(pending).rejects.toThrow('UNKNOWN');
    active = true;
    await expect(f.client.invoke('write', 'query', {})).rejects.toThrow('UNKNOWN');
    expect(f.sent()).toBe(1);
  } finally {
    await f.client.close();
  }
});

test('a connection can span the old request counter without reusing an old operation key', async () => {
  const f = connection();
  try {
    await f.client.start();
    for (let i = 0; i < 4097; i++) await f.client.invoke('op-' + i, 'query', {});
    expect(f.sent()).toBe(4097);
    expect(await f.client.invoke('op-4096', 'query', {})).toBe('4097');
    await expect(f.client.invoke('op-0', 'query', {})).rejects.toThrow('STALE');
    await expect(f.client.invoke('op-0', 'query', { other: true })).rejects.toThrow('CONFLICT');
    expect(f.sent()).toBe(4097);
  } finally {
    await f.client.close();
  }
});

test('simultaneous consumers share a single invocation and a changed input conflicts', async () => {
  const f = connection();
  try {
    await f.client.start();
    const one = f.client.invoke('op', 'query', { id: 1 });
    const two = f.client.invoke('op', 'query', { id: 1 });
    await expect(f.client.invoke('op', 'query', { id: 2 })).rejects.toThrow('CONFLICT');
    expect(await Promise.all([one, two])).toEqual(['1', '1']);
    expect(f.sent()).toBe(1);
  } finally {
    await f.client.close();
  }
});
test('revoked tool admission before the transport task begins prevents sending', async () => {
  let active = true;
  const f = connection(undefined, { accept: () => active });
  try {
    await f.client.start();
    const pending = f.client.invoke('read', 'query', {});
    active = false;
    await expect(pending).rejects.toThrow('DENIED');
    expect(f.sent()).toBe(0);
  } finally {
    await f.client.close();
  }
});
