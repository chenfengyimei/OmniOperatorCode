import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { resolve } from 'node:path';
import type { Collaboration } from '@omnioperator/product-sdk/collaboration-v1';
import { descriptions, reply } from '@omnioperator/wb-contracts';
import { startWeb } from '@omnioperator/web-gateway';
import { expect } from 'vitest';

// Run the same owner scenarios as the terminal, signing real loopback requests.
// Only the test process can grant a page. No service private entry points are used.
export async function webEditor(root: string, path: string) {
  let code = '';
  const host = await startWeb({
    root,
    assets: resolve('interfaces/cli/dist/web'),
    notice: (challenge) => {
      code = challenge;
    },
  });
  try {
    const scope = await host.register(path);
    const { build, instance } = (await (await fetch(host.origin + '/info')).json()) as {
      build: string;
      instance: string;
    };
    const url = '/workbench/v1';
    const actions = new Map(descriptions().map((c) => [c.action, c.write]));
    async function page(mode: 'read' | 'collab') {
      const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const connection = randomUUID();
      let generation: number | undefined;
      async function send(body: Record<string, unknown>, scoped = true) {
        const request = randomUUID();
        const raw = JSON.stringify({
          version: '1.0.0',
          request,
          connection,
          build,
          instance,
          activity: false,
          ...(scoped ? { project: scope.id, trust: scope.trust, generation } : {}),
          body,
        });
        const headers: Record<string, string> = { 'Content-Type': 'application/json', Origin: host.origin };
        if (body['action'] !== 'pair')
          headers['X-Omni-Proof'] = sign('sha256', Buffer.from(host.origin + '\nPOST\n' + url + '\n' + raw), {
            key: privateKey,
            dsaEncoding: 'ieee-p1363',
          }).toString('hex');
        const res = await fetch(host.origin + url, {
          method: 'POST',
          headers,
          body: raw,
          redirect: 'error',
          signal: AbortSignal.timeout(18000),
        });
        const result = reply(await res.json()) as {
          request: string;
          ok: boolean;
          result: Record<string, unknown>;
          error?: string;
        };
        if (!result.ok) throw Error(result.error);
        expect(result.request).toBe(request);
        return result.result;
      }
      const point = publicKey.export({ type: 'spki', format: 'der' }).subarray(-65).toString('hex');
      const pair = await send({ action: 'pair', publicKey: point }, false);
      expect(pair['code']).toBe(code);
      host.allow(code, mode, [scope.id]);
      expect(await send({ action: 'claim' }, false)).toMatchObject({ mode, waiting: false });
      const opened = await send({ action: 'open' });
      generation = Number(opened['generation']);
      expect(generation).toBeGreaterThan(0);
      return { send, connection };
    }
    const reader = await page('read');
    const writer = await page('collab');
    const input = { action: 'ar.subject', key: randomUUID(), kind: 'workstream', id: 'forbidden' };
    await expect(reader.send(input)).rejects.toThrow('DENIED');
    await expect(writer.send({ action: 'create', key: randomUUID(), title: 'forbidden' })).rejects.toThrow(
      'DENIED',
    );
    expect(await reader.send({ action: 'ar.list', offset: 0 })).toMatchObject({ value: { total: 0 } });
    host.revoke(reader.connection);
    await expect(reader.send({ action: 'ar.list', offset: 0 })).rejects.toThrow('LOCKED');

    const defaults: Record<string, Record<string, unknown>> = {
      subject: { kind: 'workstream' },
      list: { offset: 0 },
      graph: { offset: 0, depth: 5 },
      propose: { direction: 'forward', obligations: [] },
    };
    async function submit(cmd: Collaboration) {
      const action = 'ar.' + cmd.action;
      expect(actions.has(action)).toBe(true);
      const result = await writer.send({
        action,
        ...defaults[cmd.action],
        ...cmd.data,
        ...(actions.get(action) ? { key: randomUUID() } : {}),
      });
      return result['value'];
    }
    return { submit, send: writer.send, close: host.close };
  } catch (error) {
    await host.close();
    throw error;
  }
}
