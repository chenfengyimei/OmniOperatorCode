import { type McpService, validate } from '@omnioperator/ex-contracts';
import { digest } from '@omnioperator/protocols';
import { operations } from './mcp-operations.js';

export interface Transport {
  readonly generation: number;
  readonly target: string;
  readonly kind: McpService['transport'];
  exchange(request: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<unknown>;
  close(): Promise<void>;
}
export interface Decision {
  id: string;
  generation: number;
  target: string;
  method: string;
  input: string;
}
type Content = Record<string, unknown>;
function assert(value: unknown, code = 'INVALID'): asserts value {
  if (!value) throw Error(code);
}
function json(v: unknown): Content {
  assert(v !== null && typeof v === 'object' && !Array.isArray(v));
  return v as Content;
}
export function signature(input: unknown) {
  const key = digest('ex.mcp.v1', input);
  assert(key.ok);
  return key.value;
}
/** Transport and admission come from a trusted assembly. No executable or URL is accepted from model input. */
export function createConnection(
  service: McpService,
  transport: Transport,
  options: {
    valid: (decision: Decision) => boolean;
    accept: (name: string, signature: string, args: Content) => boolean;
    timeout: (ms: number) => AbortSignal;
  },
) {
  const config = validate('ex07', service),
    life = new AbortController();
  let next = 0,
    state: 'new' | 'starting' | 'ready' | 'closed' = 'new';
  const tools = new Map<string, string>(),
    intents = operations();
  const pending = new Set<Promise<unknown>>();
  function check(d: Decision) {
    assert(
      !life.signal.aborted &&
        config.target === transport.target &&
        config.generation === transport.generation &&
        config.transport === transport.kind &&
        options.valid({ ...d }) === true,
      'DENIED',
    );
  }
  async function rpc(method: string, params: Content, notify = false, permitted?: () => boolean) {
    const d = {
      id: config.id,
      generation: config.generation,
      target: config.target,
      method,
      input: signature(params),
    };
    check(d);
    const id = ++next;
    assert(Number.isSafeInteger(id), 'LIMIT');
    const signal = AbortSignal.any([life.signal, options.timeout(config.timeoutMs)]);
    assert(!signal.aborted, 'ABORTED');
    let sent = false;
    const task = Promise.resolve().then(() => {
      check(d);
      if (permitted) assert(permitted(), 'DENIED');
      assert(!signal.aborted, 'ABORTED');
      sent = true;
      return transport.exchange(
        { jsonrpc: '2.0', ...(notify ? {} : { id }), method, params: structuredClone(params) },
        signal,
      );
    });
    pending.add(task);
    const settled = () => pending.delete(task);
    task.then(settled, settled);
    let off = () => {};
    try {
      const cancelled = new Promise<never>((_, reject) => {
        const abort = () => reject(Error('UNKNOWN'));
        signal.addEventListener('abort', abort, { once: true });
        off = () => signal.removeEventListener('abort', abort);
      });
      const value = await Promise.race([task, cancelled]);
      check(d);
      if (permitted) assert(permitted(), 'DENIED');
      if (notify) {
        assert(value === undefined);
        return {};
      }
      const reply = json(value);
      assert(reply['jsonrpc'] === '2.0' && reply['id'] === id && !('error' in reply) && !('method' in reply));
      signature(reply);
      return json(reply['result']);
    } catch {
      if (!sent) throw Error(signal.aborted ? 'ABORTED' : 'DENIED');
      throw Error('UNKNOWN');
    } finally {
      off();
    }
  }
  let closure: Promise<void> | undefined;
  function close() {
    if (closure) return closure;
    state = 'closed';
    life.abort();
    tools.clear();
    closure = Promise.resolve()
      .then(() => transport.close())
      .then(async () => {
        await Promise.allSettled([...pending]);
        intents.clear();
      });
    return closure;
  }
  return {
    async start() {
      assert(state === 'new', 'CONFLICT');
      state = 'starting';
      try {
        const init = await rpc('initialize', {
          protocolVersion: config.protocol,
          capabilities: {},
          clientInfo: { name: 'OmniOperatorCode', version: '1.0.0' },
        });
        assert(init['protocolVersion'] === config.protocol && json(init['capabilities'])['tools'], 'VERSION');
        await rpc('notifications/initialized', {}, true);
        const cursors = new Set<string>();
        let params: Content = {};
        for (;;) {
          const desc = await rpc('tools/list', params);
          const items = desc['tools'];
          assert(Array.isArray(items));
          for (const item of items) {
            const tool = json(item),
              name = tool['name'];
            assert(typeof name === 'string' && json(tool['inputSchema'])['type'] === 'object');
            if (!config.tools.includes(name)) continue;
            assert(!tools.has(name), 'CONFLICT');
            tools.set(name, signature(tool));
          }
          const cursor = desc['nextCursor'];
          if (cursor === undefined) break;
          // Each list response is individually frame-bounded. Prevent a
          // broken server from cycling or keeping initialization open forever.
          assert(typeof cursor === 'string' && cursor && !cursors.has(cursor) && cursors.size < 255, 'LIMIT');
          cursors.add(cursor);
          params = { cursor };
        }
        assert(!life.signal.aborted, 'DENIED');
        state = 'ready';
        return [...tools].map(([name, digest]) => ({ name, digest }));
      } catch (e) {
        await close();
        throw e;
      }
    },
    async invoke(key: string, name: string, raw: Content) {
      assert(typeof key === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(key), 'CONFLICT');
      const s = tools.get(name);
      assert(s && state === 'ready', 'DENIED');
      const args = structuredClone(json(raw));
      const permitted = () => state === 'ready' && options.accept(name, s, structuredClone(args)) === true;
      assert(permitted(), 'DENIED');
      const fingerprint = signature([name, s, args]);
      check({
        id: config.id,
        generation: config.generation,
        target: config.target,
        method: 'tools/call',
        input: signature({ name, arguments: args }),
      });
      return intents.run(key, fingerprint, async () => {
        const r = await rpc('tools/call', { name, arguments: args }, false, permitted);
        const content = r['content'];
        assert(!r['isError'] && Array.isArray(content) && content.length === 1, 'UNKNOWN');
        const first = json(content[0]),
          text = first['text'];
        assert(
          first['type'] === 'text' &&
            typeof text === 'string' &&
            new TextEncoder().encode(text).length <= 4096,
          'LIMIT',
        );
        return text;
      });
    },
    close,
  };
}
