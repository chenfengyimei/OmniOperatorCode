import { join } from 'node:path';
import { validate } from '@omnioperator/pd-contracts';
import { fault, parseLocal } from '@omnioperator/product-core';
import { projectHost } from '@omnioperator/product-host';
import { privateDirectory } from '@omnioperator/product-transport';
import { credential, provision } from './vault.js';

const root = privateDirectory(process.argv[2] ?? '');
const project = validate('pd07', JSON.parse(process.argv[3] ?? ''));
const projects = privateDirectory(join(root, 'projects'));
const directory = privateDirectory(join(projects, project.id));
function globalSlotDirectory(id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw Error('DENIED');
  return privateDirectory(join(privateDirectory(join(root, 'models')), `model-${id}`));
}
function legacySlotDirectory(owner: string, id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id) || !/^[0-9a-f-]{36}$/.test(owner)) throw Error('DENIED');
  return privateDirectory(join(privateDirectory(join(projects, owner)), `model-${id}`));
}
const host = projectHost(root, directory, project, {
  // Read the new user-level slot first, then fall back to the old project
  // slot so an existing installation is migrated without asking for the key.
  read: (slot, owner) => {
    const global = credential(globalSlotDirectory(slot));
    if (global || !owner) return global;
    const legacy = credential(legacySlotDirectory(owner, slot));
    if (legacy) {
      try {
        provision(globalSlotDirectory(slot), 'set', legacy);
      } catch {
        // The legacy secret remains usable for this project. A later access
        // can retry the user-level migration after the vault is unlocked.
      }
    }
    return legacy;
  },
  store: (slot, value) => {
    provision(globalSlotDirectory(slot), 'set', value);
  },
  remove: (slot) => {
    provision(globalSlotDirectory(slot), 'remove');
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
  let r: ReturnType<typeof parseLocal>;
  try {
    r = parseLocal(msg);
    const response = host.handle(r);
    if (response instanceof Promise)
      void response.then(
        (result) => process.send?.({ id: r.id, result }),
        (e) => process.send?.({ id: r.id, error: fault(e) }),
      );
    else process.send?.({ id: r.id, result: response });
  } catch (e) {
    const id =
      msg && typeof msg === 'object' && typeof (msg as { id?: unknown }).id === 'string'
        ? (msg as { id: string }).id
        : undefined;
    if (id) process.send?.({ id, error: fault(e) });
  }
});
