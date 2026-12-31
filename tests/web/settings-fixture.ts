import { randomUUID } from 'node:crypto';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import type { WorkbenchRequest } from '@omnioperator/wb-contracts';

export async function open(root: string, project: string, trust: number) {
  const { generation } = (await workbench(
    { project, trust, generation: 0, body: { action: 'open' } },
    root,
  )) as { generation: number };
  return <T = unknown>(body: WorkbenchRequest['params']['body']) =>
    workbench({ project, trust, generation, body }, root) as Promise<T>;
}
export const local = () =>
  ({
    action: 'modelConfigure',
    provider: 'local',
    port: 11434,
    name: 'Local',
    model: 'offline',
    key: randomUUID(),
    revision: 0,
  }) as const;
