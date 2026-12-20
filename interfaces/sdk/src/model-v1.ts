// Read a WB-only binding without extending the frozen PD13 response or
// exposing the general-purpose workbench transport to the terminal.
import { modelScope } from '@omnioperator/wb-contracts';
import type { Client, Project } from './index.js';
import { workbench } from './workbench-v1.js';

export async function projectModel(client: Client, project: Project, root?: string) {
  try {
    return await client.call('model.get', { project: project.id });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'VERSION') throw error;
  }
  const current = await project.status();
  if (!current.trusted) throw Error('DENIED');
  const params = { project: project.id, trust: current.revision };
  const open = await workbench({ ...params, generation: 0, body: { action: 'open' } }, root);
  if (!open || typeof open !== 'object' || !('generation' in open) || typeof open.generation !== 'number')
    throw Error('VERSION');
  const scope = await workbench(
    { ...params, generation: open.generation, body: { action: 'modelScope' } },
    root,
  );
  return modelScope(scope).model;
}
