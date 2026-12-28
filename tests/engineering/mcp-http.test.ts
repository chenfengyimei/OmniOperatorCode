import { once } from 'node:events';
import { createServer } from 'node:http';
import { createConnection, httpTransport, signature } from '@omnioperator/ex-core';
import { expect, test } from 'vitest';

const service = {
  id: 'mcp',
  transport: 'http' as const,
  protocol: '2025-11-25' as const,
  generation: 1,
  target: 'loopback',
  tools: ['echo'],
  timeoutMs: 2500,
};
const desc = { name: 'echo', inputSchema: { type: 'object' } };
for (const change of ['none', 'paging', 'session', 'redirect', 'truncated'])
  test('streamable HTTP on loopback: ' + change, async () => {
    const seen: string[] = [];
    let valid = true;
    const server = createServer(async (req, res) => {
      if (req.url !== '/rpc' || req.headers.authorization) valid = false;
      if (
        seen.length &&
        (req.headers['mcp-session-id'] !== 'server-session' ||
          req.headers['mcp-protocol-version'] !== service.protocol)
      )
        valid = false;
      if (req.method === 'DELETE') {
        seen.push('delete');
        res.writeHead(204).end();
        return;
      }
      let data = '';
      for await (const c of req) data += c;
      const { id, method, params } = JSON.parse(data);
      seen.push(method);
      const reply = (result: unknown) => JSON.stringify({ id, jsonrpc: '2.0', result });
      if (method === 'initialize') {
        res.setHeader('Mcp-Session-Id', 'server-session');
        res.setHeader('Content-Type', 'application/json');
        res.end(reply({ capabilities: { tools: {} }, protocolVersion: service.protocol }));
      } else if (!id) res.writeHead(202).end();
      else {
        const listing = method === 'tools/list';
        if (!listing && change === 'redirect') {
          res.writeHead(307, { Location: '/other' }).end();
          return;
        }
        if (!listing && change === 'session') res.setHeader('Mcp-Session-Id', 'other');
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(': ping\r\n\r\ndata: ');
        const firstPage = change === 'paging' && listing && seen.length === 3;
        if (change === 'paging' && listing && !firstPage && params.cursor !== 'next-group') valid = false;
        const page = firstPage ? { tools: [], nextCursor: 'next-group' } : { tools: [desc] };
        res.write(reply(listing ? page : { content: [{ type: 'text', text: 'ok' }] }));
        res.end(!listing && change === 'truncated' ? '' : '\r\n\r\n');
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error();
    const endpoint = 'http://127.0.0.1:' + addr.port + '/rpc';
    const port = {
      local: true,
      endpoint,
      send: (uri: string, init: RequestInit) => fetch(uri, init),
      timeout: AbortSignal.timeout,
      allow: (target: string, url: string) => target === 'loopback' && url === endpoint,
    };
    try {
      expect(() => httpTransport(service, { ...port, endpoint: 'http://example.invalid/rpc' })).toThrow();
      const session = createConnection(service, httpTransport(service, port), {
        valid: () => true,
        timeout: AbortSignal.timeout,
        accept: (_name, d) => d === signature(desc),
      });
      await session.start();
      const success = change === 'none' || change === 'paging';
      if (success) expect(await session.invoke('operation', 'echo', {})).toBe('ok');
      else await expect(session.invoke('operation', 'echo', {})).rejects.toThrow('UNKNOWN');
      await session.close();
      expect(seen).toEqual([
        'initialize',
        'notifications/initialized',
        'tools/list',
        ...(change === 'paging' ? ['tools/list'] : []),
        'tools/call',
        ...(success ? ['delete'] : []),
      ]);
      expect(valid).toBe(true);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
