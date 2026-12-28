import { expect, test } from 'vitest';
import {
  appHostProtocolVersion,
  validateAppHostEvent,
  validateAppHostRequest,
  validateAppHostResponse,
} from '@omnioperator/protocols/app-host-v1';

const request = {
  protocol: 'app-host.v1' as const,
  version: appHostProtocolVersion,
  id: 'request-1',
  capability: 'notifications' as const,
  action: 'show',
  args: { title: '完成' },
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
