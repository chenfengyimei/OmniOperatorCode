import { join } from 'node:path';
import { validate } from '@omnioperator/pd-contracts';
import { fault, parseLocal } from '@omnioperator/product-core';
import { projectHost } from '@omnioperator/product-host';
import { privateDirectory } from '@omnioperator/product-transport';
import { credential, provision } from './vault.js';

const root = privateDirectory(process.argv[2] ?? '');
const project = validate('pd07', JSON.parse(process.argv[3] ?? ''));
const directory = privateDirectory(join(root, 'projects', project.id));
function slotDirectory(id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw Error('DENIED');
  return privateDirectory(join(directory, 'model-' + id));
}
const host = projectHost(root, directory, project, {
  read: (slot) => credential(slotDirectory(slot)),
  store: (slot, value) => {
    provision(slotDirectory(slot), 'set', value);
  },
  remove: (slot) => {
    provision(slotDirectory(slot), 'remove');
  },
});
let closing = false;
function close() {
  if (closing) return;
  closing = true;
  void host.close().then(
    () => process.exit(0),
    () => process.exit(1),
  );
}
process.on('disconnect', close);
process.on('SIGTERM', close);
process.on('message', (msg: unknown) => {
  if (msg === 'close') return close();
  if (closing) return;
  const r = parseLocal(msg);
  try {
    const response = host.handle(r);
    if (response instanceof Promise)
      void response.then(
        (result) => process.send?.({ id: r.id, result }),
        (e) => process.send?.({ id: r.id, error: fault(e) }),
      );
    else process.send?.({ id: r.id, result: response });
  } catch (e) {
    process.send?.({ id: r.id, error: fault(e) });
  }
});
