import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { validate } from '@omnioperator/pd-contracts';
import { frameLimit, requireThat } from '@omnioperator/product-core';

export const checksum = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

// The guest still expects content replies during transfer. It can only
// consume renewals once it switches to the execution reader.
export function executionRenewals(
  id: string,
  binding: string,
  verification: boolean,
  live: () => boolean,
  send: (frame: { type: 'renew' }) => void,
) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  function close() {
    closed = true;
    clearInterval(timer);
  }
  return {
    get started() {
      return timer !== undefined;
    },
    accept(message: Record<string, unknown>) {
      requireThat(!closed && live(), 'DENIED');
      const kind = message['type'];
      if (kind !== 'model') {
        requireThat(
          !timer &&
            kind === (verification ? 'verification-ready' : 'build-ready') &&
            message['id'] === id &&
            message['binding'] === binding,
          'DENIED',
        );
      } else requireThat(!verification, 'DENIED');
      // Older build guests start with a model frame. Both paths share
      // one timer and the same revocation, expiry and shutdown checks.
      timer ??= setInterval(() => {
        try {
          if (!closed && live()) send({ type: 'renew' });
          else close();
        } catch {
          close();
        }
      }, 800);
      return kind === 'model';
    },
    close,
  };
}

export function executionReady(id: string, binding: string, verification: boolean, buildReady: unknown) {
  if (verification) return { type: 'verification-ready', id, binding };
  return buildReady === true ? { type: 'build-ready', id, binding } : undefined;
}

export function restricted(file: string, limit: number) {
  const st = lstatSync(file, { throwIfNoEntry: false });
  requireThat(st, 'UNAVAILABLE');
  requireThat(
    st.isFile() &&
      st.nlink === 1 &&
      st.size <= limit &&
      (process.platform === 'win32' || (st.uid === process.getuid?.() && !(st.mode & 0o077))),
    'DENIED',
  );
  return readFileSync(file);
}
export function pins(directory: string) {
  const secret = restricted(join(directory, 'bridge.key'), 32);
  requireThat(secret.length === 32, 'DENIED');
  const data = restricted(join(directory, 'bridge.json'), 4096);
  const config = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
  const { instance, boot, packageDigest, machine, launcher, program, home, profile } = config;
  requireThat(typeof instance === 'string' && typeof boot === 'string' && /^[0-9a-f-]{36}$/.test(boot));
  for (const hash of [machine, packageDigest, launcher])
    requireThat(typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash));
  const versioned = config['versioned'];
  requireThat(versioned === undefined || (versioned === true && process.platform === 'darwin'), 'DENIED');
  const platform = process.platform === 'darwin' ? 'vz' : 'wsl2';
  requireThat(
    platform === 'vz'
      ? process.arch === 'arm64' && /^[a-z][a-z0-9-]{0,30}$/.test(instance)
      : process.platform === 'win32' && process.arch === 'x64' && /^omnicode-[a-z0-9]{12,32}$/.test(instance),
    'UNAVAILABLE',
  );
  const proof = checksum(Buffer.concat([data, Buffer.from(checksum(secret))]));
  const environment = validate('pd16', { id: instance, platform, state: 'unverified', proof });
  return {
    environment,
    secret,
    instance,
    boot,
    machine,
    launcher,
    program,
    home,
    profile,
    packageDigest,
    versioned,
  };
}

// The transport is private stdio. Nonces are fresh on both sides, counters
// are directional and authenticated. No execution payload precedes peer proof.
export async function channel(input: Readable, output: Writable, key: Buffer, side: 'guest' | 'host') {
  const reader = input[Symbol.asyncIterator]();
  let pending = Buffer.alloc(0);
  async function receive(limit: number) {
    while (true) {
      const end = pending.indexOf(10);
      if (end >= 0) {
        requireThat(end > 0 && end <= limit, 'BUDGET');
        const line = pending.subarray(0, end).toString('ascii');
        pending = pending.subarray(end + 1);
        const value = Buffer.from(line, 'base64');
        requireThat(value.toString('base64') === line, 'DENIED');
        return value;
      }
      requireThat(pending.length <= limit, 'BUDGET');
      const next = await reader.next();
      requireThat(!next.done && Buffer.isBuffer(next.value), 'REVIEW');
      pending = Buffer.concat([pending, next.value]);
    }
  }
  function write(bytes: Buffer) {
    requireThat(!output.destroyed && !output.writableEnded, 'REVIEW');
    output.write(bytes.toString('base64') + '\n');
  }
  requireThat(key.length === 32, 'DENIED');
  const guest = side === 'guest';
  const own = randomBytes(32);
  write(own);
  const theirs = await receive(44);
  requireThat(theirs.length === 32, 'DENIED');
  const prefix = Buffer.concat([
    Buffer.from('omnicode-bridge-v2'),
    ...(guest ? [theirs, own] : [own, theirs]),
  ]);
  const derive = (who: string) => createHmac('sha256', key).update(prefix).update(who).digest();
  const outbound = derive(side),
    inbound = derive(guest ? 'host' : 'guest');
  let tx = 0,
    rx = 0;
  const iv = (counter: number) => {
    requireThat(counter <= 8192, 'BUDGET');
    const value = Buffer.alloc(12);
    value.writeUInt32BE(counter, 8);
    return value;
  };
  return {
    send(value: unknown) {
      const data = Buffer.from(JSON.stringify(value));
      requireThat(data.length <= frameLimit, 'BUDGET');
      const cipher = createCipheriv('aes-256-gcm', outbound, iv(++tx));
      write(Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]));
    },
    async read() {
      const frame = await receive(Math.ceil((frameLimit + 16) / 3) * 4);
      requireThat(frame.length > 16 && frame.length <= frameLimit + 16, 'BUDGET');
      const decipher = createDecipheriv('aes-256-gcm', inbound, iv(++rx));
      decipher.setAuthTag(frame.subarray(-16));
      const data = Buffer.concat([decipher.update(frame.subarray(0, -16)), decipher.final()]);
      const record = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
      requireThat(record && typeof record === 'object' && !Array.isArray(record), 'DENIED');
      return record;
    },
  };
}
