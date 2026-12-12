import { expect, test } from 'vitest';
import { hash } from '@omnioperator/cp-core';
import { offlineModule } from './inputs.js';
test('offline dependencies bind the exact lock, snapshot, origin, scope and toolchain', () => {
  const f = offlineModule({
    project: 'p',
    workspace: 'w',
    actor: 'dev',
    assignment: 'a',
    revision: 1,
    generation: 1,
    policy: 'p',
    read: ['.'],
    write: ['src'],
    tools: ['read', 'dependencies'],
    expires: 4000000000000,
  });
  expect(f.mount().entries).toHaveLength(4);
  for (const delta of [
    { origin: 'elsewhere' },
    { toolchain: hash('foreign') },
    { lock: hash('foreign') },
    { allowScripts: true },
  ])
    expect(() => f.mount({ ...f.plan, ...delta })).toThrow();
  expect(() => f.mount(f.plan, { ...f.module, files: [['index.js', 'foreign']] })).toThrow('UNVERIFIED');
  expect(() => f.mount(f.plan, { ...f.module, receipt: 'bad' })).toThrow('UNVERIFIED');
  f.ports.authorized = () => false;
  expect(() => f.mount()).toThrow('DENIED');
  f.ports.authorized = () => true;
  f.ports.current = () => hash('revoked');
  expect(() => f.mount()).toThrow('STALE');
});
