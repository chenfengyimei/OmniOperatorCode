import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIPv4 } from 'node:net';
import { checkServerIdentity, type TLSSocket } from 'node:tls';
import type { Route, CredentialRef } from '@omnioperator/sb-contracts';

export interface TlsOptions {
  readonly fixture?: { readonly host: string; readonly ca: string };
}
type Reply = { status: number; body: string; redirect?: string };

function deadline(until: number, signal: AbortSignal) {
  const remaining = until - Date.now();
  if (signal.aborted || !Number.isSafeInteger(remaining) || remaining <= 0) throw Error('expired');
  return AbortSignal.any([signal, AbortSignal.timeout(Math.min(5000, remaining))]);
}
export interface SecretStore {
  read(id: string, revision: number): string | undefined;
}
export function httpsTransport(options: TlsOptions = {}) {
  return client(options);
}
export function substitutionPort(store: SecretStore, options: TlsOptions = {}) {
  return {
    async transmit(ref: CredentialRef, route: Route, address: string, signal: AbortSignal, until: number) {
      if (route.credential !== ref.id || route.id !== ref.routeId) throw Error('Credential binding');
      const scoped = client(options, () => store.read(ref.id, ref.revision));
      const response = await scoped.send(route, address, signal, Math.min(until, ref.until));
      return response.status;
    },
  };
}
function client(options: TlsOptions, secret?: () => string | undefined) {
  const fixture = options.fixture ? { ...options.fixture } : undefined;
  if (fixture && (!fixture.host.endsWith('.test') || !fixture.ca)) throw Error('Invalid fixture');
  return {
    async resolve(host: string, signal: AbortSignal, until: number): Promise<readonly string[]> {
      const active = deadline(until, signal);
      if (fixture) {
        if (host !== fixture.host) throw Error('Not a local destination');
        return ['127.0.0.1'];
      }
      if (host.endsWith('.test')) throw Error('Fixture only');
      return new Promise((resolve, reject) => {
        const stop = () => reject(Error('cancelled'));
        active.addEventListener('abort', stop, { once: true });
        lookup(host, { all: true, verbatim: true })
          .then(
            (addresses) => resolve(addresses.map((a) => a.address)),
            () => reject(Error('unresolved')),
          )
          .finally(() => active.removeEventListener('abort', stop));
      });
    },
    async send(route: Route, address: string, signal: AbortSignal, until: number): Promise<Reply> {
      if (!!route.credential !== !!secret) throw Error('No credential authority');
      const active = deadline(until, signal);
      if (!isIPv4(address) || (fixture && (fixture.host !== route.host || address !== '127.0.0.1')))
        throw Error('Invalid destination');
      return new Promise((resolve, reject) => {
        const invalid = () => reject(Error('unavailable'));
        const req = request(
          {
            hostname: address,
            servername: route.host,
            port: route.port,
            method: route.method,
            path: route.path,
            signal: active,
            agent: false,
            headers: {
              Host: route.host + (route.port === 443 ? '' : ':' + route.port),
              Accept: 'text/plain',
              Connection: 'close',
            },
            minVersion: 'TLSv1.2',
            rejectUnauthorized: true,
            maxHeaderSize: 8192,
            checkServerIdentity: (_, cert) => checkServerIdentity(route.host, cert),
            ...(fixture ? { ca: fixture.ca } : {}),
          },
          (res) => {
            const status = res.statusCode ?? 0;
            const parts: Buffer[] = [];
            let bytes = 0;
            res.on('error', invalid);
            res.on('aborted', invalid);
            if (
              res.headers['content-encoding'] ||
              Object.hasOwn(res.headers, 'upgrade') ||
              (res.headersDistinct['location']?.length ?? 0) > 1
            ) {
              res.destroy();
              invalid();
              return;
            }
            res.on('data', (chunk: Buffer) => {
              bytes += chunk.byteLength;
              if (bytes > 16384) {
                res.destroy();
                invalid();
                return;
              }
              if (!secret) parts.push(chunk);
            });
            res.on('end', () => {
              try {
                if (!res.complete || bytes > 16384 || active.aborted || Date.now() >= until) return invalid();
                if (secret) {
                  resolve({ status, body: '' });
                  return;
                }
                const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts));
                const redirect = res.headers.location;
                resolve({ status, body, ...(redirect ? { redirect } : {}) });
              } catch {
                invalid();
              }
            });
          },
        );
        req.on('error', invalid);
        req.once('upgrade', (_res, socket) => {
          socket.destroy();
          invalid();
        });
        req.once('socket', (socket) => {
          const tls = socket as TLSSocket;
          tls.once('secureConnect', () => {
            if (
              !tls.authorized ||
              tls.remoteAddress !== address ||
              tls.remotePort !== route.port ||
              active.aborted ||
              Date.now() >= until
            ) {
              req.destroy();
              invalid();
              return;
            }
            try {
              if (secret) {
                const value = secret();
                if (
                  !value ||
                  value.length > 4096 ||
                  !/^[A-Za-z0-9._~+\/-]+=*$/.test(value) ||
                  active.aborted ||
                  Date.now() >= until
                ) {
                  req.destroy();
                  invalid();
                  return;
                }
                req.setHeader('Authorization', 'Bearer ' + value);
              }
              req.end();
            } catch {
              req.destroy();
              invalid();
            }
          });
        });
      });
    },
  };
}
