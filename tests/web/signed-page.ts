import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { request as http } from 'node:http';
import { join } from 'node:path';
import type { WebCommand } from '@omnioperator/wb-contracts';
import type { startWeb } from '@omnioperator/web-gateway';
import { expect } from 'vitest';

export function browserAssets(path: string) {
  const dir = join(path, 'assets');
  mkdirSync(dir);
  const files = Object.fromEntries(
    ['index.html', 'assets/demo.js', 'assets/demo.css'].map((file) => {
      const content = file === 'index.html' ? '<html><head></head></html>' : file;
      writeFileSync(join(path, file), content);
      return [file, createHash('sha256').update(content).digest('hex')];
    }),
  );
  writeFileSync(join(path, 'manifest.json'), JSON.stringify({ build: 'a'.repeat(64), files }));
  return dir;
}
export async function signedPage(
  host: Awaited<ReturnType<typeof startWeb>>,
  path: string,
  getCode: () => string,
  mode: 'chat' | 'read' | 'direct',
  registered?: { id: string; trust: number },
  version = '1.5.0',
) {
  const { id: project, trust } = registered ?? (await host.register(path));
  const connection = randomUUID();
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  let generation = 0,
    sequence = 0;
  const launch =
    mode === 'direct'
      ? await new Promise<string>((ok, no) => {
          const form = 'launch=' + host.prepareLaunch(project, () => {}).token;
          const request = http(
            host.origin + '/launch',
            {
              method: 'POST',
              headers: {
                origin: 'null',
                'content-type': 'application/x-www-form-urlencoded',
                'content-length': form.length,
              },
            },
            (response) => {
              let document = '';
              response.setEncoding('utf8');
              response.on('data', (chunk) => {
                document += chunk;
              });
              response.on('end', () => {
                const proof = /name="omni-launch" content="([^"]+)"/.exec(document)?.[1];
                if (proof) ok(proof);
                else no(Error('Launch failed'));
              });
            },
          );
          request.on('error', no);
          request.end(form);
        })
      : undefined;
  const packet = (body: WebCommand, prefer = '', wireVersion = version) => {
    const raw = JSON.stringify({
      version: wireVersion,
      build: 'a'.repeat(64),
      instance: host.instance,
      connection,
      request: randomUUID(),
      activity: false,
      ...(body.action === 'claim' || body.action === 'pair' ? {} : { project, trust }),
      ...(generation ? { generation } : {}),
      body,
    });
    const order = launch && body.action !== 'pair' ? String(++sequence) : '';
    const prefix = host.origin + '\nPOST\n/workbench/v1\n' + (order ? 'sequence ' + order + '\n' : '');
    const signature = sign('sha256', Buffer.from(prefix + raw), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('hex');
    return async () => {
      const response = await fetch(host.origin + '/workbench/v1', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: host.origin,
          ...(launch && body.action === 'pair' && { 'X-Omni-Launch': launch }),
          ...(order && { 'X-Omni-Sequence': order }),
          ...(body.action === 'pair' ? {} : { 'X-Omni-Proof': signature }),
          ...(prefer ? { Prefer: prefer } : {}),
        },
        body: raw,
      });
      return (await response.json()) as {
        ok: boolean;
        error?: string;
        result: { generation: number; cursor: number; events: unknown[]; id: string };
      };
    };
  };
  const call = (body: WebCommand, prefer = '') => packet(body, prefer)();
  const data = publicKey.export({ type: 'spki', format: 'der' }).subarray(-65).toString('hex');
  expect((await call({ action: 'pair', publicKey: data })).ok).toBe(true);
  if (mode !== 'direct') host.allow(getCode(), mode);
  const claim = await call({ action: 'claim' });
  expect(claim.ok).toBe(true);
  expect(claim.result).toEqual({
    mode: mode === 'direct' ? 'work' : mode,
    waiting: false,
    projects: [{ id: project, trust, name: 'project' }],
  });
  generation = (await call({ action: 'open' })).result.generation;
  return { call, packet, connection };
}
