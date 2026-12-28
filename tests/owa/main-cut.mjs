// Kill the disposable host only after both journals have recorded the request.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { openProject } from '@omnioperator/owa-composition';
import { gateway } from '@omnioperator/rt-gateway';
import { definition, limits, mock, owner, price } from '../runtime/fixtures.ts';

const settings = JSON.parse(readFileSync(0, 'utf8'));
const runtime = runtimeAdapter({ directory: join(settings.directory, 'runtime') }, (id, profile) => ({
  id,
  identity: owner,
  bindings: [],
  config: { definition, limits, price },
  gateway: gateway(
    mock(() => {
      assert.equal(profile, 'main');
      writeFileSync(join(settings.directory, 'sent'), id, { flag: 'wx', mode: 0o600, flush: true });
      process.kill(process.pid, 'SIGKILL');
      throw Error('cut');
    }),
    { binding: 'main', allow: () => true },
  ),
}));
const p = openProject({
  ...settings,
  runtime,
  authorize: () => true,
  validator: {
    id: 'reject',
    author: 'reviewer',
    version: '1.0.0',
    environment: 'test',
    verify() {
      throw Error('unexpected verification');
    },
  },
});
await p.ready;
await p.connect().submit('lost', { kind: 'consult', text: 'initial question' });
throw Error('did not reach provider');
