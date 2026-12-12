import { test, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { CredentialBroker } from '@omnioperator/sb-credentials';
import { openGateway, type Event } from '@omnioperator/sb-network';
import { substitutionPort } from '@omnioperator/sb-providers';
import { mirrorApprovals, mountMirror, type MirrorAuthority } from '@omnioperator/engineering-host/mirror-v1';
import { connection, localService } from '../sandbox/https-fixture.js';
import { signal, unwrap } from '../sandbox/fixtures.js';
import { offlineModule } from './inputs.js';

test('N82 N87 pinned dependency through real loopback HTTPS, broker status, verified bytes, refusal and revocation', async () => {
  const until = Date.now() + 16000;
  const scope = {
    project: 'space',
    actor: 'dev',
    workspace: 'root',
    assignment: 'demo',
    policy: 'snapshot',
    generation: 1,
    revision: 1,
    expires: until,
    read: ['.'],
    write: [],
    tools: ['read', 'network', 'credential', 'dependencies'],
  };
  const f = offlineModule(scope),
    module = f.modules[0];
  if (!module) throw Error();
  const secret = randomBytes(28).toString('hex'),
    events: Event[] = [];
  const visits: string[] = [];
  let tamper = false,
    revoked = false;
  const service = await localService((req, res) => {
    if (req.url === '/validate') {
      if (req.headers.authorization !== 'Bearer ' + secret) res.writeHead(403);
      visits.push('validate');
      res.setHeader('X-Echo', secret);
      res.end(secret);
      return;
    }
    visits.push(req.headers.authorization ? 'leaked' : 'public');
    res.end(tamper ? '[]' : JSON.stringify(f.module.files));
  });
  try {
    const broker = new CredentialBroker(
      substitutionPort({ read: () => secret }, { fixture: service.fixture }),
      Date.now,
    );
    const route = { ...service.route('validate'), credential: 'access' };
    const ref = { id: 'access', revision: 1, routeId: route.id, until };
    unwrap(broker.bind(ref, route, 'space', 'root'));
    const { p, a } = connection([route, service.route('package')], until, [ref]);
    const target = { origin: 'internal', networkPolicy: a.policyDigest, route: 'package', check: 'validate' };
    const input = {
      source: f.app,
      module,
      plan: { ...f.plan, origin: target.origin },
      environment: f.env,
      deadline: until,
      ...target,
    };
    const approvals = mirrorApprovals(scope, input, { ...f.ports, target });
    expect(approvals.decisions).toHaveLength(2);
    const allowed = new Set(approvals.decisions.slice(0, 1));
    let claims = 0,
      settlements = 0;
    const ports: MirrorAuthority = {
      ...f.ports,
      target,
      authorized: (key) => !revoked && (!approvals.decisions.includes(key) || allowed.has(key)),
      async acquire(key, networkPolicy) {
        expect(key).toBe(approvals.key);
        claims++;
        const channel = unwrap(
          openGateway(
            {
              targets: [service.target],
              broker,
              transport: service.transport,
              now: Date.now,
              record: (e) => events.push(e),
            },
            { ...a, operationId: 'fetch' },
            p,
            signal,
          ),
        );
        return {
          networkPolicy,
          channel,
          operation: 'fetch',
          settle: async (digest) => {
            settlements++;
            expect(digest).toBe(module.digest);
            return f.module.receipt;
          },
        };
      },
    };
    await expect(mountMirror(scope, input, ports)).rejects.toThrow('APPROVAL');
    expect(claims).toBe(0);
    for (const permit of approvals.decisions) allowed.add(permit);
    await expect(mountMirror(scope, { ...input, route: 'validate' }, ports)).rejects.toThrow('DENIED');
    await expect(
      mountMirror(scope, { ...input, plan: { ...input.plan, allowScripts: true } }, ports),
    ).rejects.toThrow();
    expect(claims).toBe(0);
    const value = await mountMirror(scope, input, ports);
    expect(value.digest).toBe(f.mount().digest);
    expect(visits).toEqual(['validate', 'public']);
    expect(JSON.stringify([value, events])).not.toContain(secret);
    tamper = true;
    await expect(mountMirror(scope, input, ports)).rejects.toThrow('UNVERIFIED');
    expect(settlements).toBe(1);
    unwrap(broker.revoke(ref.id, 1));
    await expect(mountMirror(scope, input, ports)).rejects.toThrow('UNAVAILABLE');
    expect(visits).toEqual(['validate', 'public', 'validate', 'public']);
    revoked = true;
    await expect(mountMirror(scope, input, ports)).rejects.toThrow('DENIED');
    expect(claims).toBe(3);
    expect(JSON.stringify(events)).not.toContain(secret);
  } finally {
    await service.close();
  }
}, 20000);
