import { type McpService, validate } from '@omnioperator/ex-contracts';
import { signature, type Transport } from './mcp.js';

export interface HttpPort {
  readonly endpoint: string;
  readonly local: boolean;
  /** A trusted gateway binds the target, resolved address, approvals and any credential. No redirected requests. */
  send(endpoint: string, init: RequestInit): Promise<Response>;
  allow(target: string, endpoint: string, operation: string, input: string): boolean;
  timeout(ms: number): AbortSignal;
}
function check(x: unknown): asserts x {
  if (!x) throw Error('TRANSPORT');
}
async function read(response: Response, sse: boolean) {
  const reader = response.body?.getReader();
  check(reader);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let chunk = '',
    size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      check(size <= 65536);
      chunk += decoder.decode(next.value, { stream: true });
      if (sse) {
        for (;;) {
          const boundary = /\r?\n\r?\n/.exec(chunk);
          if (!boundary) break;
          const frame = chunk.slice(0, boundary.index);
          chunk = chunk.slice(boundary.index + boundary[0].length);
          const data = frame
            .split(/\r?\n/)
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trimStart())
            .join('\n');
          if (data) return JSON.parse(data);
        }
      }
    }
    check(!sse);
    return JSON.parse(chunk + decoder.decode());
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
/** Single-response Streamable HTTP subset. Never reconnect or resend a lost invocation. */
export function httpTransport(raw: McpService, port: HttpPort): Transport {
  const service = validate('ex07', raw);
  check(service.transport === 'http' && service.protocol === '2025-11-25');
  const endpoint = port.endpoint,
    u = new URL(endpoint);
  check(u.href === endpoint && !u.username && !u.password && !u.search && !u.hash);
  check(port.local ? u.protocol === 'http:' && u.hostname === '127.0.0.1' : u.protocol === 'https:');
  let token: string | undefined,
    initialized = false,
    closed = false;
  async function request(
    method: 'POST' | 'DELETE',
    signal: AbortSignal,
    rpc?: Readonly<Record<string, unknown>>,
  ) {
    const action = rpc ? String(rpc['method']) : 'close';
    check(!signal.aborted && port.allow(service.target, endpoint, action, signature(rpc ?? {})) === true);
    const headers: Record<string, string> = { Accept: 'application/json, text/event-stream' };
    if (initialized) headers['MCP-Protocol-Version'] = service.protocol;
    if (token) headers['Mcp-Session-Id'] = token;
    if (rpc) headers['Content-Type'] = 'application/json';
    const r = await port.send(endpoint, {
      method,
      headers,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal,
      ...(rpc ? { body: JSON.stringify(rpc) } : {}),
    });
    try {
      check(!r.redirected && r.url === endpoint);
      if (method === 'DELETE') {
        check(r.ok || r.status === 405);
        return;
      }
      check(!closed && r.ok && rpc);
      const next = r.headers.get('mcp-session-id');
      if (next !== null) check(/^[\x21-\x7e]{1,256}$/.test(next) && (!initialized || next === token));
      if (!('id' in rpc)) {
        check(r.status === 202);
        return;
      }
      const type = r.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
      check(type === 'application/json' || type === 'text/event-stream');
      const value = await read(r, type === 'text/event-stream');
      check(
        !closed && !signal.aborted && port.allow(service.target, endpoint, action, signature(rpc)) === true,
      );
      if (!initialized) {
        token = next ?? undefined;
        initialized = true;
      }
      return value;
    } finally {
      if (!r.bodyUsed) await r.body?.cancel().catch(() => {});
    }
  }
  return Object.freeze({
    target: service.target,
    generation: service.generation,
    kind: 'http' as const,
    async exchange(m: Readonly<Record<string, unknown>>, signal: AbortSignal) {
      check(!closed && (initialized ? m['method'] !== 'initialize' : m['method'] === 'initialize'));
      try {
        return await request('POST', signal, m);
      } catch {
        closed = true;
        token = undefined;
        throw Error('UNKNOWN');
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      try {
        if (token) await request('DELETE', port.timeout(service.timeoutMs));
      } catch {
        throw Error('UNKNOWN');
      } finally {
        token = undefined;
      }
    },
  });
}
