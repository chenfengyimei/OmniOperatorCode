import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { signature } from '@omnioperator/ex-core';

// The only private key is generated in the lab's disposable state, outside the project.
export async function httpsFixture(
  dir: string,
  mode: 'normal' | 'redirect' | 'wait' | 'disconnect' = 'normal',
) {
  const config = join(dir, 'cert.cnf'),
    key = join(dir, 'key.pem'),
    cert = join(dir, 'cert.pem');
  writeFileSync(
    config,
    '[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n',
  );
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-config',
      config,
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore' },
  );
  const ca = readFileSync(cert, 'utf8');
  const desc = { name: 'echo', inputSchema: { type: 'object' } };
  const seen: string[] = [];
  const waiting = Promise.withResolvers<void>();
  const disconnected = Promise.withResolvers<boolean>();
  const server = createServer({ cert: ca, key: readFileSync(key) }, async (req, res) => {
    if (
      req.url !== '/mcp' ||
      req.headers.authorization ||
      req.headers.cookie ||
      (seen.length &&
        (req.headers['mcp-session-id'] !== 'sample' || req.headers['mcp-protocol-version'] !== '2025-11-25'))
    )
      return res.writeHead(403).end();
    if (req.method === 'DELETE') {
      seen.push('delete');
      return res.writeHead(204).end();
    }
    let text = '';
    for await (const c of req) text += c;
    const { method, id, params } = JSON.parse(text);
    seen.push(method);
    if (method === 'notifications/initialized') return res.writeHead(202).end();
    if (method === 'initialize') res.setHeader('Mcp-Session-Id', 'sample');
    else if (
      method !== 'tools/list' &&
      (method !== 'tools/call' || params.name !== 'echo' || params.arguments.value !== 'hello')
    )
      return res.writeHead(400).end();
    if (method === 'tools/call') {
      if (mode === 'redirect') return res.writeHead(307, { Location: '/unexpected' }).end();
      if (mode === 'disconnect') {
        res.destroy();
        return;
      }
      if (mode === 'wait') {
        res.once('close', () => disconnected.resolve(!res.writableFinished));
        waiting.resolve();
        return;
      }
    }
    const result =
      method === 'initialize'
        ? { capabilities: { tools: {} }, protocolVersion: '2025-11-25' }
        : method === 'tools/list'
          ? { tools: [desc] }
          : { content: [{ type: 'text', text: 'verified-hello' }] };
    return res
      .writeHead(200, { 'Content-Type': 'text/event-stream' })
      .end('data: ' + JSON.stringify({ id, jsonrpc: '2.0', result }) + '\r\n\r\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('missing address');
  return {
    route: {
      endpoint: 'https://127.0.0.1:' + address.port + '/mcp',
      ca,
      descriptor: signature(desc),
      value: 'hello',
    },
    seen,
    waiting: waiting.promise,
    disconnected: disconnected.promise,
    close: () => server.close(),
  };
}
