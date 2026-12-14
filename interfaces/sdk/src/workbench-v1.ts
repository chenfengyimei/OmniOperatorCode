import { randomUUID } from 'node:crypto';
import { exchange, home } from '@omnioperator/product-transport';
import { type WorkbenchRequest, workbenchRequest } from '@omnioperator/wb-contracts';
export function workbench(params: WorkbenchRequest['params'], root = home()) {
  return exchange(
    root,
    workbenchRequest({ jsonrpc: '2.0', id: randomUUID(), method: 'workbench.v1', params }),
  );
}
export function webProfile() {
  return home();
}
