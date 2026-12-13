import { randomUUID } from 'node:crypto';
import { exchange, home } from '@omnioperator/product-transport';
import { operatorRequest, type OperatorCommand } from '@omnioperator/pd-contracts/operator-v1';
export function operate(project: string, command: OperatorCommand, root = home()) {
  return exchange(
    root,
    operatorRequest({
      jsonrpc: '2.0',
      id: randomUUID(),
      method: 'operator.v1',
      params: { ...command, project },
    }),
  );
}
