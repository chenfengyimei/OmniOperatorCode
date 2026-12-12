import { test, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ok, fail } from '@omnioperator/protocols';
import { CredentialBroker } from '@omnioperator/sb-credentials';
import { substitutionPort } from '@omnioperator/sb-providers';
import { openGateway, type GatewayOptions } from '@omnioperator/sb-network';
import { connection, localService } from '../sandbox/https-fixture.js';
import { signal, unwrap } from '../sandbox/fixtures.js';
import { enabled, sha } from '../isolation/container-fixture.js';
import { fixture, eventually } from './isolated-fixture.js';

test.skipIf(!enabled).each(['allow', 'revoke'])(
  'I13 approved TLS substitution under the real kernel lease | %s',
  async (mode) => {
    const token = randomBytes(24).toString('hex'),
      probe = randomBytes(24).toString('hex');
    let visits = 0,
      closed = false;
    const api = await localService((req, res) => {
      if (req.url === '/service') {
        if (req.headers.authorization !== 'Bearer ' + token) {
          res.writeHead(403);
          res.end();
          return;
        }
        visits++;
        res.on('close', () => {
          closed = true;
        });
        if (mode === 'revoke') return;
      }
      if (req.url === '/health' && req.headers.authorization !== 'Bearer ' + probe) res.writeHead(403);
      res.end(req.headers.authorization ?? 'ready');
    });
    try {
      const broker = new CredentialBroker(
        substitutionPort(
          {
            read(id, v) {
              if (v !== 1) return;
              return id === 'key' ? token : id === 'test' ? probe : undefined;
            },
          },
          { fixture: api.fixture },
        ),
        Date.now,
      );
      const until = Date.now() + 60000;
      const route = { ...api.route('service'), credential: 'key' },
        ref = { id: 'key', routeId: 'service', revision: 1, until };
      const health = { ...api.route('health'), credential: 'test' },
        check = { ...ref, id: 'test', routeId: 'health' };
      unwrap(broker.bind(ref, route, 'space', 'root'));
      unwrap(broker.bind(check, health, 'space', 'root'));
      const identity = sha(JSON.stringify([api.port, api.fixture, ref]));
      const f = await fixture('write', {
        source: `import fs from 'node:fs';
process.stdout.write('OMNI-HTTPS service\\n');
let text='';for await(const chunk of process.stdin)text+=chunk;
const response=JSON.parse(text);
if(response.status!==200||response.body!=='')process.exit(5);
fs.writeFileSync('out/report',JSON.stringify([process.argv,process.env,response]));
process.stdout.write('accepted');`,
        configure(p) {
          p.mode = 'custom-scope';
          p.network = { mode: 'gateway', routes: [route] };
          p.credentials = [ref];
          p.requirements.features.push('gateway', 'broker');
        },
        bind(db) {
          const options: GatewayOptions = {
            targets: [api.target],
            transport: api.transport,
            broker,
            now: Date.now,
            record(event) {
              if (event.routeId === 'service') db.record(event);
            },
          };
          async function qualify(auth: boolean) {
            const { a, p } = auth ? connection([health], until, [check]) : connection([api.route('public')]);
            const channel = unwrap(openGateway(options, a, p, signal));
            try {
              const result = await channel.request(auth ? 'health' : 'public');
              return result.ok && (!auth || result.value.body === '') ? ok(identity) : fail('ISOLATION');
            } finally {
              channel.close();
            }
          }
          return {
            identity,
            check: () => qualify(false),
            checkBroker: () => qualify(true),
            open: (a, p, s) => openGateway(options, a, p, s),
          };
        },
      });
      try {
        const h = await f.start();
        try {
          const op = unwrap(await h.client.submit(h.grant.id, h.request('gateway')));
          expect(visits).toBe(0);
          await h.approve(op);
          await eventually(async () => visits || undefined);
          if (mode === 'revoke') unwrap(await h.api.revoke(h.admin, h.grant.id));
          const result = await eventually(async () => {
            const view = await h.get(op.id);
            return view.receipt && unwrap(f.journal.load()).at(-1)?.evidence?.stopped ? view : undefined;
          });
          await eventually(async () => closed || undefined);
          expect(visits).toBe(1);
          if (mode === 'allow') {
            expect(result.receipt?.reason).toBe('succeeded');
            expect(f.written()).toBe(true);
          } else {
            expect(result.receipt?.reason).toBe('revoked');
            expect(f.written()).toBe(false);
          }
          const audit = unwrap(await h.api.listAudit(unwrap(h.api.admin('audit', 'space')), 'space', 100));
          for (const key of [probe, token]) {
            expect(JSON.stringify([audit, op, result, unwrap(f.journal.load())]).includes(key)).toBe(false);
            if (f.written()) expect(readFileSync(f.report).includes(key)).toBe(false);
            if (f.options.storage.kind !== 'sqlite') throw Error('SQLite test required');
            for (const d of [f.database, f.options.storage.directory])
              for (const name of readdirSync(d))
                expect(readFileSync(join(d, name)).includes(key)).toBe(false);
          }
        } finally {
          await h.close();
        }
      } finally {
        f.clean();
      }
    } finally {
      await api.close();
    }
  },
  60000,
);
