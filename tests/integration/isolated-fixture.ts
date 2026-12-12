import { existsSync, realpathSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect } from 'vitest';
import * as P from '@omnioperator/protocols';
import {
  createIsolatedKernel,
  type ExecutionPlan,
  type IsolatedOptions,
} from '@omnioperator/composition/isolated';
import type { Policy } from '@omnioperator/sb-contracts';
import {
  openJournal,
  directoryPort,
  type JournalDriver,
  type GatewayBinding,
} from '@omnioperator/sb-providers';
import { WorkspaceRegistry } from '@omnioperator/sb-workspace';
import { hash, unwrap } from '../sandbox/fixtures.js';
import { nativeFixture } from '../isolation/native-fixture.js';
import { enabled, linuxFixture } from '../isolation/container-fixture.js';

export const real = process.platform === 'darwin' || enabled;
const ref = { name: 'sandbox.run', version: '2.0.0', generation: 1 };
const actor = { principalId: 'owner', spaceId: 'space' };
const subject = { principalId: 'reader', spaceId: 'space' };
export const roles = ['identity', 'grants', 'approval', 'review', 'audit'] as const;
export const principals = roles.map((role) => ({ role, actor }));

export async function eventually<T>(sample: () => Promise<T | undefined>, ms = 10000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await sample();
    if (value !== undefined) return value;
    await delay(15);
  }
  throw Error('No confirmed transition');
}

export async function fixture(
  kind: 'read' | 'write' | 'wait' | 'uncertain' | 'crash' = 'write',
  network?: { source: string; bind(db: JournalDriver): GatewayBinding; configure(p: Policy): void },
  runner?: string,
) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'omni-joined-')));
  const database = join(dir, 'environment'),
    storage = join(dir, 'kernel'),
    scratch = join(dir, 'scratch');
  for (const path of [database, storage, scratch]) mkdirSync(path, { mode: 0o700 });
  const journal = unwrap(openJournal(database));
  const until = Date.now() + 120000;
  async function setup() {
    if (enabled) {
      const f = await linuxFixture(
        {
          'start.mjs':
            runner ??
            network?.source ??
            (kind === 'read'
              ? "import fs from 'node:fs';if(!fs.readFileSync('start.mjs','utf8').includes('start.mjs'))process.exit(2)"
              : kind === 'wait'
                ? 'setTimeout(()=>{},30000)'
                : "import fs from 'node:fs';fs.appendFileSync('out/report','1',{flush:true});" +
                  (kind === 'uncertain'
                    ? "if(fs.statSync('out/report').size===1)process.exit(3)"
                    : kind === 'crash'
                      ? 'setTimeout(()=>{},20000)'
                      : '')),
        },
        network?.bind(journal),
      );
      const p = f.request('start.mjs', kind !== 'wait' && kind !== 'read');
      network?.configure(p);
      const registry = new WorkspaceRegistry(
        unwrap(directoryPort({ pool: f.pool, scratch, protectedPaths: [database, storage] })),
      );
      const registration = unwrap(
        registry.register('work', {
          targetId: 'root',
          revision: 1,
          readable: ['.'],
          writable: ['out'],
          denied: [],
        }),
      );
      return {
        registry,
        p,
        registration,
        identity: f.identity,
        inputDigest: f.inputDigest,
        source: { kind: 'linux-container' as const, options: f.options },
        report: join(f.root, 'out', 'report'),
        cleanup: f.cleanup,
      };
    }
    const f = await nativeFixture();
    const p =
      kind === 'read'
        ? f.request('read')
        : f.request(kind === 'wait' ? 'wait' : 'write', kind === 'wait' ? '5' : 'report');
    const { identity } = unwrap(await f.provider.probe('boot'));
    return {
      p,
      identity,
      inputDigest: hash,
      registry: f.registry,
      registration: p.workspace,
      cleanup: f.cleanup,
      report: join(f.root, 'report'),
      source: {
        kind: 'macos-seatbelt' as const,
        options: { root: f.root, spaceId: 'space', targetId: 'root' },
      },
    };
  }
  const selected = await setup();
  const { registry, p, registration, identity, inputDigest, source, report } = selected;
  const limits = { host: structuredClone(p), grant: structuredClone(p), registration, validUntil: until };
  const plan: ExecutionPlan = {
    version: '2.0.0',
    source,
    journal,
    registry,
    inputDigest,
    identity,
    policy: p,
    capacity: p.budget,
    limits: () => P.ok(limits),
  };
  const options: IsolatedOptions = { storage: { kind: 'sqlite', directory: storage }, principals };
  const clean = () => {
    journal.close();
    selected.cleanup();
    rmSync(dir, { recursive: true, force: true });
  };
  async function start(config: IsolatedOptions = options) {
    const host = unwrap(createIsolatedKernel(config, plan));
    const { kernel } = host;
    expect(host.descriptor().ok).toBe(false);
    unwrap(await kernel.start());
    const api = unwrap(kernel.management());
    const d = unwrap(host.descriptor());
    const admin = unwrap(api.admin('grants', 'space'));
    const approval = unwrap(api.admin('approval', 'space'));
    const client = unwrap(await api.connect(unwrap(api.admin('identity', 'space')), subject, until));
    const grant = unwrap(
      await api.grant(admin, {
        subject,
        action: 'invoke',
        capability: ref,
        targetId: d.targetId,
        approval: true,
        until,
      }),
    );
    const request = (key: string, timeoutMs = 8000): P.Request => ({
      key,
      capability: ref,
      targetId: d.targetId,
      args: { ...d.args },
      timeoutMs,
      isolation: d.isolation,
    });
    const get = async (id: string) => unwrap(await client.get(id));
    const completed = (id: string) =>
      eventually(async () => {
        const v = await get(id);
        return v.receipt && v.cleanup === 'clear' ? v : undefined;
      });
    const approve = async (v: P.View) => {
      const a = unwrap(api.approval(approval, v.approvalId ?? 'missing'));
      unwrap(await api.decide(approval, a.id, a.fingerprint, true));
    };
    const close = async () => {
      expect(unwrap(await kernel.close()).complete).toBe(true);
      expect(host.descriptor().ok).toBe(false);
    };
    return { host, api, client, admin, approval, grant, request, get, completed, approve, close };
  }
  return {
    plan,
    options,
    journal,
    limits,
    report,
    database,
    scratch,
    written: () => existsSync(report),
    clean,
    start,
  };
}
