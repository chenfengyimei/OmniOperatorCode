import { createServer, type ServerResponse } from 'node:http';
import type { Frame } from '@omnioperator/rt-contracts';
export interface Wire {
  model: string;
  messages: { role: string; content: string; tool_call_id?: string; tool_calls?: unknown[] }[];
  tools?: { function: { name: string } }[];
  stream: boolean;
}
export async function serve(handler: (input: Wire, res: ServerResponse) => void) {
  const seen: Wire[] = [];
  const server = createServer(async (req, res) => {
    if (req.url !== '/v1/chat/completions' || req.method !== 'POST' || req.headers.authorization) {
      res.writeHead(400).end();
      return;
    }
    let body = '';
    for await (const part of req) body += part;
    const input: Wire = JSON.parse(body);
    seen.push(input);
    handler(input, res);
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error();
  return {
    seen,
    base: 'http://127.0.0.1:' + addr.port + '/v1',
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
export function sse(res: ServerResponse, frames: Frame[]) {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
  res.write(': heartbeat\r\n\r\n');
  for (const f of frames) {
    const delta =
      f.kind === 'call'
        ? {
            tool_calls: [
              {
                index: f.index,
                id: f.id,
                type: 'function',
                function: { name: f.name, arguments: f.arguments },
              },
            ],
          }
        : f.kind === 'text'
          ? { content: f.text }
          : {};
    const data =
      f.kind === 'done'
        ? '[DONE]'
        : JSON.stringify(
            f.usage
              ? {
                  choices: [],
                  usage: {
                    prompt_tokens: f.usage.input,
                    completion_tokens: f.usage.output,
                    prompt_tokens_details: { cached_tokens: f.usage.cached },
                    completion_tokens_details: { reasoning_tokens: f.usage.reasoning },
                  },
                }
              : { choices: [{ index: 0, delta, finish_reason: f.finish ?? null }] },
          );
    const bytes = Buffer.from('data: ' + data + '\r\n\r\n');
    res.write(bytes.subarray(0, 9));
    res.write(bytes.subarray(9));
  }
  res.end();
}
