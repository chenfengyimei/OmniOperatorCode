import { randomUUID } from 'node:crypto';
import { exchange, home } from '@omnioperator/product-transport';
import { collaborationRequest, type Collaboration } from '@omnioperator/pd-contracts/collaboration-v1';
export type { Collaboration };
export { caseKinds, edits, queries } from '@omnioperator/pd-contracts/collaboration-v1';
export function collaborate(project: string, command: Collaboration, root = home()) {
  return exchange(
    root,
    collaborationRequest({
      jsonrpc: '2.0',
      id: randomUUID(),
      method: 'collaboration.v1',
      params: { ...command, project },
    }),
  );
}
