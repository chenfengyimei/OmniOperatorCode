// Only for the temporary gateway in an explicit Firefox BiDi browser test.
// Observe the bytes the gateway actually reads. Do not sign or replay a POST.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import type { IncomingMessage, ServerResponse } from 'node:http';

export type Packet = {
  packet: unknown;
  response: ServerResponse;
  drop: (onDrop: (reply: unknown) => void, onClose: (lost: boolean) => void) => void;
};

export function watchWorkbench(origin: string, inspect: (packet: Packet) => void | Promise<void>) {
  const url = new URL(origin);
  assert(url.hostname === '127.0.0.1' && url.protocol === 'http:' && url.port && url.origin === origin);
  const incoming = channel('http.server.request.start');
  const dropped = new Map<string, string>();
  const repeats: { samePacket: true; accepted: unknown; error: unknown }[] = [];
  function capture(event: unknown) {
    const { request: req, response } = event as { request: IncomingMessage; response: ServerResponse };
    if (
      req.socket.localPort !== Number(url.port) ||
      req.socket.remoteAddress !== '127.0.0.1' ||
      req.method !== 'POST' ||
      req.url !== '/workbench/v1' ||
      req.headers.origin !== origin ||
      req.headers.host !== url.host ||
      !(Number(req.headers['content-length']) <= 65536)
    )
      return;
    const read = req[Symbol.asyncIterator].bind(req);
    req[Symbol.asyncIterator] = async function* () {
      const chunks: Buffer[] = [];
      for await (const part of { [Symbol.asyncIterator]: read }) chunks.push(part);
      const bytes = Buffer.concat(chunks);
      const packet = JSON.parse(bytes.toString());
      const { request } = packet;
      assert(typeof request === 'string');
      const fingerprint = () => {
        const proof = req.headers['x-omni-proof'];
        assert(typeof proof === 'string');
        return createHash('sha256').update(proof).update(bytes).digest('hex');
      };
      const end = response.end.bind(response);
      // Firefox may retry an identical packet after loss before the headers.
      // A second browser command must still be counted as a separate attempt.
      const digest = dropped.get(request);
      if (digest) {
        assert(fingerprint() === digest, 'Changed signed packet reused a request ID');
        response.end = (data?: unknown) => {
          assert(typeof data === 'string');
          const reply = JSON.parse(data);
          assert(reply.request === request && !reply.ok);
          repeats.push({ samePacket: true, accepted: reply.accepted, error: reply.error });
          return end(data);
        };
      } else {
        await inspect({
          packet,
          response,
          drop(onDrop, onClose) {
            assert(!dropped.has(request));
            response.end = (data?: unknown) => {
              assert(typeof data === 'string');
              const result = JSON.parse(data);
              assert(result.request === request);
              dropped.set(request, fingerprint());
              response.once('close', () => onClose(!response.writableFinished));
              onDrop(result);
              response.destroy();
              return response;
            };
          },
        });
      }
      yield* chunks;
      return undefined;
    };
  }
  incoming.subscribe(capture);
  return {
    repeats,
    close() {
      incoming.unsubscribe(capture);
      dropped.clear();
    },
  };
}
