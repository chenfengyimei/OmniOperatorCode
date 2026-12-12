import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { openContainer, type GatewayBinding } from '@omnioperator/sb-providers';
import * as S from '@omnioperator/sb-contracts';
import { ProcessSupervisor } from '@omnioperator/sb-process';
import { fixtures, unwrap } from '../sandbox/fixtures.js';

export const enabled = process.platform === 'linux' && !!process.env['OMNI_CONTAINER_FIXTURE'];
export const sha = (input: string) => createHash('sha256').update(input).digest('hex');
export function containers() {
  return execFileSync(
    '/usr/bin/docker',
    [
      '--host=unix:///var/run/docker.sock',
      'container',
      'ls',
      '--no-trunc',
      '--all',
      '--filter',
      'label=omni.attempt',
      '--format',
      '{{.ID}}',
    ],
    { encoding: 'utf8', timeout: 6000, env: { PATH: '/usr/bin:/bin', DOCKER_CONFIG: '/nonexistent' } },
  )
    .trim()
    .split('\n')
    .filter(Boolean);
}
export async function linuxFixture(files: Record<string, string>, gateway?: GatewayBinding) {
  const file = process.env['OMNI_CONTAINER_FIXTURE'];
  if (!enabled || !file) throw Error('Missing local image');
  const { image, executableDigest } = JSON.parse(readFileSync(file, 'utf8')) as {
    image: string;
    executableDigest: string;
  };
  const pool = mkdtempSync(join(tmpdir(), 'omni-docker-'));
  const root = join(pool, 'work');
  const bootId = 'boot' + randomBytes(8).toString('hex');
  const cleanup = () => rmSync(pool, { recursive: true, force: true });
  try {
    mkdirSync(root, { mode: 0o700 });
    mkdirSync(join(root, 'out'));
    writeFileSync(join(pool, 'protected'), 'private sentinel');
    for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
    const options = {
      root,
      ...(gateway ? { gateway } : {}),
      inputs: Object.keys(files),
      image,
      executableDigest,
      bootId,
      spaceId: 'space',
      targetId: 'root',
    };
    const candidate = unwrap(await openContainer(options));
    const { provider, workspace } = candidate;
    const supervisor = new ProcessSupervisor(provider);
    let fence = 0;
    function request(entry: string, write = false) {
      const p = fixtures().sb03;
      p.backendId = 'linux-container';
      p.workspace = structuredClone(workspace);
      p.program = { executable: 'node', executableDigest, cwd: '.', args: [entry], environment: [] };
      if (write) {
        p.mode = 'workspace-write';
        p.workspace.writable = ['out'];
        p.requirements.features.push('write');
      }
      return p;
    }
    function attempt(p: S.Policy): S.Attempt {
      fence++;
      const until = Date.now() + 15000;
      return {
        ...fixtures().sb01,
        operationId: 'op' + fence,
        environmentId: 'env' + fence,
        bootId,
        fence,
        backendId: p.backendId,
        policyDigest: unwrap(S.policyDigest(p)),
        until,
        deadline: until,
      };
    }
    async function launch(p: S.Policy) {
      const a = attempt(p);
      const handle = unwrap(await provider.create(a, p));
      return unwrap(supervisor.bind(a, handle));
    }
    return { ...candidate, options, supervisor, request, attempt, launch, cleanup, root, pool };
  } catch (e) {
    cleanup();
    throw e;
  }
}
