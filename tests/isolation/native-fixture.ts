import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WorkspaceRegistry } from '@omnioperator/sb-workspace';
import { directoryPort, openNative } from '@omnioperator/sb-providers';
import * as S from '@omnioperator/sb-contracts';
import { fixtures, unwrap } from '../sandbox/fixtures.js';

export const data = Buffer.alloc(1024, 42);
export async function nativeFixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'omni native-')));
  const pool = join(base, 'pool'),
    root = join(pool, 'app'),
    scratch = join(base, 'scratch');
  const cleanup = () => rmSync(base, { recursive: true, force: true });
  try {
    mkdirSync(pool);
    mkdirSync(root);
    mkdirSync(scratch);
    const registry = new WorkspaceRegistry(unwrap(directoryPort({ pool, scratch, protectedPaths: [] })));
    const registered = unwrap(
      registry.register('app', {
        targetId: 'root',
        revision: 1,
        readable: ['.'],
        writable: ['.'],
        denied: [],
      }),
    );
    writeFileSync(join(root, 'input'), data);
    const opened = performance.now();
    const candidate = unwrap(await openNative({ root, bootId: 'boot', spaceId: 'space', targetId: 'root' }));
    const openMs = performance.now() - opened;
    const { provider, workspace, programs } = candidate;
    if (workspace.identity !== registered.identity) throw Error('physical identity mismatch');
    let fence = 0;
    function request(executable: 'read' | 'wait' | 'write' = 'read', arg?: string) {
      const p = fixtures().sb03;
      p.workspace = structuredClone(workspace);
      p.backendId = 'macos-seatbelt';
      p.program = {
        executable,
        executableDigest: programs[executable] ?? '',
        cwd: '.',
        environment: [],
        args: [arg ?? { read: 'input', wait: '2', write: 'report' }[executable]],
      };
      if (executable === 'write') {
        p.mode = 'workspace-write';
        p.requirements.features.push('write');
        p.workspace.writable = ['.'];
      }
      return p;
    }
    function attempt(p: S.Policy): S.Attempt {
      fence++;
      const until = Date.now() + 5000;
      return {
        ...fixtures().sb01,
        operationId: 'op' + fence,
        environmentId: 'env' + fence,
        fence,
        backendId: p.backendId,
        policyDigest: unwrap(S.policyDigest(p)),
        until,
        deadline: until,
      };
    }
    return { root, cleanup, provider, request, attempt, openMs, registry };
  } catch (error) {
    cleanup();
    throw error;
  }
}
