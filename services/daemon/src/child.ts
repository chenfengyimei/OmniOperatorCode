import { projectHost } from '@omnioperator/product-host';
import { fault, parseLocal } from '@omnioperator/product-core';
import { validate } from '@omnioperator/pd-contracts';
import { join } from 'node:path';
import { privateDirectory } from '@omnioperator/product-transport';

const root = privateDirectory(process.argv[2] ?? '');
const project = validate('pd07', JSON.parse(process.argv[3] ?? ''));
const host = projectHost(root, privateDirectory(join(root, 'projects', project.id)), project);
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
