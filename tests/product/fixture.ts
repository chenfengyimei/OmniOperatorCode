import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { withTempDirectory } from '@omnioperator/testing';
import { connect, type Client, type Project } from '@omnioperator/product-sdk';
import { startDaemon } from '@omnioperator/product-daemon';
import { createServer } from 'node:http';
export function lab(
  fn: (ctx: {
    root: string;
    path: string;
    client: Client;
    p: Project;
    stop: () => Promise<void>;
  }) => Promise<void>,
) {
  return withTempDirectory(async (tmp) => {
    const root = join(realpathSync(tmp), 'state'),
      path = join(realpathSync(tmp), 'project');
    mkdirSync(path);
    const host = await startDaemon(root);
    try {
      const client = await connect({ root, start: false });
      const first = await client.projects.open({ path });
      await first.trust(true, 'trust');
      const p = await client.projects.open({ path });
      try {
        await fn({ root, path, client, p, stop: host.close });
      } finally {
        client.close();
      }
    } finally {
      await host.close();
    }
  });
}
export async function loopbackModel(complete = true) {
  const received: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (s) => {
      body += s;
    });
    req.on('end', () => {
      received.push(body);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunks = [
        { choices: [{ index: 0, delta: { content: '回答内容' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 15, completion_tokens: 6, total_tokens: 21 } },
      ];
      for (const chunk of chunks.slice(0, complete ? 3 : 1))
        res.write('data: ' + JSON.stringify(chunk) + '\n\n');
      res.end(complete ? 'data: [DONE]\n\n' : '');
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const info = server.address();
  if (!info || typeof info === 'string') throw Error('server');
  return {
    port: info.port,
    received,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
export async function localModel(client: Client, p: Project, complete = true, tokens = 50000) {
  const service = await loopbackModel(complete);
  try {
    await client.call('model.set', {
      project: p.id,
      provider: 'local',
      endpoint: 'http://127.0.0.1:' + service.port + '/v1',
      model: 'local',
      cost: 100000,
      rate: 1000000,
      tokens,
      key: 'config',
      revision: 0,
    });
  } catch (e) {
    service.close();
    throw e;
  }
  return service;
}
