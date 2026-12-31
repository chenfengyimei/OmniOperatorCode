import { randomUUID } from 'node:crypto';
import { type ModelConfiguration, modelRequest } from '@omnioperator/pd-contracts/model-v1';
import { exchange, home } from '@omnioperator/product-transport';
import { type ModelBinding, modelBinding, type ModelScope, modelScope } from '@omnioperator/wb-contracts';
import type { Client, ModelSettings, Project } from './index.js';
import { workbench } from './workbench-v1.js';

// The CLI can configure the same two destinations as PD05 without gaining
// general-purpose workbench access or sending secrets in command arguments.
export async function configureProjectModel(
  project: Project,
  configuration: ModelConfiguration,
  root = home(),
): Promise<ModelBinding> {
  const current = await project.status();
  if (!current.trusted || current.id !== project.id || current.revision !== project.info.revision)
    throw Error('DENIED');
  const request = modelRequest({
    jsonrpc: '2.0',
    id: randomUUID(),
    method: 'model.configure.v1',
    params: { ...configuration, project: project.id, trust: current.revision },
  });
  const saved = modelBinding(await exchange(root, request));
  const expected = request.params;
  if (
    saved.project !== expected.project ||
    saved.revision !== expected.revision + 1 ||
    saved.provider !== expected.provider ||
    saved.model !== expected.model ||
    saved.endpoint !== expected.endpoint ||
    (['tokens', 'cost', 'rate'] as const).some((k) => expected[k] !== undefined && expected[k] !== saved[k])
  )
    throw Error('REVIEW');
  return saved;
}

export async function projectModel(
  client: Client,
  project: Project,
  root?: string,
): Promise<ModelSettings | ModelScope['model']> {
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
