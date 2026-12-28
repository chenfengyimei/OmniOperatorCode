import {
  appHostProtocolVersion,
  validateAppHostEvent,
  validateAppHostRequest,
  validateAppHostResponse,
} from '@omnioperator/protocols/app-host-v1';
import { expect, test } from 'vitest';

const request = {
  protocol: 'app-host.v1' as const,
  version: appHostProtocolVersion,
  id: 'request-1',
  capability: 'notifications' as const,
  action: 'show',
  args: { reason: 'approval' },
  cancellable: false,
};

test('app-host.v1 validates and detaches a request', () => {
  const copy = validateAppHostRequest(request);
  expect(copy).toEqual(request);
  expect(copy).not.toBe(request);
  expect(() => validateAppHostRequest({ ...request, version: '9.0.0' })).toThrow('VERSION');
  expect(() => validateAppHostRequest({ ...request, capability: 'execute' })).toThrow('INVALID');
  expect(() => validateAppHostRequest({ ...request, args: [] })).toThrow('INVALID');
});

test('app-host.v1 keeps response errors typed and rejects malformed responses', () => {
  const ok = validateAppHostResponse({
    protocol: 'app-host.v1',
    version: appHostProtocolVersion,
    id: request.id,
    ok: true,
    value: { delivered: true },
  });
  expect(ok).toMatchObject({ ok: true, value: { delivered: true } });
  const denied = validateAppHostResponse({
    protocol: 'app-host.v1',
    version: appHostProtocolVersion,
    id: request.id,
    ok: false,
    error: { code: 'DENIED', retryable: false },
  });
  expect(denied).toMatchObject({ ok: false, error: { code: 'DENIED', retryable: false } });
  expect(() => validateAppHostResponse({ ...denied, error: { code: 'EXEC', retryable: false } })).toThrow(
    'INVALID',
  );
});

test('host events require increasing positive sequence values and known topics', () => {
  const event = validateAppHostEvent({
    protocol: 'app-host.v1',
    version: appHostProtocolVersion,
    sequence: 1,
    topic: 'connection.changed',
    value: { state: 'online' },
  });
  expect(event.sequence).toBe(1);
  expect(() => validateAppHostEvent({ ...event, sequence: 0 })).toThrow('INVALID');
  expect(() => validateAppHostEvent({ ...event, topic: 'arbitrary' })).toThrow('INVALID');
});

import { browserHostTransport, WorkbenchClient } from '@omnioperator/workbench-client';

test('rejects unknown actions, extra fields, arbitrary paths and retrying an unknown effect', () => {
  for (const invalid of [
    { action: 'execute' },
    { path: '/tmp' },
    { args: { reason: 'approval', path: '/tmp' } },
    { capability: 'clipboard', action: 'readText', args: {} },
  ]) {
    expect(() => validateAppHostRequest({ ...request, ...invalid })).toThrow('INVALID');
  }
  expect(() =>
    validateAppHostResponse({
      protocol: request.protocol,
      version: request.version,
      id: request.id,
      ok: false,
      error: { code: 'UNKNOWN', retryable: true },
    }),
  ).toThrow('INVALID');
});

test('requires a matching response and detects missing events without replaying duplicates', async () => {
  let id = 'another';
  const host = browserHostTransport(
    () => request.id,
    async () => ({
      protocol: request.protocol,
      version: request.version,
      id,
      ok: false,
      error: { code: 'DENIED', retryable: false },
    }),
    async () => {
      throw Error('UNAVAILABLE');
    },
    async function* () {
      for (const sequence of [1, 1, 3])
        yield {
          protocol: request.protocol,
          version: request.version,
          sequence,
          topic: 'window.changed',
          value: null,
        };
    },
  );
  const client = new WorkbenchClient({
    transport: {
      async request() {
        throw Error('unexpected');
      },
    },
    host,
  });
  const invoke = () => client.hostInvoke(request.capability, request.action, request.args);
  await expect(invoke()).rejects.toMatchObject({ code: 'CONFLICT', accepted: 'unknown' });
  id = request.id;
  await expect(invoke()).rejects.toMatchObject({ code: 'DENIED', accepted: 'no' });
  const seen: number[] = [];
  client.subscribe((e) => seen.push(e.sequence));
  await expect(client.observeHost()).rejects.toMatchObject({ code: 'CONFLICT' });
  expect(seen).toEqual([1]);
});
