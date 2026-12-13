import { randomBytes } from 'node:crypto';
import { test, expect } from 'vitest';
import { createDevelopmentKernel } from '@omnioperator/composition/development-v1';
import { hash, treeDigest } from '@omnioperator/cp-core';
import { bindInputs, type Snapshot } from '@omnioperator/engineering-host/inputs-v1';
import { prepareDownload } from '@omnioperator/engineering-host/services-v1';
import { ok, fail } from '@omnioperator/protocols';
import { CredentialBroker } from '@omnioperator/sb-credentials';
import { substitutionPort } from '@omnioperator/sb-providers';
import { openGateway, type GatewayOptions } from '@omnioperator/sb-network';
import { connection, localService } from '../sandbox/https-fixture.js';
import { signal, unwrap } from '../sandbox/fixtures.js';
import { enabled } from '../isolation/container-fixture.js';
import { fixture, eventually } from '../integration/isolated-fixture.js';
import { offlineModule } from './inputs.js';

const createScope = () => ({
  project: 'space',
  actor: 'reader',
  workspace: 'root',
  assignment: 'dev',
  policy: 'fixed',
  generation: 1,
  revision: 1,
  expires: Date.now() + 60000,
  read: ['.'],
  write: [],
  tools: ['read', 'network', 'credential', 'dependencies'],
});
test('N87 resolves the complete trusted lock graph and rejects missing, cyclic and extraneous dependencies', () => {
  const scope = createScope(),
    f = offlineModule(scope);
  const leaf: Snapshot = {
    ...f.module,
    files: [
      ['package.json', '{"name":"leaf","version":"1.0.0"}'],
      ['index.js', 'module.exports=2'],
    ],
  };
  function install(name: string, extra: boolean) {
    const dependency: Snapshot = {
      ...f.module,
      files: [
        [
          'package.json',
          JSON.stringify({ name: 'sum', version: '1.0.0', dependencies: name ? { [name]: '1.0.0' } : {} }),
        ],
        ['index.js', "module.exports=require('leaf')"],
      ],
    };
    const input = [dependency, ...(extra ? [leaf] : [])];
    const lock = input.map((m, i) => ({
      name: i ? 'leaf' : 'sum',
      version: m.revision,
      digest: treeDigest(m.files),
    }));
    return bindInputs(scope, {
      ...f.ports,
      verified: (o, r, v, d) =>
        f.ports.verified(o, r, v, d) ||
        input.some(
          (s) => d === treeDigest(s.files) && o === s.operation && r === s.receipt && v === s.revision,
        ),
    }).mount(f.app, f.env, { ...f.plan, lock: hash(lock) }, lock, 'offline', (m) =>
      m.name === 'sum' ? dependency : leaf,
    );
  }
  expect(install('leaf', true).entries).toHaveLength(6);
  expect(() => install('leaf', false)).toThrow();
  expect(() => install('sum', false)).toThrow();
  expect(() => install('', true)).toThrow();
});

