import { execFileSync } from 'node:child_process';
import { createServer } from 'node:https';
import type { RequestListener } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { httpsTransport } from '@omnioperator/sb-providers';
import type * as S from '@omnioperator/sb-contracts';
import { policyDigest } from '@omnioperator/sb-contracts';
import { fixtures, unwrap } from './fixtures.js';

const host = 'fixture.test';
function keys() {
  const dir = mkdtempSync(join(tmpdir(), 'omni-tls-'));
  try {
    writeFileSync(
      join(dir, 'cert.cnf'),
      `[req]
distinguished_name=subject
prompt=no
x509_extensions=ext
[subject]
CN=fixture.test
[ext]
subjectAltName=DNS:fixture.test
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
`,
    );
    const win = 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe';
    const bin = process.platform === 'win32' ? (existsSync(win) ? win : 'openssl.exe') : '/usr/bin/openssl';
    execFileSync(
      bin,
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-sha256',
        '-nodes',
        '-days',
        '1',
        '-config',
        'cert.cnf',
        '-keyout',
        'key.pem',
        '-out',
        'cert.pem',
      ],
      { cwd: dir, stdio: 'ignore', timeout: 10000 },
    );
    return { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem'), 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function localService(listener: RequestListener) {
  const tls = keys();
  const server = createServer(tls, listener);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('missing endpoint');
  const port = address.port;
  const fixture = { host, ca: tls.cert };
  return {
    port,
    fixture,
    target: { host, addresses: ['127.0.0.1'], loopbackFixture: true as const },
    transport: httpsTransport({ fixture }),
    route(id: string, path = '/' + id, method: 'GET' | 'HEAD' = 'GET'): S.Route {
      return { host, port, id, path, method };
    },
    async close() {
      const done = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await done;
    },
  };
}
export function connection(
  routes: S.Route[],
  until = Date.now() + 8000,
  credentials: S.CredentialRef[] = [],
) {
  const p = fixtures().sb03;
  p.mode = 'custom-scope';
  p.network = { mode: 'gateway', routes };
  p.credentials = credentials;
  p.requirements.features.push('gateway');
  if (credentials.length) p.requirements.features.push('broker');
  const a = { ...fixtures().sb01, policyDigest: unwrap(policyDigest(p)), until, deadline: until };
  return { a, p };
}
