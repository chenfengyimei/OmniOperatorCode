import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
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

export function syntheticEngine(root: string, guest: string) {
  const sha = (data: string) => createHash('sha256').update(data).digest('hex');
  const write = (file: string, value: string) => writeFileSync(file, value, { mode: 0o600 });
  // Private metadata only. The fixture cannot run a tool or contact a guest.
  const hash = 'a'.repeat(64);
  const manifest = JSON.stringify({ image: 'sha256:' + hash, executableDigest: hash });
  const bridge = JSON.stringify({
    instance: 'omnicode-123456789012',
    boot: randomUUID(),
    machine: hash,
    packageDigest: hash,
    launcher: hash,
    program: join(guest, 'unavailable'),
  });
  write(join(guest, 'fixture.json'), manifest);
  write(join(guest, 'bridge.json'), bridge);
  write(join(guest, 'bridge.key'), 'b'.repeat(32));
  write(
    join(root, 'build-engine.json'),
    JSON.stringify({ path: guest, manifest: sha(manifest), bridge: sha(bridge), automatic: hash }),
  );
}