test.runIf(enabled)(
  'N82 real K16 approval, status-only SB09 and SB08 mirror, isolated digest, K12 release before mount',
  async () => {
    const scope = createScope(),
      m = offlineModule(scope),
      token = randomBytes(28).toString('hex');
    const visits: string[] = [];
    const service = await localService((req, res) => {
      if (req.url === '/validate' || req.url === '/health') {
        if (req.headers.authorization !== 'Bearer ' + token) res.writeHead(403);
        if (req.url === '/validate') visits.push('broker');
        res.end(token);
        return;
      }
      if (req.url === '/package') visits.push(req.headers.authorization ? 'leak' : 'download');
      res.end(JSON.stringify(m.module.files));
    });
    try {
      const broker = new CredentialBroker(
        substitutionPort({ read: () => token }, { fixture: service.fixture }),
        Date.now,
      );
      const route = { ...service.route('validate'), credential: 'access' },
        check = { ...service.route('health'), credential: 'probe' };
      const ref = { id: 'access', routeId: 'validate', revision: 1, until: scope.expires },
        probe = { ...ref, id: 'probe', routeId: 'health' };
      unwrap(broker.bind(ref, route, 'space', 'root'));
      unwrap(broker.bind(probe, check, 'space', 'root'));
      const identity = hash([service.port, ref]);
      let download: ReturnType<typeof prepareDownload>;
      const f = await fixture('read', {
        source: `process.stdout.write('OMNI-HTTPS package\\n');
 let text='';for await(const chunk of process.stdin)text+=chunk;
 const response=JSON.parse(text);
 if(response.status!==200||!/^[a-f0-9]{64}$/.test(response.body))process.exit(5);
 process.stdout.write(response.body);`,
        configure(p) {
          p.mode = 'custom-scope';
          p.network = { mode: 'gateway', routes: [route, service.route('package')] };
          p.credentials = [ref];
          p.requirements.features.push('gateway', 'broker');
        },
        bind(db) {
          const options: GatewayOptions = {
            targets: [service.target],
            transport: service.transport,
            broker,
            now: Date.now,
            record: (e) => {
              if (['validate', 'package'].includes(e.routeId ?? '')) db.record(e);
            },
          };
          async function qualify(auth: boolean) {
            const { a, p } = auth
              ? connection([check], scope.expires, [probe])
              : connection([service.route('public')]);
            const channel = unwrap(openGateway(options, a, p, signal));
            try {
              const r = await channel.request(auth ? 'health' : 'public');
              return r.ok && (!auth || r.value.body === '') ? ok(identity) : fail('ISOLATION');
            } finally {
              channel.close();
            }
          }
          return {
            identity,
            check: () => qualify(false),
            checkBroker: () => qualify(true),
            open(a, p, s) {
              const ch = openGateway(options, a, p, s);
              return ch.ok ? download.connect(a.operationId, hash([p.network, p.credentials]), ch.value) : ch;
            },
          };
        },
      });
      const host = unwrap(
        createDevelopmentKernel(
          f.options,
          f.plan,
          (i) => i.scope === hash(scope) && i.assignment === 'dev' && i.key === download.key,
        ),
      );
      try {
        unwrap(await host.kernel.start());
        const api = unwrap(host.kernel.management()),
          subject = { spaceId: 'space', principalId: 'reader' };
        const client = unwrap(
          await api.connect(unwrap(api.admin('identity', 'space')), subject, scope.expires),
        );
        const grant = unwrap(
          await api.grant(unwrap(api.admin('grants', 'space')), {
            subject,
            action: 'invoke',
            capability: { name: 'sandbox.run', version: '3.0.0', generation: 1 },
            approval: true,
            targetId: 'root',
            until: scope.expires,
          }),
        );
        const target = {
          origin: 'internal',
          networkPolicy: hash([f.plan.policy.network, f.plan.policy.credentials]),
          route: 'package',
          check: 'validate',
        };
        const module = m.modules[0];
        if (!module) throw Error();
        let allow = false;
        download = prepareDownload(
          scope,
          {
            ...target,
            source: m.app,
            module,
            plan: { ...m.plan, origin: target.origin },
            environment: m.env,
            deadline: scope.expires,
          },
          { ...m.ports, target, authorized: (k) => !download?.decisions.includes(k) || allow },
          { client, subject, host, targetId: 'root', grantId: grant.id },
        );
        await expect(download.submit()).rejects.toThrow('DENIED');
        allow = true;
        const v = await download.submit();
        expect(visits).toEqual([]);
        const a = unwrap(api.admin('approval', 'space')),
          ask = unwrap(api.approval(a, v.approvalId ?? 'missing'));
        unwrap(await api.decide(a, ask.id, ask.fingerprint, true));
        const result = await eventually(() => download.inspect());
        expect(result.entries).toEqual(m.mount().entries);
        expect(visits).toEqual(['broker', 'download']);
        expect(JSON.stringify([v, result, unwrap(f.journal.load())])).not.toContain(token);
      } finally {
        await host.kernel.close();
        f.clean();
      }
    } finally {
      await service.close();
    }
  },
  30000,
);
