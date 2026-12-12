import { expect, test } from 'vitest';
import { ProcessSupervisor } from '@omnioperator/sb-process';
import { ok } from '@omnioperator/protocols';
import type { Handle } from '@omnioperator/sb-contracts';
import { fixtures, MockProvider, signal, unwrap } from './fixtures.js';

test('supervisor keeps ownership until a full matching stop proof arrives', async () => {
  const backend = new MockProvider(),
    s = new ProcessSupervisor(backend);
  const { sb01: a, sb03: p, sb11: e } = fixtures();
  const raw = unwrap(await backend.create(a, p));
  const h = unwrap(s.bind(a, raw));
  expect((await s.execute(raw, signal)).ok).toBe(false);
  expect(s.bind(a, raw).ok).toBe(false);
  expect(unwrap(await s.execute(h, signal)).evidence.stopped).toBe(false);
  expect((await s.execute(h, signal)).ok).toBe(false);
  const stop = backend.destroy.bind(backend);
  backend.destroy = async () => ok({ ...e, attempt: { ...a, fence: 2 } });
  expect((await s.destroy(h)).ok).toBe(false);
  expect(s.active()).toBe(1);
  backend.destroy = async () => {
    throw Error('disconnected');
  };
  expect((await s.destroy(h)).ok).toBe(false);
  expect(s.active()).toBe(1);
  backend.destroy = stop;
  const [x, y] = await Promise.all([s.destroy(h), s.destroy(h)]);
  expect(unwrap(x).stopped).toBe(true);
  expect(y).toEqual(x);
  expect(backend.calls).toEqual({ execute: 1, cancel: 1, destroy: 1 });
  expect(s.active()).toBe(0);
  expect((await s.destroy({} as Handle)).ok).toBe(false);
});
test('revocation during registration of cancellation prevents dispatch', async () => {
  const backend = new MockProvider(),
    s = new ProcessSupervisor(backend);
  const { sb01: a, sb03: p } = fixtures();
  const h = unwrap(s.bind(a, unwrap(await backend.create(a, p))));
  let detached = false;
  const r = await s.execute(h, {
    aborted: false,
    onCancel(listener) {
      listener();
      return () => {
        detached = true;
      };
    },
  });
  expect(r.ok).toBe(false);
  expect(backend.calls.execute).toBe(0);
  expect(detached).toBe(true);
  expect(unwrap(await s.destroy(h)).stopped).toBe(true);
});
